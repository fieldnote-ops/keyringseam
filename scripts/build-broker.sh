#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
source_file="$project_dir/src/keyringseam-broker.swift"
info_plist="$project_dir/packaging/KeyringSeamBroker-Info.plist"
entitlements="$project_dir/packaging/KeyringSeamBroker.entitlements"
output_app="$project_dir/broker/KeyringSeamBroker.app"
team_id="TU8DF2JWHF"
bundle_id="org.fieldnote.keyringseam.broker"
access_group="$team_id.$bundle_id"

: "${KEYRINGSEAM_SIGN_IDENTITY:?Set KEYRINGSEAM_SIGN_IDENTITY to the exact Developer ID Application identity}"
: "${KEYRINGSEAM_PROVISIONING_PROFILE:?Set KEYRINGSEAM_PROVISIONING_PROFILE to the downloaded Developer ID provisioning profile}"

test -f "$KEYRINGSEAM_PROVISIONING_PROFILE"
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT HUP INT TERM
profile_plist="$build_dir/profile.plist"

/usr/bin/security cms -D -i "$KEYRINGSEAM_PROVISIONING_PROFILE" > "$profile_plist"
node "$project_dir/scripts/verify-broker-profile.mjs" "$profile_plist" "$team_id" "$bundle_id" "$access_group"

sdk_path=$(xcrun --sdk macosx --show-sdk-path)
xcrun swiftc -Osize -whole-module-optimization -sdk "$sdk_path" -target arm64-apple-macosx13.0 "$source_file" -o "$build_dir/broker-arm64"
xcrun swiftc -Osize -whole-module-optimization -sdk "$sdk_path" -target x86_64-apple-macosx13.0 "$source_file" -o "$build_dir/broker-x86_64"
lipo -create "$build_dir/broker-arm64" "$build_dir/broker-x86_64" -output "$build_dir/KeyringSeamBroker"

mkdir -p "$build_dir/KeyringSeamBroker.app/Contents/MacOS"
install -m 0755 "$build_dir/KeyringSeamBroker" "$build_dir/KeyringSeamBroker.app/Contents/MacOS/KeyringSeamBroker"
install -m 0644 "$info_plist" "$build_dir/KeyringSeamBroker.app/Contents/Info.plist"
install -m 0644 "$KEYRINGSEAM_PROVISIONING_PROFILE" "$build_dir/KeyringSeamBroker.app/Contents/embedded.provisionprofile"

node "$project_dir/scripts/sign-broker.mjs" "$KEYRINGSEAM_SIGN_IDENTITY" "$entitlements" "$build_dir/KeyringSeamBroker.app"
/usr/bin/codesign --verify --deep --strict --verbose=2 "$build_dir/KeyringSeamBroker.app"

mkdir -p "$project_dir/broker"
if [ -e "$output_app" ]; then
  printf 'Refusing to overwrite existing broker bundle: %s\n' "$output_app" >&2
  exit 1
fi
mv "$build_dir/KeyringSeamBroker.app" "$output_app"
printf 'Built provisioned broker %s\n' "$output_app"
