#!/bin/sh
set -eu
umask 077

if [ "$#" -ne 2 ]; then
  printf 'Usage: %s <notarytool-keychain-profile> <output-directory>\n' "$0" >&2
  exit 64
fi

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
profile=$1
output_dir=$2
helper="$project_dir/bin/keyringseam-helper"

KEYRINGSEAM_REQUIRE_DEVELOPER_ID=1 node "$project_dir/scripts/verify-helper.mjs"
mkdir -p "$output_dir"
archive="$output_dir/keyringseam-helper-notarization.zip"
result="$output_dir/notarization-result.json"
log="$output_dir/notarization-log.json"
for output_path in "$archive" "$result" "$log"; do
  if [ -e "$output_path" ]; then
    printf 'Refusing to overwrite existing notarization output: %s\n' "$output_path" >&2
    exit 73
  fi
done
/usr/bin/ditto -c -k --keepParent "$helper" "$archive"
xcrun notarytool submit "$archive" \
  --keychain-profile "$profile" \
  --wait \
  --output-format json > "$result"

status=$(/usr/bin/plutil -extract status raw -o - "$result")
submission_id=$(/usr/bin/plutil -extract id raw -o - "$result")
if [ "$status" != "Accepted" ] || [ -z "$submission_id" ]; then
  printf 'Apple notarization did not return an accepted submission. Result: %s\n' "$result" >&2
  exit 1
fi

xcrun notarytool log "$submission_id" --keychain-profile "$profile" "$log"
node "$project_dir/scripts/verify-notarization.mjs" "$result" "$log" "$helper"

printf 'Apple accepted submission %s for %s\n' "$submission_id" "$archive"
printf 'Structured result: %s\n' "$result"
printf 'Structured log: %s\n' "$log"
