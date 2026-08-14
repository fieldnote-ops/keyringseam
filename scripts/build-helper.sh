#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
source_file="$project_dir/src/keychain-helper.swift"
output_dir="$project_dir/bin"
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT HUP INT TERM

sdk_path=$(xcrun --sdk macosx --show-sdk-path)
common_flags="-Osize -whole-module-optimization -sdk $sdk_path"

# shellcheck disable=SC2086
xcrun swiftc $common_flags -target arm64-apple-macosx13.0 "$source_file" -o "$build_dir/helper-arm64"
# shellcheck disable=SC2086
xcrun swiftc $common_flags -target x86_64-apple-macosx13.0 "$source_file" -o "$build_dir/helper-x86_64"

mkdir -p "$output_dir"
lipo -create "$build_dir/helper-arm64" "$build_dir/helper-x86_64" -output "$build_dir/keyringseam-helper"
install -m 0755 "$build_dir/keyringseam-helper" "$output_dir/keyringseam-helper"
/usr/bin/codesign --force --sign - "$output_dir/keyringseam-helper"

printf 'Built %s (%s)\n' "$output_dir/keyringseam-helper" "$(lipo -archs "$output_dir/keyringseam-helper")"
