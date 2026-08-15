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
app="$project_dir/broker/KeyringSeamBroker.app"
archive="$output_dir/keyringseam-broker-notarization.zip"
result="$output_dir/notarization-result.json"
log="$output_dir/notarization-log.json"

node "$project_dir/scripts/verify-broker.mjs"
mkdir -p "$output_dir"
for output_path in "$archive" "$result" "$log"; do
  if [ -e "$output_path" ]; then
    printf 'Refusing to overwrite existing notarization output: %s\n' "$output_path" >&2
    exit 73
  fi
done

/usr/bin/ditto -c -k --keepParent "$app" "$archive"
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
xcrun stapler staple "$app"
node "$project_dir/scripts/verify-broker-notarization.mjs" "$result" "$log" "$app"

printf 'Apple accepted and stapled submission %s\n' "$submission_id"
printf 'Submitted archive: %s\n' "$archive"
printf 'Structured result: %s\n' "$result"
printf 'Structured log: %s\n' "$log"
