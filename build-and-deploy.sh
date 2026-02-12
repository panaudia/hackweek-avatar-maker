#!/usr/bin/env bash
set -euo pipefail

HAM_DIR="$(cd "$(dirname "$0")" && pwd)"
WEB_APP_DIR="$HAM_DIR/../lark_audio/src/lark/apps/http/web/altogether"
HAM_STATIC="$WEB_APP_DIR/static/js/ham"
TEMPLATE="$WEB_APP_DIR/templates/hackweek-avatar-maker.html"

echo "Building avatar maker..."
cd "$HAM_DIR"
npm run build

echo "Clearing old ham files..."
rm -f "$HAM_STATIC"/*.js "$HAM_STATIC"/*.js.map "$HAM_STATIC"/*.txt "$HAM_STATIC"/*.ttf

echo "Copying dist to $HAM_STATIC..."
cp "$HAM_DIR"/dist/* "$HAM_STATIC/"

# Find the new filenames (main bundle + vendor chunk with any numeric prefix)
MAIN_JS=$(basename "$(ls "$HAM_STATIC"/main-*.js | grep -v '\.map$')")
VENDOR_JS=$(basename "$(ls "$HAM_STATIC"/[0-9]*-*.js | grep -v '\.map$')")

echo "Updating template references..."
echo "  main:   $MAIN_JS"
echo "  vendor: $VENDOR_JS"

# Update the script tags in the template
sed -i '' "s|js/ham/main-[^'\"]*\.js|js/ham/$MAIN_JS|g" "$TEMPLATE"
sed -i '' "s|js/ham/[0-9]*-[^'\"]*\.js|js/ham/$VENDOR_JS|g" "$TEMPLATE"

echo "Done!"
