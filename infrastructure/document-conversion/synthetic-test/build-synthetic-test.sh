#!/bin/sh
# Builds the SYNTHETIC TEST converter image from a locally imported base image ID.
# Usage: build-synthetic-test.sh <base-image-id> [converter|inspector]   (prints the resulting image ID)
set -eu
BASE="$1"; KIND="${2:-converter}"; echo "$BASE" | grep -Eq '^sha256:[0-9a-f]{64}$'
HERE=$(cd "$(dirname "$0")" && pwd); CTX=$(mktemp -d)
trap 'rm -r -- "$CTX"' EXIT
printf 'SGTCA.Test.Synthetic.Marker:0:*:5347544341544553545349474e41545552454f4e4c59\n' > "$CTX/daily.ndb"
NOW=$(date -u +%s); T=$(date -u '+%d %b %Y %H-%M %z'); HDR="ClamAV-VDB:$T:99001:1:90:X:X:sgtca-synthetic-test:$NOW"
printf '%s\ndaily.ndb:%s:%s\n' "$HDR" "$(stat -c%s "$CTX/daily.ndb")" "$(sha256sum "$CTX/daily.ndb" | cut -c1-64)" > "$CTX/daily.info"
tar -C "$CTX" --format=ustar -cf "$CTX/body.tar" daily.info daily.ndb; gzip -n "$CTX/body.tar"
printf '%-512s' "$HDR" > "$CTX/daily.cud"; cat "$CTX/body.tar.gz" >> "$CTX/daily.cud"
LC_ALL=C date -u -d "@$NOW" '+%a %b %e %H:%M:%S %Y' | sed 's/  / /' > "$CTX/db-time"
cp "$HERE/clamscan-synthetic-wrapper.sh" "$CTX/"
if [ "$KIND" = converter ]; then
  cp "$HERE/Dockerfile.synthetic-test-only" "$HERE/../converter.py" "$HERE/../converter-info.py" "$CTX/"; FILE=Dockerfile.synthetic-test-only; TAG=sgtca-converter:synthetic-test-only
elif [ "$KIND" = inspector ]; then
  cp "$HERE/Dockerfile.inspector-synthetic-test-only" "$HERE/../../document-inspection/inspector-info.py" "$CTX/"; FILE=Dockerfile.inspector-synthetic-test-only; TAG=sgtca-inspector:synthetic-test-only
else exit 2; fi
DOCKER_BUILDKIT=0 docker build --no-cache -q -f "$CTX/$FILE" --build-arg BASE_IMAGE="$BASE" -t "$TAG" "$CTX"
