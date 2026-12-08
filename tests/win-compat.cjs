// SPDX-License-Identifier: GPL-3.0-or-later
"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
    isLocalDockerHost,
    dockerCandidates,
    deriveWindowsPipePath,
    containerUserArg,
    bindFile
} = require("../host/host-bridge.cjs");

const ROOT = path.resolve(__dirname, "..");

test("isLocalDockerHost validates local Docker Desktop endpoints on Windows and macOS", () => {
    assert.equal(isLocalDockerHost("npipe:////./pipe/dockerDesktopLinuxEngine", "win32"), true);
    assert.equal(isLocalDockerHost("npipe:////./pipe/docker_engine\r\n", "win32"), true);
    assert.equal(isLocalDockerHost("NPIPE:////./PIPE/dockerDesktopLinuxEngine", "win32"), true);

    assert.equal(isLocalDockerHost("unix:///var/run/docker.sock", "win32"), false);
    assert.equal(isLocalDockerHost("tcp://127.0.0.1:2375", "win32"), false);
    assert.equal(isLocalDockerHost("ssh://user@example.invalid", "win32"), false);
    assert.equal(isLocalDockerHost("npipe://remotehost/pipe/dockerDesktopLinuxEngine", "win32"), false);
    assert.equal(isLocalDockerHost("npipe:////./pipe/bad path", "win32"), false);
    assert.equal(isLocalDockerHost("", "win32"), false);

    assert.equal(isLocalDockerHost("unix:///var/run/docker.sock", "darwin"), true);
    assert.equal(isLocalDockerHost("npipe:////./pipe/dockerDesktopLinuxEngine", "darwin"), false);
    assert.equal(isLocalDockerHost("tcp://127.0.0.1:2375", "darwin"), false);
});

test("dockerCandidates resolves platform-specific executable candidates and honors DOCKER_BIN", () => {
    const winEnv = {
        ProgramFiles: "C:\\Program Files",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
        PATH: "C:\\Tools\\bin;D:\\Docker"
    };
    const winList = dockerCandidates("win32", winEnv, "C:\\Users\\Alice");
    assert.deepEqual(winList, [
        "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
        "C:\\Program Files (x86)\\Docker\\Docker\\resources\\bin\\docker.exe",
        "C:\\Users\\Alice\\AppData\\Local\\Docker\\Docker\\resources\\bin\\docker.exe",
        "C:\\Users\\Alice\\.docker\\bin\\docker.exe",
        "C:\\Tools\\bin\\docker.exe",
        "D:\\Docker\\docker.exe"
    ]);
    assert.deepEqual(
        dockerCandidates("win32", { ...winEnv, DOCKER_BIN: "D:\\Custom\\docker.exe" }, "C:\\Users\\Alice"),
        ["D:\\Custom\\docker.exe"]
    );

    const macList = dockerCandidates("darwin", { PATH: "/usr/bin:/custom/bin" }, "/Users/alice");
    assert.equal(macList[0], "/usr/local/bin/docker");
    assert.equal(macList[1], "/opt/homebrew/bin/docker");
    assert.ok(macList.includes("/Users/alice/.docker/bin/docker"));
    assert.ok(macList.includes("/custom/bin/docker"));
});

test("deriveWindowsPipePath derives unpredictable per-install Windows named pipes", () => {
    const secretA = randomBytes(32).toString("hex");
    const secretB = randomBytes(32).toString("hex");
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);

    const pipe1 = deriveWindowsPipePath("24651", hashA, secretA);
    const pipe2 = deriveWindowsPipePath("24651", hashA, secretA);
    assert.equal(pipe1, pipe2);
    assert.match(pipe1, /^\\\\\.\\pipe\\agy-gwb-24651-[0-9a-f]{32}$/);
    assert.notEqual(pipe1, deriveWindowsPipePath("24652", hashA, secretA));
    assert.notEqual(pipe1, deriveWindowsPipePath("24651", hashB, secretA));
    assert.notEqual(pipe1, deriveWindowsPipePath("24651", hashA, secretB));
});

test("containerUserArg and bindFile handle Windows container user and path quoting", () => {
    assert.equal(containerUserArg("win32"), "1000:1000");
    assert.equal(containerUserArg("darwin", 501, 20), "501:20");

    assert.equal(
        bindFile('C:\\Users\\Alice, (dev)\\dir "1"\\secret', "/run/bridge-pairing/secret"),
        'type=bind,"source=C:\\Users\\Alice, (dev)\\dir ""1""\\secret",target=/run/bridge-pairing/secret,readonly'
    );
});

test("PowerShell install and uninstall scripts meet Windows 5.1+ encoding and security contracts", () => {
    const hostText = fs.readFileSync(path.join(ROOT, "host/host-bridge.cjs"), "utf8");
    assert.equal(hostText.includes("[Security.AccessControlType]"), false, "host-bridge.cjs must use full System.Security.AccessControl.AccessControlType");
    assert.match(hostText, /\[System\.Security\.AccessControl\.AccessControlType\]::Allow/);
    assert.match(hostText, /SystemRoot \|\| env\.WINDIR/);

    for (const rel of ["scripts/install.ps1", "scripts/uninstall.ps1"]) {
        const raw = fs.readFileSync(path.join(ROOT, rel));
        assert.ok(raw.length > 500, `${rel} unexpectedly short`);
        assert.equal(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, false, `${rel} must not contain a UTF-8 BOM`);
        const text = raw.toString("utf8");
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            assert.ok(code <= 0x7f, `${rel} must remain pure ASCII for PS 5.1 safety (char ${code} at offset ${i})`);
        }
        assert.equal(/\/Users\/|sk-[a-zA-Z0-9]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}/i.test(text), false, `${rel} leaked local data`);
        assert.equal(text.includes("[Security.AccessControlType]"), false, `${rel} must use full System.Security.AccessControl.AccessControlType`);
        assert.match(text, /\[System\.Security\.AccessControl\.AccessControlType\]::Allow/);
        assert.match(text, /\[System\.IO\.File\]::GetAttributes/);
        let parenDepth = 0;
        let braceDepth = 0;
        let inSingle = false;
        let inHereSingle = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inHereSingle) {
                if (text.startsWith("\n'@", i)) { inHereSingle = false; i += 2; }
                continue;
            }
            if (inSingle) {
                if (ch === "'" && text[i + 1] === "'") { i++; continue; }
                if (ch === "'") inSingle = false;
                continue;
            }
            if (text.startsWith("@'\n", i) || text.startsWith("@'\r\n", i)) { inHereSingle = true; continue; }
            if (ch === "#") {
                while (i < text.length && text[i] !== "\n") i++;
                continue;
            }
            if (ch === "'") { inSingle = true; continue; }
            if (ch === "(") parenDepth++;
            else if (ch === ")") parenDepth--;
            else if (ch === "{") braceDepth++;
            else if (ch === "}") braceDepth--;
            assert.ok(parenDepth >= 0, `${rel} negative paren depth at offset ${i}`);
            assert.ok(braceDepth >= 0, `${rel} negative brace depth at offset ${i}`);
        }
        assert.equal(inSingle, false, `${rel} unterminated single quote`);
        assert.equal(inHereSingle, false, `${rel} unterminated here-string`);
        assert.equal(parenDepth, 0, `${rel} unbalanced parens`);
        assert.equal(braceDepth, 0, `${rel} unbalanced braces`);

        assert.match(text, /Set-StrictMode -Version Latest/);
        assert.match(text, /\[switch\]\$DryRun/);
        assert.match(text, /WindowsBuiltInRole\]::Administrator/);
        assert.match(text, /ReparsePoint/);
        assert.match(text, /\.gemini-web-bridge-install/);
        assert.match(text, /gemini-web-bridge-mcp-v1/);
        assert.match(text, /\.gemini-web-bridge\.lock/);
        assert.match(text, /GEMINI_BRIDGE_INSTALL_HOME/);
        assert.equal(text.includes("FileSystemRights]::FullControl"), false, `${rel} parent ACL write mask must not include composite FullControl`);
        assert.equal(text.includes("FileSystemRights]::Modify"), false, `${rel} parent ACL write mask must not include composite Modify`);
        assert.match(text, /0x50000000/);
    }

    const installText = fs.readFileSync(path.join(ROOT, "scripts/install.ps1"), "utf8");
    assert.match(installText, /UTF8Encoding\(\$false\)/);
    assert.match(installText, /System32\\icacls\.exe/);
    assert.match(installText, /\*S-1-5-18:/);
    assert.match(installText, /Get-Command node\.exe -CommandType Application/);
    assert.match(installText, /ErrorActionPreference = 'Continue'/);
    assert.match(installText, /--provenance=false --sbom=false/);
    assert.match(installText, /versions\.node\.split\('\.'\)\[0\]\) < 22/);
    assert.match(installText, /Open Gemini Web Bridge\.cmd/);
    assert.match(installText, /\.Replace\('%', '%%'\)/);
    assert.match(installText, /render\.cjs/);
    assert.match(installText, /'chcp 65001 >nul 2>&1'/);
    assert.match(installText, /':wait_docker'/);
    assert.match(installText, /'ping -n 3 127\.0\.0\.1 >nul'/);
    assert.match(installText, /'if \/I "%CHOICE%"=="--app" \('/);
    assert.equal(installText.includes("  :wait_docker"), false, "batch wait_docker loop must stay outside parenthesized blocks");
    assert.ok(
        installText.indexOf("if (-not $onWindows)") < installText.indexOf("System32\\icacls.exe"),
        "install.ps1 must fail on non-Windows before probing System32\\icacls.exe"
    );
});
