#!/bin/sh
# Builds the Firefox version into dist/firefox and packs it as a zip for addons.mozilla.org.
# The code is shared with Chrome; only the manifest differs: Firefox runs the
# background as a page (which can join Reddit videos itself, so it needs no
# offscreen document) and needs an add-on id.
set -e
cd "$(dirname "$0")"

ID="grabbit@hidden-bluuu"
BACKGROUND='["core/mux.js", "core/merge.js", "background.js"]'

OUT=dist/firefox
VERSION=$(jq -r .version manifest.json)
ZIP="dist/grabbit-firefox-$VERSION.zip"

rm -rf "$OUT" "$ZIP"
mkdir -p "$OUT"
rsync -a \
  --exclude .git --exclude dist --exclude .DS_Store --exclude .gitignore \
  --exclude '*.md' --exclude '*.sh' --exclude manifest.json \
  --exclude offscreen.html --exclude offscreen.js \
  ./ "$OUT/"

jq --arg id "$ID" --argjson scripts "$BACKGROUND" '
  .background = { scripts: $scripts }
  | .permissions -= ["offscreen"]
  | .browser_specific_settings = {
      gecko: {
        id: $id,
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] }
      },
      gecko_android: { strict_min_version: "142.0" }
    }' manifest.json > "$OUT/manifest.json"

(cd "$OUT" && zip -qrX "../../$ZIP" .)
echo "Built $OUT and $ZIP"
