#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }

dry_run=0
case "${1:-}" in
    "") ;;
    --dry-run) dry_run=1 ;;
    -h|--help) printf '%s\n' 'Usage: scripts/install.sh [--dry-run]'; exit 0 ;;
    *) die 'Usage: scripts/install.sh [--dry-run]' ;;
esac
[[ $# -le 1 ]] || die 'Usage: scripts/install.sh [--dry-run]'
[[ "$(uname -s)" == Darwin && "$EUID" != 0 ]] || die 'Run the installer as a regular macOS user.'

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
install_home="${GEMINI_BRIDGE_INSTALL_HOME:-$HOME}"
[[ "$install_home" = /* && -d "$install_home" && -O "$install_home" ]] || die 'The install home must be an absolute user-owned directory.'
install_home="$(cd -- "$install_home" && pwd -P)"
support="$install_home/Library/Application Support"
config="$install_home/.gemini/config"
destinations=("$support/AntigravityGeminiBridge" "$config/plugins/gemini-web-bridge" "$config/skills/gemini")
marker='.gemini-web-bridge-install'

node_bin="$(command -v node || true)"
[[ "$node_bin" = /* && -f "$node_bin" && -x "$node_bin" ]] || die 'Node.js 22 or newer must be available on PATH.'
node_bin="$("$node_bin" -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1); console.log(process.execPath)')" ||
    die 'Node.js 22 or newer is required.'
[[ "$node_bin" = /* && -f "$node_bin" && -x "$node_bin" ]] || die 'Could not resolve the installed Node.js executable.'

owned_install() {
    [[ -d "$1" && -O "$1" && ! -L "$1" && -f "$1/$marker" && -O "$1/$marker" && ! -L "$1/$marker" ]] &&
        cmp -s "$1/$marker" <(printf '%s\n' 'gemini-web-bridge-mcp-v1')
}

check_parents() {
    "$node_bin" - "$install_home" "$support" "$config" <<'NODE' || exit 1
const fs = require("node:fs");
const path = require("node:path");
const [installHome, support, config] = process.argv.slice(2);
const uid = process.getuid();
const paths = [
    installHome,
    path.dirname(support),
    support,
    path.dirname(config),
    config,
    path.join(config, "plugins"),
    path.join(config, "skills")
];
for (const dir of paths) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o022) !== 0) {
        console.error(`Unsafe install parent (${dir}). It must be a user-owned, non-symlink directory not writable by group or others.`);
        process.exit(1);
    }
}
NODE
}

check_destinations() {
    local dir
    for dir in "${destinations[@]}"; do
        if [[ -e "$dir" || -L "$dir" ]] && ! owned_install "$dir"; then
            if (( dry_run )); then
                printf 'Existing unmanaged destination (%s). A real install requires moving it first.\n' "${dir##*/}"
            else
                die "Existing unmanaged destination (${dir##*/}). Move it before installing."
            fi
        fi
    done
}

docker_bin="$("$node_bin" "$repo/host/host-bridge.cjs" --docker-path)"
"$docker_bin" --context desktop-linux info >/dev/null 2>&1 || die 'Start Docker Desktop and wait for its local engine.'
check_parents
check_destinations
if (( dry_run )); then
    printf '%s\n' \
        'Dry run passed Node.js and local Docker Desktop checks.' \
        'Would build and load a local image, then pin its SHA-256 image ID in the plugin MCP config.' \
        'Would generate or retain a 64-hex local pairing secret and install the extension, plugin, /gemini skill and launcher.' \
        'Dry run made no installation changes.'
    exit 0
fi

mkdir -p -- "$support" "$config/plugins" "$config/skills"
check_parents
lock="$config/.gemini-web-bridge.lock"
mkdir -- "$lock" 2>/dev/null || die 'Another bridge install or uninstall holds the installation lock.'
stages=("" "" "")
committing=0
committed=0

cleanup() {
    local status=$? i stage dir recovery_failed=0
    trap - EXIT
    for i in 2 1 0; do
        stage="${stages[$i]}"
        [[ -n "$stage" ]] || continue
        dir="${destinations[$i]}"
        if (( committing && ! committed )); then
            if [[ ! -e "$stage/new" ]] && ! mv -- "$dir" "$stage/new"; then
                recovery_failed=1
                continue
            fi
            if [[ -d "$stage/old" ]] && ! mv -- "$stage/old" "$dir"; then
                recovery_failed=1
                continue
            fi
        fi
        rm -rf -- "$stage" || status=1
    done
    if (( recovery_failed )); then
        printf '%s\n' 'Rollback needs attention. The staged backups and installation lock were retained.' >&2
        exit 1
    fi
    rmdir -- "$lock" || status=1
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
check_destinations

for i in 0 1 2; do
    dir="${destinations[$i]}"
    stages[$i]="$(mktemp -d "${dir%/*}/.gemini-web-bridge.XXXXXXXX")"
    mkdir -- "${stages[$i]}/new"
    printf '%s\n' 'gemini-web-bridge-mcp-v1' > "${stages[$i]}/new/$marker"
done

# Per-build attestations would change the local index digest on an unchanged rebuild.
metadata="${stages[0]}/image.json"
"$docker_bin" --context desktop-linux build --load --provenance=false --sbom=false --metadata-file "$metadata" "$repo/container"
image_refs="$("$node_bin" -e '
    const m = require(process.argv[1]);
    for (const k of ["containerimage.digest", "containerimage.config.digest"]) {
        if (/^sha256:[0-9a-f]{64}$/.test(m[k])) console.log(m[k]);
    }
' "$metadata")"
image_id=
while IFS= read -r image_ref; do
    if [[ -n "$image_ref" ]] &&
        image_id="$("$docker_bin" --context desktop-linux image inspect --format '{{.Id}}' "$image_ref" 2>/dev/null)"; then
        break
    fi
done <<< "$image_refs"
[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'The local engine did not return an immutable image ID.'

app="${stages[0]}/new"
plugin="${stages[1]}/new"
skill="${stages[2]}/new"
mkdir -p -- "$app/pairing" "$app/sample" "$app/extension/icons" "$plugin/skills/gemini"
cp -- "$repo/host/host-bridge.cjs" "$app/host-bridge.cjs"
cp -- "$repo/sample/hello.txt" "$app/sample/hello.txt"
cp -- "$repo/extension/manifest.json" "$repo/extension/content.js" "$repo/extension/popup.html" "$repo/extension/popup.css" "$repo/extension/popup.js" "$repo/extension/guide.html" "$app/extension/"
cp -- "$repo/extension/icons/icon16.png" "$repo/extension/icons/icon48.png" "$repo/extension/icons/icon128.png" "$app/extension/icons/"
cp -- "$repo/LICENSE" "$repo/NOTICE" "$app/extension/"
cp -- "$repo/plugin/plugin.json" "$repo/plugin/README.md" "$plugin/"
cp -- "$repo/plugin/skills/gemini/SKILL.md" "$plugin/skills/gemini/"
cp -- "$repo/plugin/skills/gemini/SKILL.md" "$skill/"

"$node_bin" - "$repo" "${destinations[0]}" "$app" "$plugin" "$node_bin" "$docker_bin" "$image_id" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const [repo, installed, app, plugin, nodeBin, dockerBin, image] = process.argv.slice(2);
const hex = /^[0-9a-f]{64}$/;
let secret;
if (fs.existsSync(installed)) {
    const parent = path.join(installed, "pairing");
    const file = path.join(parent, "secret");
    const folder = fs.lstatSync(parent, { throwIfNoEntry: false });
    if (!folder?.isDirectory() || folder.isSymbolicLink() || folder.uid !== process.getuid() || (folder.mode & 0o022) !== 0) {
        throw new Error("The managed pairing directory is invalid. Uninstall and reinstall to generate a new pair.");
    }
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    let fd;
    try { fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); }
    catch { throw new Error("Could not open the managed pairing file. Uninstall and reinstall to generate a new pair."); }
    try {
        const state = fs.fstatSync(fd);
        if (!state.isFile() || state.uid !== process.getuid() || state.nlink !== 1 ||
            (state.mode & 0o777) !== 0o600 || state.size > 65) {
            throw new Error("The managed pairing file is invalid. Uninstall and reinstall to generate a new pair.");
        }
        secret = fs.readFileSync(fd, { encoding: "utf8" }).trim();
    } finally {
        fs.closeSync(fd);
    }
} else {
    secret = randomBytes(32).toString("hex");
}
if (!hex.test(secret)) throw new Error("Invalid local pairing configuration.");
const secretOptions = { mode: 0o600, flag: "wx" };
fs.writeFileSync(path.join(app, "pairing/secret"), secret + "\n", secretOptions);
fs.writeFileSync(path.join(app, "extension/pairing.js"), "const AGY_BRIDGE_PAIRING = " + JSON.stringify(secret) + ";\n", secretOptions);

const configuration = JSON.parse(fs.readFileSync(path.join(repo, "plugin/mcp_config.template.json"), "utf8"));
const server = configuration.mcpServers.bridge;
server.command = nodeBin;
server.args[0] = path.join(installed, "host-bridge.cjs");
server.args[2] = image;
server.env.DOCKER_BIN = dockerBin;
fs.writeFileSync(path.join(plugin, "mcp_config.json"), JSON.stringify(configuration, null, 2) + "\n", secretOptions);
NODE

launcher="$app/Open Gemini Web Bridge.command"
{
    printf '#!/bin/bash\nset -euo pipefail\n'
    printf 'node_bin=%q\n' "$node_bin"
    printf 'export DOCKER_BIN=%q\n' "$docker_bin"
    cat <<'LAUNCHER'
app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
browser_data="${app_dir%/*}/AntigravityGeminiBridgeBrowser"
choice="${1:-auto}"
case "$choice" in
    auto|--app|--prism) ;;
    *) printf '%s\n' 'Usage: Open Gemini Web Bridge.command [--app|--prism]' >&2; exit 2 ;;
esac
prism=
for candidate in "$HOME/Applications/Antigravity Prism.app" "/Applications/Antigravity Prism.app"; do
    if [[ -d "$candidate" ]]; then prism="$candidate"; break; fi
done
if [[ "$choice" == --prism && -z "$prism" ]]; then
    printf '%s\n' 'Antigravity Prism was not found in Applications.' >&2
    exit 1
fi
docker_bin="$("$node_bin" "$app_dir/host-bridge.cjs" --docker-path)"
if ! "$docker_bin" --context desktop-linux info >/dev/null 2>&1; then
    /usr/bin/open -g -a Docker
    for attempt in {1..25}; do
        "$docker_bin" --context desktop-linux info >/dev/null 2>&1 && break
        /bin/sleep 2
    done
    "$docker_bin" --context desktop-linux info >/dev/null 2>&1 ||
        { printf '%s\n' 'Docker Desktop is unavailable.' >&2; exit 1; }
fi
if [[ "$choice" != --app && -n "$prism" ]]; then
    /usr/bin/open "$prism"
else
    /usr/bin/open -b com.google.antigravity
fi
/usr/bin/open -n -a 'Google Chrome' --args "--user-data-dir=$browser_data" \
    --no-first-run --no-default-browser-check --disable-sync \
    --disable-background-timer-throttling --disable-backgrounding-occluded-windows \
    --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling \
    --new-window 'https://gemini.google.com/app'
LAUNCHER
} > "$launcher"
chmod 700 "$launcher"

check_parents
check_destinations
committing=1
for i in 0 1 2; do
    dir="${destinations[$i]}"
    if [[ -e "$dir" || -L "$dir" ]]; then mv -- "$dir" "${stages[$i]}/old"; fi
    [[ ! -e "$dir" && ! -L "$dir" ]] || die "Destination reappeared before swap: ${dir##*/}"
    mv -- "${stages[$i]}/new" "$dir"
done
committed=1
printf '%s\n' 'Installed Gemini Web Bridge. Open the launcher and load the installed extension in Chrome.'
