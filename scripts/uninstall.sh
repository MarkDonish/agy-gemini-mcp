#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }

dry_run=0
case "${1:-}" in
    "") ;;
    --dry-run) dry_run=1 ;;
    -h|--help) printf '%s\n' 'Usage: scripts/uninstall.sh [--dry-run]'; exit 0 ;;
    *) die 'Usage: scripts/uninstall.sh [--dry-run]' ;;
esac
[[ $# -le 1 ]] || die 'Usage: scripts/uninstall.sh [--dry-run]'
[[ "$(uname -s)" == Darwin && "$EUID" != 0 ]] || die 'Run the uninstaller as a regular macOS user.'
install_home="${GEMINI_BRIDGE_INSTALL_HOME:-$HOME}"
[[ "$install_home" = /* && -d "$install_home" && -O "$install_home" ]] || die 'The install home must be an absolute user-owned directory.'
install_home="$(cd -- "$install_home" && pwd -P)"
support="$install_home/Library/Application Support"
config="$install_home/.gemini/config"
marker='.gemini-web-bridge-install'

for dir in "$install_home" "$install_home/Library" "$support" "$install_home/.gemini" "$config" "$config/plugins" "$config/skills"; do
    [[ ! -L "$dir" ]] || die 'An install parent is a symbolic link.'
    if [[ -e "$dir" ]]; then
        [[ -d "$dir" && -O "$dir" ]] || die 'An install parent is unavailable or belongs to another user.'
        mode="$(/usr/bin/stat -f '%Lp' "$dir")"
        (( (8#$mode & 8#022) == 0 )) || die 'An install parent is writable by group or others.'
    fi
done
if (( ! dry_run )) && [[ -d "$config" ]]; then
    lock="$config/.gemini-web-bridge.lock"
    mkdir -- "$lock" 2>/dev/null || die 'Another bridge install or uninstall holds the installation lock.'
    trap 'rmdir -- "$lock"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
fi

removed=0
for dir in "$config/skills/gemini" "$config/plugins/gemini-web-bridge" "$support/AntigravityGeminiBridge"; do
    [[ -e "$dir" || -L "$dir" ]] || continue
    if [[ -d "$dir" && -O "$dir" && ! -L "$dir" && -f "$dir/$marker" && -O "$dir/$marker" && ! -L "$dir/$marker" ]] &&
        cmp -s "$dir/$marker" <(printf '%s\n' 'gemini-web-bridge-mcp-v1'); then
        if (( dry_run )); then
            printf 'Would remove managed directory %s.\n' "${dir##*/}"
        else
            rm -rf -- "$dir"
            printf 'Removed managed directory %s.\n' "${dir##*/}"
        fi
        removed=1
    else
        printf 'Preserved unmanaged directory %s.\n' "${dir##*/}"
    fi
done
if (( ! removed )); then printf '%s\n' 'No managed bridge installation found.'; fi
printf '%s\n' 'Chrome browser data and local Docker images are preserved.'
