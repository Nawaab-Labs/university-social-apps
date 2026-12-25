#!/usr/bin/env bash
# Smoke tests for a built image, run by .github/workflows/scrape-worker-image.yml
# before anything is published. Needs docker, curl and jq. A fake server and a
# fake portal only; the managed runs are on a network with no way out.
#
#   packages/scrape-worker/ci/smoke.sh image <public image>
#   packages/scrape-worker/ci/smoke.sh chrome <image with Google Chrome>
set -euo pipefail

mode=${1:?usage: smoke.sh image|chrome IMAGE}
image=${2:?usage: smoke.sh image|chrome IMAGE}
here=$(cd "$(dirname "$0")" && pwd)
package=$(dirname "$here")

# The restrictions every deployment of this image uses.
restrict=(--read-only --tmpfs /tmp --cap-drop=all --security-opt no-new-privileges --memory=2g --cpus=2 --pids-limit=512)

fail() { echo "::error::$*" >&2; exit 1; }
step() { echo "== $*"; }

if [ "$mode" = chrome ]; then
  step "Google Chrome starts under the restrictions"
  docker run --rm "${restrict[@]}" --network none -v "$here/browser.mjs:/app/browser.mjs:ro" \
    --entrypoint /usr/bin/tini "$image" -- node /app/browser.mjs
  exit 0
fi
[ "$mode" = image ] || fail "unknown mode $mode"

work=$(mktemp -d)
network="smoke-$$"
containers=()
cleanup() {
  [ ${#containers[@]} -eq 0 ] || docker rm -f "${containers[@]}" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  chmod -R u+w "$work" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

step "Restrictions"
[ "$(docker image inspect "$image" --format '{{.Config.User}}')" = "10001:10001" ] || fail "the image does not run as 10001"
[ "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.licenses"}}')" = "PolyForm-Strict-1.0.0" ] || fail "licence label"
# shellcheck disable=SC2016 # Expanded inside the container.
docker run --rm "${restrict[@]}" --network none --entrypoint sh "$image" -ec '
  test "$(id -u)" = 10001
  grep -Eq "^CapEff:[[:space:]]0+$" /proc/self/status
  grep -Eq "^NoNewPrivs:[[:space:]]1$" /proc/self/status
  ! touch /app/x 2>/dev/null
  touch /tmp/x
  test -f /app/LICENSE && test -f /app/THIRD_PARTY_NOTICES.md
'

step "Standalone: token, host and origin checks, then a code is typed"
containers+=(smoke-standalone)
docker run -d --name smoke-standalone "${restrict[@]}" -e SCRAPE_WORKER_HOST=0.0.0.0 -p 127.0.0.1:18080:8080 \
  -v "$here/sample-scraper:/scrapers/sample:ro" "$image" >/dev/null
url=http://127.0.0.1:18080
for _ in $(seq 1 50); do curl -sf "$url/healthz" >/dev/null && break; sleep 0.2; done
token=$(docker logs smoke-standalone 2>&1 | sed -n 's/^Access token: //p')
[ -n "$token" ] || fail "no access token was printed"
auth=(-H 'x-scrape-worker: 1' -H "Authorization: Bearer $token")
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
expect() { local want=$1 got; shift; got=$(status "$@"); [ "$got" = "$want" ] || fail "expected $want, got $got: ${*: -1}"; }
expect 401 -H 'x-scrape-worker: 1' "$url/api/scrapers"
expect 403 -H "Authorization: Bearer $token" "$url/api/scrapers"
expect 421 "${auth[@]}" -H 'Host: other.example' "$url/api/scrapers"
expect 403 "${auth[@]}" -H 'Origin: http://other.example' "$url/api/scrapers"
expect 403 "${auth[@]}" -H 'Sec-Fetch-Site: cross-site' "$url/api/scrapers"
job=$(curl -sf "${auth[@]}" -H 'Content-Type: application/json' \
  -d '{"scraper":"mounted:sample","trust":true,"credentials":{"username":"sample-user"}}' "$url/api/jobs" | jq -r .id)
for _ in $(seq 1 50); do curl -sf "${auth[@]}" "$url/api/jobs/$job" | jq -e '.code' >/dev/null && break; sleep 0.2; done
expect 204 "${auth[@]}" -H 'Content-Type: application/json' -d '{"code":"424242"}' "$url/api/jobs/$job/code"
for _ in $(seq 1 50); do curl -sf "${auth[@]}" "$url/api/jobs/$job" | jq -e '.status == "completed"' >/dev/null && break; sleep 0.2; done
curl -sf "${auth[@]}" "$url/api/jobs/$job" | jq -e '.result.records.typed == "424242"' >/dev/null || fail "no records after the code"
if docker logs smoke-standalone 2>&1 | grep -Eq 'sample-user|424242'; then fail "the log holds what was typed"; fi

step "Managed: claim, post results, complete, release on SIGTERM"
docker network create --internal "$network" >/dev/null
printf 'fake-identity-token\n' >"$work/token"
chmod 644 "$work/token"
stage_job() { jq -nc --arg id "$1" --arg usn "$2" '{id:$id,kind:"private_details",usn:$usn,dob_dd:"07",dob_mm:"08",dob_yyyy:"2001",second_factor_type:"mother_mobile",second_factor_value:"5551234567",attempts:2}'; }
server() {
  docker rm -f smoke-server >/dev/null 2>&1 || true
  containers+=(smoke-server)
  docker run -d --name smoke-server "${restrict[@]}" --network "$network" -e "QUEUE=$1" \
    -v "$here/fakeServer.mjs:/srv/server.mjs:ro" --entrypoint node "$image" /srv/server.mjs >/dev/null
  sleep 2
}
seen() { docker logs smoke-server 2>/dev/null | jq -se "$1" >/dev/null; }
until_seen() { for _ in $(seq 1 100); do seen "$1" && return 0; sleep 0.2; done; docker logs smoke-worker >&2 || true; fail "never saw: $1"; }
# The fake portal is the test fixture: it also stands in for Google Chrome.
worker=("${restrict[@]}" --network "$network"
  -v "$package/test/fixtures/fakePortal.mjs:/app/fakePortal.mjs:ro" -v "$work/token:/run/token:ro"
  -e WORKER_API_BASE=http://smoke-server:8000 -e WORKER_AUTH_MODE=oidc-file -e WORKER_IDENTITY_TOKEN_FILE=/run/token)
quiet() { if docker logs smoke-worker 2>&1 | grep -Eq '5551234567|sample@example|fake-identity-token|1XX00XX'; then fail "the worker log holds personal values"; fi; }

server "[$(stage_job first 1XX00XX001),$(stage_job second 1XX00XX999)]"
containers+=(smoke-worker)
docker run -d --name smoke-worker "${worker[@]}" -e POLL_INTERVAL_MS=500 -e SHUTDOWN_GRACE_MS=1000 \
  --entrypoint /usr/bin/tini "$image" -- node --import /app/fakePortal.mjs /app/packages/scrape-worker/dist/cli.js managed >/dev/null
until_seen 'any(.[]; (.route|endswith("/first")) and .body.status=="done") and any(.[]; (.route|endswith("/second")) and .body.stage=="login")'
docker stop -t 30 smoke-worker >/dev/null
[ "$(docker inspect smoke-worker --format '{{.State.ExitCode}}')" = 0 ] || fail "the worker did not exit cleanly"
seen '(map(.route=="/api/worker/results")|index(true)) < (map(.body.status=="done")|index(true))' || fail "results were not posted before completion"
seen 'any(.[]; .route=="/api/worker/pipeline/jobs/second/release" and .body.attempt==2)' || fail "the unfinished job was not released"
seen 'all(.[]; .auth=="Bearer fake-identity-token")' || fail "a request had no identity"
quiet
docker rm smoke-worker >/dev/null

step "Managed: one execution through each Cloud Run start path"
credentials=(-e SCRAPE_USN=1XX00XX001 -e SCRAPE_DD=07 -e SCRAPE_MM=08 -e SCRAPE_YYYY=2001
  -e SCRAPE_SECOND_FACTOR_TYPE=mother_mobile -e SCRAPE_SECOND_FACTOR_VALUE=5551234567)
server '[]'
docker run --name smoke-worker "${worker[@]}" "${credentials[@]}" -e SCRAPE_KIND=private_details -e SCRAPE_JOB_ID=single -e SCRAPE_ATTEMPT=1 \
  --entrypoint node "$image" --import /app/fakePortal.mjs /app/scraper/run_stage.js
seen 'any(.[]; (.route|endswith("/single")) and .body.status=="done")' || fail "run_stage.js did not complete its job"
quiet
docker rm smoke-worker >/dev/null
docker run --name smoke-worker "${worker[@]}" "${credentials[@]}" \
  -e 'SCRAPE_STAGES=[{"id":"1XX00XX001::private_details","kind":"private_details","attempt":1}]' \
  --entrypoint node "$image" --import /app/fakePortal.mjs /app/scraper/run_stages.js
seen 'any(.[]; (.route|endswith("private_details")) and .body.status=="done")' || fail "run_stages.js did not complete its job"
quiet
docker rm smoke-worker >/dev/null

step "Metrics: counts only"
containers+=(smoke-metrics)
docker run -d --name smoke-metrics "${worker[@]}" "$image" metrics >/dev/null
sleep 2
docker run --rm "${restrict[@]}" --network "$network" --entrypoint node "$image" --input-type=module -e '
  const reply = await (await fetch("http://smoke-metrics:9090/stats")).json()
  if (Object.keys(reply).sort().join() !== "desired_workers,limit,paused_until,queued_ready,running") process.exit(1)
'

step "No secret, no Google Chrome and no code reader in the files or the history"
if docker history --no-trunc --format '{{.CreatedBy}}' "$image" | grep -Eiq 'password=|secret=|token=|api_key=|google-chrome'; then
  fail "the image history names a secret or Chrome"
fi
containers+=(smoke-export)
docker create --name smoke-export "$image" >/dev/null
mkdir "$work/fs"
docker export smoke-export | tar -x -C "$work/fs" --no-same-owner --exclude='dev/*'
cd "$work/fs"
[ -z "$(find . -type f \( -name chrome -o -name 'google-chrome*' -o -name chromium -o -name chrome-headless-shell -o -name '*.deb' \))" ] || fail "a browser is in the image"
[ -z "$(find . \( -iname '*ocr*' -o -iname '*tesseract*' -o -iname '*paddle*' -o -iname '*onnx*' -o -iname '*captcha*' -o -iname '*.traineddata' \))" ] || fail "code reader files are in the image"
if grep -rIiqE 'createOcrClient|ocr_service|OCR_ENDPOINT|tesseract|paddleocr|ddddocr' app; then fail "the app names a code reader"; fi
[ -z "$(find app home root tmp \( -name '.env*' -o -name '*.pem' -o -name '*.key' -o -name '.npmrc' -o -name 'id_rsa*' -o -name '*.p12' \) 2>/dev/null)" ] || fail "secret-like files"
if grep -rIqE 'BEGIN [A-Z ]*PRIVATE KEY|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{36}' app etc root home tmp 2>/dev/null; then fail "secret-like text"; fi

echo "All smoke tests passed."
