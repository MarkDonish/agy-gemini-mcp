// SPDX-License-Identifier: GPL-3.0-or-later
// Modified 2026-12-08 for portable Docker discovery and fixed container restrictions.
"use strict";

const { spawn, spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const CONTEXT = "desktop-linux";

function dockerBinary() {
    const candidates = process.env.DOCKER_BIN !== undefined ? [process.env.DOCKER_BIN] : [
        "/usr/local/bin/docker",
        "/opt/homebrew/bin/docker",
        path.join(os.homedir(), ".docker/bin/docker"),
        path.join(os.homedir(), "Applications/Docker.app/Contents/Resources/bin/docker"),
        "/Applications/Docker.app/Contents/Resources/bin/docker",
        ...(process.env.PATH ?? "").split(path.delimiter).map(directory => path.join(directory, "docker"))
    ];
    for (const file of candidates) {
        if (!path.isAbsolute(file)) continue;
        try {
            fs.accessSync(file, fs.constants.X_OK);
            if (fs.statSync(file).isFile()) return file;
        } catch {
            // Try the next standard location.
        }
    }
    throw new Error("Docker CLI unavailable. Install Docker Desktop or set DOCKER_BIN to an absolute executable path.");
}

function localDocker() {
    const binary = dockerBinary();
    const result = spawnSync(binary, ["--context", CONTEXT, "context", "inspect", CONTEXT,
        "--format", "{{.Endpoints.docker.Host}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (result.status !== 0 || !result.stdout.trim().startsWith("unix:///")) {
        throw new Error("A local Docker Desktop context (desktop-linux) is required.");
    }
    return binary;
}

function installedFile(directory, name, isSecret = false) {
    const parent = path.join(__dirname, directory);
    const file = path.join(parent, name);
    if (![__dirname, parent].every(folder => {
        const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
        return stat?.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o022) === 0;
    })) throw new Error("Use the bridge installed in a private, user-owned directory.");
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
        (stat.mode & 0o022) !== 0 || (isSecret && (stat.mode & 0o777) !== 0o600)) {
        throw new Error("Invalid local bridge files or permissions. Run the installer again.");
    }
    return file;
}

function bindFile(file, destination) {
    // Docker's --mount parser uses CSV fields. Quote the whole source field.
    return `type=bind,"source=${file.replaceAll('"', '""')}",target=${destination},readonly`;
}

const relayCode = `
    const net = require("node:net");
    const peer = net.connect(4545, "127.0.0.1");
    const close = () => { peer.destroy(); process.stdin.destroy(); };
    peer.once("close", close);
    peer.once("error", close);
    process.stdin.once("end", close);
    process.stdin.once("error", close);
    process.stdout.once("error", close);
    process.stdin.pipe(peer);
    peer.pipe(process.stdout);
`;

function startBridge(docker, port, image) {
    const name = "gemini-web-bridge-" + port + "-" + randomUUID();
    const pairing = bindFile(installedFile("pairing", "secret", true), "/run/bridge-pairing/secret");
    const sample = bindFile(installedFile("sample", "hello.txt"), "/share/hello.txt");
    const dockerArgs = ["--context", CONTEXT, "run", "--rm", "-i", "--init", "--pull=never",
        "--name", name, "--network", "none", "--read-only", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "256m",
        "--cpus", "1", "--log-driver", "none", "--user", process.getuid() + ":" + process.getgid(),
        "--mount", pairing, "--mount", sample, image];

    let stopping = false;
    let main;
    const sockets = new Set();
    const server = net.createServer(socket => {
        socket.on("error", () => socket.destroy());
        if (stopping || !main || sockets.size >= 8) {
            socket.destroy();
            return;
        }
        sockets.add(socket);
        socket.setTimeout(10_000, () => socket.destroy());
        socket.once("data", () => socket.setTimeout(15 * 60_000));
        const relay = spawn(docker, ["--context", CONTEXT, "exec", "-i", name, "node", "-e", relayCode],
            { stdio: ["pipe", "pipe", "ignore"] });
        let relayKillTimer = null;
        relay.once("error", () => socket.destroy());
        relay.once("close", () => {
            if (relayKillTimer) clearTimeout(relayKillTimer);
            socket.destroy();
        });
        relay.stdin.on("error", () => socket.destroy());
        relay.stdout.on("error", () => socket.destroy());
        socket.once("close", () => {
            sockets.delete(socket);
            relay.stdin.end();
            relayKillTimer = setTimeout(() => {
                if (relay.exitCode === null) relay.kill("SIGTERM");
            }, 1000);
            relayKillTimer.unref();
        });
        socket.pipe(relay.stdin);
        relay.stdout.pipe(socket);
    });

    function shutdown() {
        if (stopping) return;
        stopping = true;
        server.close();
        for (const socket of sockets) socket.destroy();
        if (main) {
            process.stdin.unpipe(main.stdin);
            main.stdin.end();
            const mainKillTimer = setTimeout(() => {
                if (main.exitCode === null) main.kill("SIGTERM");
            }, 2000);
            mainKillTimer.unref();
        }
        process.stdin.destroy();
    }

    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    process.stdin.once("end", shutdown);
    process.stdin.on("error", shutdown);
    process.stdout.on("error", shutdown);
    server.once("error", error => {
        console.error(error?.code === "EADDRINUSE"
            ? `Port 127.0.0.1:${port} is already in use by another Antigravity / agy session. Close the other bridge process or refresh MCP Servers in this window.`
            : "Could not listen on the configured loopback port.");
        process.exitCode = 1;
        shutdown();
    });
    server.listen(Number(port), "127.0.0.1", () => {
        if (stopping) return;
        main = spawn(docker, dockerArgs, { stdio: ["pipe", "pipe", "inherit"] });
        main.once("error", () => { process.exitCode = 1; shutdown(); });
        main.once("close", code => { process.exitCode ||= code ?? 1; shutdown(); });
        main.stdin.on("error", shutdown);
        main.stdout.on("error", shutdown);
        process.stdin.pipe(main.stdin);
        main.stdout.pipe(process.stdout, { end: false });
    });
}

try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === "--docker-path") {
        console.log(localDocker());
    } else if (args.length === 2 && ["24651", "24652"].includes(args[0]) &&
        /^sha256:[0-9a-f]{64}$/.test(args[1]) && process.getuid() !== 0) {
        startBridge(localDocker(), ...args);
    } else {
        throw new Error("Invalid bridge configuration. Use the installer as a regular user.");
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 2;
}
