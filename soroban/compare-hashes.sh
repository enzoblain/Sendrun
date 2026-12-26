#!/usr/bin/env bash
# Compares the four contracts of a folder with the hashes published in
# docs/api.md, the only place that lists them. Fails if one differs.
# Usage: compare-hashes.sh [folder], by default the output of the build.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
folder=${1:-$root/soroban/target/wasm32v1-none/release}
failed=0

printf '%-10s %-64s %-64s\n' contract expected found
for name in factory relay rehearsal shop; do
  expected=$(sed -nE "s/^\| (sample )?$name \| \`([0-9a-f]{64})\` \|$/\2/p" "$root/docs/api.md")
  file="$folder/sendrun_$name.wasm"
  found=missing
  [ ! -s "$file" ] || found=$(shasum -a 256 "$file" | cut -d ' ' -f 1)
  verdict=same
  if [ "$found" != "$expected" ]; then
    verdict=DIFFERENT
    failed=1
  fi
  printf '%-10s %-64s %-64s %s\n' "$name" "${expected:-not in docs/api.md}" "$found" "$verdict"
done
exit "$failed"
