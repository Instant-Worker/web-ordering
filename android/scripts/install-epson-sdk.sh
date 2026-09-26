#!/usr/bin/env bash
# Copies the Epson ePOS SDK for Android into the app module, where the build expects it:
#   app/libs/ePOS2.jar, app/libs/EULA.en.txt and app/src/main/jniLibs/<abi>/libepos2.so
# Both locations are gitignored; the SDK's licence does not allow publishing it in this repository.
#
# Usage: scripts/install-epson-sdk.sh <ePOS_SDK_Android_vX.Y.Z.zip or its unzipped folder>
set -euo pipefail

source="${1:?Usage: $0 <ePOS_SDK_Android zip or folder>}"
app="$(cd "$(dirname "$0")/../app" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [ -d "$source" ]; then
  sdk="$source"
else
  unzip -q "$source" -d "$work"
  sdk="$(dirname "$(find "$work" -name ePOS2.jar -print -quit)")"
fi
[ -f "$sdk/ePOS2.jar" ] || { echo "ePOS2.jar not found in $source" >&2; exit 1; }
[ -f "$sdk/EULA.en.txt" ] || { echo "EULA.en.txt not found in $source; use the official download from Epson" >&2; exit 1; }

mkdir -p "$app/libs"
cp "$sdk/ePOS2.jar" "$sdk/EULA.en.txt" "$app/libs/"
for abi in arm64-v8a armeabi-v7a x86_64; do
  if [ -f "$sdk/$abi/libepos2.so" ]; then
    mkdir -p "$app/src/main/jniLibs/$abi"
    cp "$sdk/$abi/libepos2.so" "$app/src/main/jniLibs/$abi/"
  fi
done

version="$(grep -m1 -o 'Version [0-9.a-z]*' "$sdk/README.en.txt" 2>/dev/null || echo 'version unknown')"
echo "Installed Epson ePOS SDK for Android ($version) into $app"
