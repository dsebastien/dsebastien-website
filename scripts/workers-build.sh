#!/usr/bin/env bash
# The full deploys at Cloudflare (issue 290). This is the deploy command of the
# build of a Worker in Workers Builds: it clones the content store, then runs
# the deploy of the target of that Worker. It runs only in Workers Builds. The
# production host is deployed only from the branch deploy/production, and only
# while the build variable PRODUCTION_BUILDS is `on` (point 7 of issue 290).
#
# Each branch has one fixed Worker (point 6 of issue 290): the build token can
# edit every Worker of the account, so a target copied to the wrong build
# stops here. The names are SHA-256 hashes: this repository names no Worker.
#
# Build variables: NOTES_TARGET (the JSON of the target file),
# CONTENT_STORE_REPO (owner/name), NODE_OPTIONS (the heap limit), and on the
# production Worker PRODUCTION_BUILDS (`on` or nothing: no build deploys).
# Build secrets: CONTENT_STORE_TOKEN (read-only, the content store only) and
# VAULT_PUBLISH_SEAL_KEY. No value is printed.
#
# PROTOTYPE OF ISSUE 309, this branch only: the build makes and deploys the
# French part, a second Worker on the preview host. The Worker that the build
# is connected to is not touched: `scripts/deploy-part.ts` refuses every other
# name and route, and the variables by which the host forces the name of the
# connected Worker on wrangler leave the environment below. Never merge this.
set -euo pipefail

stamp() {
    printf '[build %(%H:%M:%S)T +%ss] %s\n' -1 "${SECONDS}" "$1"
}

[[ "${WORKERS_CI:-}" == "1" ]] || { echo 'this script runs only in Workers Builds'; exit 1; }
for name in NOTES_TARGET CONTENT_STORE_REPO CONTENT_STORE_TOKEN VAULT_PUBLISH_SEAL_KEY; do
    [[ -n "${!name:-}" ]] || { echo "${name} is not set"; exit 1; }
done
node -e '
const target = JSON.parse(process.env.NOTES_TARGET)
const production = process.env.WORKERS_CI_BRANCH === "deploy/production"
const worker = production
    ? "ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309"
    : "ca56d0d063e31c5878be4ba3b4e048f48e85b8f0f8607758217b5bc34a94906e"
const name = require("node:crypto").createHash("sha256").update(String(target.worker)).digest("hex")
process.exit(name === worker && (target.noindex === true) === !production ? 0 : 1)
' || { echo 'the target does not match the branch'; exit 1; }
# A host that is indexed needs the switch: a build that starts by mistake (the
# setup, a first push of the branch) stops here, before any step.
node -e '
const { NOTES_TARGET, PRODUCTION_BUILDS } = process.env
process.exit(JSON.parse(NOTES_TARGET).noindex === true || PRODUCTION_BUILDS === "on" ? 0 : 1)
' || { echo 'PRODUCTION_BUILDS is not on: this build does not deploy the production host'; exit 1; }

# The prototype runs on the preview only: no build of production ever takes this path.
[[ "${WORKERS_CI_BRANCH:-}" != "deploy/production" ]] || { echo 'the prototype never builds production'; exit 1; }
stamp "the host forces a Worker name: $([[ -n "${WRANGLER_CI_OVERRIDE_NAME:-}" ]] && echo yes || echo no), a Worker tag: $([[ -n "${WRANGLER_CI_MATCH_TAG:-}" ]] && echo yes || echo no)"
unset WRANGLER_CI_OVERRIDE_NAME WRANGLER_CI_MATCH_TAG WRANGLER_OUTPUT_FILE_DIRECTORY WRANGLER_OUTPUT_FILE_PATH

stamp "token of the build: $([[ -n "${CLOUDFLARE_API_TOKEN:-}" ]] && echo set || echo 'not set')"
stamp "cpus $(nproc), memory $(awk '/MemTotal/ { print int($2 / 1024) " MB" }' /proc/meminfo), free disk $(df -h . | awk 'NR == 2 { print $4 }')"

work="$(mktemp -d)"
printf '%s' "${NOTES_TARGET}" > "${work}/target.json"
mkdir "${work}/attachments"

# The peak memory of the build: the cgroup when it tells, else the machine.
peak_file="${work}/peak"
(
    peak=0
    while true; do
        if [[ -r /sys/fs/cgroup/memory.current ]]; then
            used=$(( $(cat /sys/fs/cgroup/memory.current) / 1048576 ))
        else
            used=$(awk '/MemTotal/ { t = $2 } /MemAvailable/ { a = $2 } END { print int((t - a) / 1024) }' /proc/meminfo)
        fi
        (( used > peak )) && peak=${used} && echo "${peak}" > "${peak_file}"
        sleep 2
    done
) &
sampler=$!
trap 'kill "${sampler}" 2> /dev/null || true' EXIT

stamp 'clone of the content store'
auth="Authorization: Basic $(printf 'x-access-token:%s' "${CONTENT_STORE_TOKEN}" | base64 -w 0)"
if ! git -c "http.https://github.com/.extraHeader=${auth}" clone --quiet \
    "https://github.com/${CONTENT_STORE_REPO}.git" "${work}/store" 2> "${work}/clone.log"; then
    # Another line of git can name a file of the content store.
    grep -E '^(remote: |fatal: (unable to access|Authentication failed|could not read))' \
        "${work}/clone.log" || true
    echo "the clone of the content store failed: GitHub refused or lost the token, or the"
    echo "repository name is wrong. Renew the build secret CONTENT_STORE_TOKEN (a fine-grained"
    echo "token, Contents read-only, this repository only) and check CONTENT_STORE_REPO."
    exit 1
fi
# The deploy fetches the copy again: the header stays in the config of the copy.
git -C "${work}/store" config "http.https://github.com/.extraHeader" "${auth}"
unset auth CONTENT_STORE_TOKEN
stamp "content revision $(git -C "${work}/store" rev-parse --short HEAD)"

stamp 'install'
# The scripts of a package never see the secrets of the deploy.
env -u VAULT_PUBLISH_SEAL_KEY -u CLOUDFLARE_API_TOKEN \
    -u NOTES_DEPLOY_CLOUDFLARE_API_TOKEN bun install --frozen-lockfile

stamp 'deploy of the French part'
status=0
# Astro moves files from the clone to the output, so both are on one disk.
part="${PWD}/.cache/part"
mkdir -p "${part}"
# The salt makes every page differ from the pages that are on the host already,
# so this run measures the upload of a whole part.
bun scripts/deploy-part.ts --target "${work}/target.json" --content-store "${work}/store" \
    --work "${part}" --salt "${PART_SALT:-cloud-1}" 2>&1 \
    | while IFS= read -r line; do printf '%(%H:%M:%S)T %s\n' -1 "${line}"; done \
    || status=$?

stamp "end of the deploy, status ${status}"
if [[ -r /sys/fs/cgroup/memory.peak ]]; then
    stamp "peak memory of the cgroup: $(( $(cat /sys/fs/cgroup/memory.peak) / 1048576 )) MB"
fi
stamp "peak memory sampled: $(cat "${peak_file}" 2> /dev/null || echo '?') MB"
# The upload step of wrangler, from its debug log (issue 232).
for log in "${HOME}"/.config/.wrangler/logs/*.log "${XDG_CONFIG_HOME:-/nonexistent}"/.wrangler/logs/*.log; do
    [[ -r "${log}" ]] || continue
    grep -E -m 20 'new or modified|Uploaded|Success|Deployed|Current Version' "${log}" || true
done
exit "${status}"
