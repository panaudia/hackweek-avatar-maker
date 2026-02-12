import React, { useState, useEffect } from "react";
import { Toolbar } from "./Toolbar";
import { dispatch } from "../dispatch";
import constants from "../constants";

function dispatchUseAvatar() {
  dispatch(constants.useAvatar);
}

export function ToolbarContainer({ onGLBUploaded, randomizeConfig }) {
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    function onUploading() {
      setUploading(true);
    }
    document.addEventListener(constants.avatarUploading, onUploading);
    return () => document.removeEventListener(constants.avatarUploading, onUploading);
  }, []);

  return (
    <Toolbar>
      <div className="toolbarContent">
        <span className="appName">Choose Your Avatar</span>
        {uploading ? (
          <div className="uploadingStatus">
            <div className="spinner"></div>
            <span>Updating Avatar...</span>
          </div>
        ) : (
          <>
            <button onClick={randomizeConfig}>Randomize avatar</button>
            <button onClick={dispatchUseAvatar} className="primary">
              Use avatar
            </button>
          </>
        )}
      </div>
      <div className="toolbarNotice">
        <span>Built with <a href="https://github.com/mozilla/hackweek-avatar-maker" target="_blank">Hackweek Avatar Maker</a>. The 3D models used in this app are ©2020-2022 by individual <a href="https://www.mozilla.org" target="_blank" >mozilla.org</a> contributors.
          Content available under a <a href="https://www.mozilla.org/en-US/foundation/licensing/website-content/" target="_blank" >Creative Commons license</a>.</span>
      </div>
    </Toolbar>
  );
}
