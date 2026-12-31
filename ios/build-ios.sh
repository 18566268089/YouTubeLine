#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/ios"
DIST_DIR="$ROOT_DIR/dist"
VERSION="$(grep -E 'MARKETING_VERSION:' "$IOS_DIR/project.yml" | head -n1 | sed -E 's/.*"([^"]+)".*/\1/')"
VERSION="${VERSION:-0.2.0}"

echo "==> 1. Running shared JS tests"
node "$ROOT_DIR/tests/core.test.cjs"
node "$ROOT_DIR/tests/library.test.cjs"

echo "==> 2. Bundling shared frontend into ios/Resources/index.html"
mkdir -p "$IOS_DIR/Resources" "$DIST_DIR"
node -e '
const fs = require("fs"), path = require("path");
const root = process.argv[1];
const mods = JSON.parse(fs.readFileSync(path.join(root, "shared/modules.json"), "utf8"));
const files = [...mods.platform, ...mods.yt, ...mods.core];
const code = files.map(f => fs.readFileSync(path.join(root, "shared", f + ".js"), "utf8")).join("\n");
const style = fs.readFileSync(path.join(root, "shared/style.css"), "utf8");
const html = fs.readFileSync(path.join(root, "shared/index.html"), "utf8")
  .replace("/*STYLE*/", style)
  .replace("/*CODE*/", "\"use strict\";\n" + code);
fs.writeFileSync(path.join(root, "ios/Resources/index.html"), html, "utf8");
' "$ROOT_DIR"

echo "==> 3. Generating Xcode project with XcodeGen"
cd "$IOS_DIR"
xcodegen generate

echo "==> 4. Building unsigned Release MyUT.app (arm64, v${VERSION})"
DERIVED="$IOS_DIR/build/DerivedData"
xcodebuild \
  -project MyUT.xcodeproj \
  -scheme MyUT \
  -configuration Release \
  -sdk iphoneos \
  -arch arm64 \
  -derivedDataPath "$DERIVED" \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  build

echo "==> 5. Packaging unsigned dist/MyUT-v${VERSION}.ipa"
APP_PATH="$DERIVED/Build/Products/Release-iphoneos/MyUT.app"
STAGE="$IOS_DIR/build/PayloadStage"
rm -rf "$STAGE"
mkdir -p "$STAGE/Payload"
cp -R "$APP_PATH" "$STAGE/Payload/MyUT.app"
(cd "$STAGE" && zip -qry "$DIST_DIR/MyUT-v${VERSION}.ipa" Payload)
echo "IPA ready: $DIST_DIR/MyUT-v${VERSION}.ipa"
