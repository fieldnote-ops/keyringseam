#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf 'Usage: %s "Developer ID Application: Name (TEAMID)"\n' "$0" >&2
  exit 64
fi

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
helper="$project_dir/bin/keyringseam-helper"
identity=$1

"$project_dir/scripts/build-helper.sh"
/usr/bin/codesign --force --options runtime --timestamp --sign "$identity" "$helper"
KEYRINGSEAM_REQUIRE_DEVELOPER_ID=1 node "$project_dir/scripts/verify-helper.mjs"

printf 'Signed %s with %s\n' "$helper" "$identity"
