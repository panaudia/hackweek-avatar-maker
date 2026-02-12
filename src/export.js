import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter";
import { findChildrenByType, findChildByName, describeObject3D } from "./utils";
import debugConfig from "./debug-config";

export function cloneSkeleton(skinnedMesh) {
  skinnedMesh.skeleton.pose();

  const boneClones = new Map();

  for (const bone of skinnedMesh.skeleton.bones) {
    const clone = bone.clone(false);
    boneClones.set(bone, clone);
  }

  // Preserve original bone structure
  // Assume bones[0] is root bone
  skinnedMesh.skeleton.bones[0].traverse((o) => {
    if (o.type !== "Bone") return;
    const clone = boneClones.get(o);
    for (const child of o.children) {
      clone.add(boneClones.get(child));
    }
  });

  return new THREE.Skeleton(skinnedMesh.skeleton.bones.map((b) => boneClones.get(b)));
}

const BODY_BONE_NAMES = ["Hips", "Spine", "Neck"];
const HEAD_BONE_NAMES = ["Head", "LeftEye", "RightEye"];
const HAND_BONE_PREFIXES = ["LeftHand", "RightHand"];
const HEAD_PIVOT_TOP_NAME = "Head";
const HEAD_PIVOT_BASE_NAME = "Neck";

function getUsedBoneIndices(skinnedMesh) {
  const geometry = skinnedMesh.geometry;
  const skinIndex = geometry && geometry.attributes && geometry.attributes.skinIndex;
  const skinWeight = geometry && geometry.attributes && geometry.attributes.skinWeight;
  if (!skinIndex || !skinWeight) return [];

  const indices = skinIndex.array;
  const weights = skinWeight.array;
  const used = new Set();

  for (let i = 0; i < weights.length; i++) {
    if (weights[i] > 0) {
      used.add(Math.round(indices[i]));
    }
  }

  return Array.from(used);
}

function getUsedBoneNames(skinnedMesh, bones) {
  const usedIndices = getUsedBoneIndices(skinnedMesh);
  return new Set(usedIndices.map((index) => (bones[index] ? bones[index].name : "unknown")));
}

function containsHandBone(usedNames) {
  for (const name of usedNames) {
    for (const prefix of HAND_BONE_PREFIXES) {
      if (name.startsWith(prefix)) return true;
    }
  }
  return false;
}

function classifyMeshByBones(usedNames) {
  if (containsHandBone(usedNames)) return "skip-hand";

  const usesHead = Array.from(usedNames).some((name) => HEAD_BONE_NAMES.includes(name));
  const usesBody = Array.from(usedNames).some((name) => BODY_BONE_NAMES.includes(name));

  if (usesHead && !usesBody) return "head";
  if (usesBody && !usesHead) return "body";
  if (usesHead && usesBody) return "head";
  return "unknown";
}

function createFilteredSkeleton(originalSkeleton, allowedBoneNames) {
  const allowedSet = new Set(allowedBoneNames);
  const originalBones = originalSkeleton.bones;
  const boneClones = new Map();
  const nameToIndex = new Map();

  for (const bone of originalBones) {
    if (!allowedSet.has(bone.name)) continue;
    boneClones.set(bone, bone.clone(false));
  }

  const allowedParentMap = new Map();
  for (const bone of originalBones) {
    if (!allowedSet.has(bone.name)) continue;
    const clone = boneClones.get(bone);
    let parent = bone.parent;
    while (parent && parent.type === "Bone" && !allowedSet.has(parent.name)) {
      parent = parent.parent;
    }
    if (parent && parent.type === "Bone" && allowedSet.has(parent.name)) {
      allowedParentMap.set(bone, parent);
    }
    if (parent && parent.type === "Bone" && allowedSet.has(parent.name)) {
      boneClones.get(parent).add(clone);
    }
  }

  if (originalBones.length) {
    originalBones[0].updateWorldMatrix(true, true);
  }

  const parentWorldInverse = new THREE.Matrix4();
  const localMatrix = new THREE.Matrix4();

  for (const bone of originalBones) {
    if (!allowedSet.has(bone.name)) continue;
    const clone = boneClones.get(bone);
    const allowedParent = allowedParentMap.get(bone);
    localMatrix.copy(bone.matrixWorld);
    if (allowedParent) {
      parentWorldInverse.copy(allowedParent.matrixWorld).invert();
      localMatrix.premultiply(parentWorldInverse);
    }
    localMatrix.decompose(clone.position, clone.quaternion, clone.scale);
  }

  const bones = [];
  const indexMap = new Map();
  for (let i = 0; i < originalBones.length; i++) {
    const bone = originalBones[i];
    if (!allowedSet.has(bone.name)) continue;
    indexMap.set(i, bones.length);
    nameToIndex.set(bone.name, bones.length);
    bones.push(boneClones.get(bone));
  }

  const root = bones.find((bone) => !bone.parent);
  if (!root && bones.length) {
    bones[0].name = bones[0].name || "Root";
  }

  const skeleton = new THREE.Skeleton(bones);
  skeleton.calculateInverses();
  return { skeleton, root, indexMap, nameToIndex };
}

function remapSkinIndices(geometry, indexMap, fallbackIndexForOldIndex) {
  const skinIndex = geometry && geometry.attributes && geometry.attributes.skinIndex;
  if (!skinIndex) return false;

  const array = skinIndex.array;
  for (let i = 0; i < array.length; i++) {
    const oldIndex = Math.round(array[i]);
    const newIndex = indexMap.get(oldIndex);
    if (newIndex !== undefined) {
      array[i] = newIndex;
      continue;
    }
    if (fallbackIndexForOldIndex) {
      const fallbackIndex = fallbackIndexForOldIndex(oldIndex);
      if (fallbackIndex !== undefined) {
        array[i] = fallbackIndex;
        continue;
      }
    }
    return false;
  }
  skinIndex.needsUpdate = true;
  return true;
}

function cloneMeshForSkeleton(mesh, skeletonInfo, fallbackIndexForOldIndex) {
  const clone = mesh.clone(false);
  clone.geometry = mesh.geometry.clone();
  if (!remapSkinIndices(clone.geometry, skeletonInfo.indexMap, fallbackIndexForOldIndex)) return null;
  clone.bind(skeletonInfo.skeleton);
  if (clone.morphTargetDictionary && "MouthFlap" in clone.morphTargetDictionary) {
    clone.userData = combineHubsComponents(clone.userData || {}, {
      gltfExtensions: {
        MOZ_hubs_components: {
          "morph-audio-feedback": {
            minValue: 0,
            maxValue: 1,
            name: "MouthFlap",
          },
        },
      },
    });
  }
  return clone;
}

function ensureHubsComponents(userData) {
  if (!userData.gltfExtensions) {
    userData.gltfExtensions = {};
  }
  if (!userData.gltfExtensions.MOZ_hubs_components) {
    userData.gltfExtensions.MOZ_hubs_components = {};
  }
  return userData;
}

export function combineHubsComponents(a, b) {
  ensureHubsComponents(a);
  ensureHubsComponents(b);
  if (a.gltfExtensions.MOZ_hubs_components)
    // TODO: Deep merge
    a.gltfExtensions.MOZ_hubs_components = Object.assign(
      a.gltfExtensions.MOZ_hubs_components,
      b.gltfExtensions.MOZ_hubs_components
    );

  return a;
}

export const exportGLTF = (function () {
  const exporter = new GLTFExporter();
  return function exportGLTF(object3D, { binary, animations }) {
    return new Promise((resolve) => {
      exporter.parse(object3D, (gltf) => resolve({ gltf }), { binary, animations });
    });
  };
})();

function addNonDuplicateAnimationClips(clone, scene) {
  const clipsToAdd = [];
  if (!clone.animations) {
    clone.animations = [];
  }

  for (const clip of scene.animations) {
    const index = clone.animations.findIndex((clonedAnimation) => {
      return clonedAnimation.name === clip.name;
    });
    if (index === -1) {
      clipsToAdd.push(clip);
    }
  }

  for (const clip of clipsToAdd) {
    clone.animations.push(clip);
  }
}

function collectNodeNames(root) {
  const names = new Set();
  root.traverse((obj) => {
    if (obj.name) {
      names.add(obj.name);
    }
  });
  return names;
}

function filterAnimationClipsByNodes(clips, nodeNames) {
  if (!clips || !clips.length) return [];
  const filtered = [];

  for (const clip of clips) {
    const tracks = clip.tracks.filter((track) => {
      const dotIndex = track.name.indexOf(".");
      if (dotIndex === -1) return false;
      const nodeName = track.name.slice(0, dotIndex);
      return nodeNames.has(nodeName);
    });

    if (tracks.length) {
      filtered.push(new THREE.AnimationClip(clip.name, clip.duration, tracks));
    }
  }

  return filtered;
}

function cloneIntoSplitAvatar(avatarGroup) {
  const clonedScene = new THREE.Group();
  clonedScene.name = "Scene";

  const scenes = avatarGroup.children
    .map((o) => {
      return findChildByName(o, "Scene");
    })
    .filter((o) => !!o);
  for (const scene of scenes) {
    addNonDuplicateAnimationClips(clonedScene, scene);
  }

  const avatarRoots = avatarGroup.children
    .map((o) => {
      return findChildByName(o, "AvatarRoot");
    })
    .filter((o) => !!o);
  const clonedAvatarRoot = avatarRoots.length ? avatarRoots[0].clone(false) : new THREE.Group();
  clonedAvatarRoot.name = "AvatarRoot";
  for (const avatarRoot of avatarRoots) {
    clonedAvatarRoot.userData = combineHubsComponents(clonedAvatarRoot.userData, avatarRoot.userData);
  }

  const skinnedMeshes = findChildrenByType(avatarGroup, "SkinnedMesh");
  if (!skinnedMeshes.length) {
    clonedScene.add(clonedAvatarRoot);
    return clonedScene;
  }

  const originalSkeleton = skinnedMeshes[0].skeleton;
  const bodySkeletonInfo = createFilteredSkeleton(originalSkeleton, BODY_BONE_NAMES);
  const headSkeletonInfo = createFilteredSkeleton(originalSkeleton, HEAD_BONE_NAMES);
  const headFallbackIndex = headSkeletonInfo.nameToIndex.get("Head");

  const bodyGroup = new THREE.Group();
  bodyGroup.name = "Body";
  const bodyContents = new THREE.Group();
  bodyContents.name = "BodyContents";
  const headGroup = new THREE.Group();
  headGroup.name = "HeadContents";

  for (const mesh of skinnedMeshes) {
    const usedBoneNames = getUsedBoneNames(mesh, originalSkeleton.bones);
    const classification = classifyMeshByBones(usedBoneNames);

    if (classification === "head") {
      const fallbackIndexForOldIndex = (oldIndex) => {
        const bone = originalSkeleton.bones[oldIndex];
        if (!bone || headFallbackIndex === undefined) return undefined;
        if (BODY_BONE_NAMES.includes(bone.name)) return headFallbackIndex;
        return undefined;
      };
      const clone = cloneMeshForSkeleton(mesh, headSkeletonInfo, fallbackIndexForOldIndex);
      if (clone) headGroup.add(clone);
    } else if (classification === "body") {
      const clone = cloneMeshForSkeleton(mesh, bodySkeletonInfo);
      if (clone) bodyContents.add(clone);
    } else if (debugConfig.debugAvatarStructure) {
      console.warn("Skipping skinned mesh during split export", mesh.name, Array.from(usedBoneNames));
    }
  }

  if (bodySkeletonInfo.root) {
    bodyContents.add(bodySkeletonInfo.root);
  }
  if (headSkeletonInfo.root) {
    headGroup.add(headSkeletonInfo.root);
  }

  const headPivot = new THREE.Group();
  headPivot.name = "Head";

  const headBone = originalSkeleton.bones.find((bone) => bone.name === HEAD_PIVOT_TOP_NAME);
  const neckBone = originalSkeleton.bones.find((bone) => bone.name === HEAD_PIVOT_BASE_NAME);
  if (headBone) {
    originalSkeleton.bones[0].updateWorldMatrix(true, true);
    const headPos = new THREE.Vector3();
    const neckPos = new THREE.Vector3();
    headBone.getWorldPosition(headPos);
    if (neckBone) {
      neckBone.getWorldPosition(neckPos);
    } else {
      neckPos.copy(headPos);
    }
    const pivotPos = headPos.clone().lerp(neckPos, 0.5);
    headPivot.position.copy(pivotPos);
    headGroup.position.sub(pivotPos);
  }

  headPivot.add(headGroup);
  bodyGroup.add(bodyContents);
  clonedAvatarRoot.add(bodyGroup);
  clonedAvatarRoot.add(headPivot);
  clonedScene.add(clonedAvatarRoot);
  return clonedScene;
}

export async function exportAvatar(avatarGroup) {
  // TODO: Re-evaluate whether we want to perform this step.
  // The intention (for now) is to make combination optional,
  // so that it is easy to debug and also if non-mergable meshes
  // are added, there's a workaround for them.
  const avatar = cloneIntoSplitAvatar(avatarGroup);
  const nodeNames = collectNodeNames(avatar);
  avatar.animations = filterAnimationClipsByNodes(avatar.animations, nodeNames);

  if (debugConfig.debugAvatarStructure) {
    console.log("avatar structure", describeObject3D(avatar));
  }

  if (debugConfig.debugGLTF) {
    console.log("avatar", avatar);
    const { gltf } = await exportGLTF(avatar, { binary: false, animations: avatar.animations });
    console.log("gltf", gltf);
  }

  const { gltf: glb } = await exportGLTF(avatar, { binary: true, animations: avatar.animations });
  return { glb };
}
