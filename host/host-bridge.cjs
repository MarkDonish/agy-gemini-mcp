// SPDX-License-Identifier: GPL-3.0-or-later
// Modified 2026-12-08 for portable Docker discovery, fixed container restrictions,
// and multi-client local MCP sharing across concurrent Antigravity / agy sessions.
"use strict";

const { spawn, spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const CONTEXT = "desktop-linux";
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const ID_PREFIX = "__gwb:";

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

function resolveIpcPath(port) {
    const primaryCandidate = path.join(__dirname, "pairing", "s" + port);
    if (Buffer.byteLength(primaryCandidate) <= 96) return primaryCandidate;
    const fallbackDir = path.join("/tmp", "gwb-" + process.getuid());
    fs.mkdirSync(fallbackDir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(fallbackDir);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
        throw new Error("Unsafe local IPC directory.");
    }
    return path.join(fallbackDir, "s" + port);
}

function bindFile(file, destination) {
    // Docker's --mount parser uses CSV fields. Quote the whole source field.
    return `type=bind,"source=${file.replaceAll('"', '""')}",target=${destination},readonly`;
}

function attachLineReader(stream, onLine, onTooLong) {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", chunk => {
        buffer += chunk;
        if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) {
            buffer = "";
            onTooLong?.();
            return;
        }
        let idx;
        while ((idx = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, idx).replace(/\r$/, "");
            buffer = buffer.slice(idx + 1);
            if (line.trim()) onLine(line);
        }
    });
}

function wrapId(clientId, origId) {
    return ID_PREFIX + clientId + ":" + JSON.stringify(origId);
}

function unwrapId(wrapped) {
    if (typeof wrapped !== "string" || !wrapped.startsWith(ID_PREFIX)) return null;
    const rest = wrapped.slice(ID_PREFIX.length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return null;
    const clientId = Number(rest.slice(0, sep));
    if (!Number.isInteger(clientId)) return null;
    try {
        return { clientId, origId: JSON.parse(rest.slice(sep + 1)) };
    } catch {
        return null;
    }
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
    process.umask(0o077);
    const pairingFile = installedFile("pairing", "secret", true);
    const sampleFile = installedFile("sample", "hello.txt");
    const ipcPath = resolveIpcPath(port);
    const pairing = bindFile(pairingFile, "/run/bridge-pairing/secret");
    const sample = bindFile(sampleFile, "/share/hello.txt");

    let stopping = false;
    let localStdinClosed = false;
    let mode = "starting"; // "starting" | "primary" | "secondary"
    let savedInitRequest = null;
    let savedInitializedNotification = false;

    // Primary state
    let main = null;
    let tcpServer = null;
    let ipcServer = null;
    const wsSockets = new Set();
    const secondaries = new Map(); // clientId -> socket
    let nextClientId = 1;
    let backendInitSent = false;
    let backendInitializedSent = false;
    let cachedInitResult = null;
    let pendingInitReplies = []; // { clientId, origId }
    let primaryInboxQueue = []; // { clientId, line } before main is ready

    // Secondary state
    let ipcClient = null;
    let secondaryOutQueue = [];
    let secondaryTimer = null;

    function sendToClient(clientId, obj) {
        const line = JSON.stringify(obj) + "\n";
        if (clientId === 0) {
            if (!process.stdout.destroyed && process.stdout.writable) process.stdout.write(line);
            return;
        }
        const sock = secondaries.get(clientId);
        if (sock && !sock.destroyed && sock.writable) sock.write(line);
    }

    function forwardToBackend(clientId, line) {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (!msg || typeof msg !== "object") return;

        if (clientId === 0 && msg.method === "initialize") savedInitRequest = msg;
        if (clientId === 0 && msg.method === "notifications/initialized") savedInitializedNotification = true;

        if (!main || !main.stdin.writable) {
            primaryInboxQueue.push({ clientId, line });
            return;
        }

        if (msg.method === "initialize" && msg.id !== undefined) {
            if (cachedInitResult !== null) {
                sendToClient(clientId, { jsonrpc: "2.0", id: msg.id, result: cachedInitResult });
                return;
            }
            if (backendInitSent) {
                pendingInitReplies.push({ clientId, origId: msg.id });
                return;
            }
            backendInitSent = true;
            pendingInitReplies.push({ clientId, origId: msg.id });
            const initOut = { ...msg, id: "__gwb_init__" };
            main.stdin.write(JSON.stringify(initOut) + "\n");
            return;
        }

        if (msg.method === "notifications/initialized") {
            if (!backendInitializedSent) {
                backendInitializedSent = true;
                main.stdin.write(JSON.stringify(msg) + "\n");
            }
            return;
        }

        if (msg.method === "notifications/cancelled" && msg.params && msg.params.requestId !== undefined) {
            const rewritten = {
                ...msg,
                params: { ...msg.params, requestId: wrapId(clientId, msg.params.requestId) }
            };
            main.stdin.write(JSON.stringify(rewritten) + "\n");
            return;
        }

        if (msg.id !== undefined) {
            const rewritten = { ...msg, id: wrapId(clientId, msg.id) };
            main.stdin.write(JSON.stringify(rewritten) + "\n");
            return;
        }

        main.stdin.write(JSON.stringify(msg) + "\n");
    }

    function handleBackendLine(line) {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (!msg || typeof msg !== "object") return;

        if (msg.id === "__gwb_init__") {
            if (msg.result !== undefined) cachedInitResult = msg.result;
            const waiters = pendingInitReplies;
            pendingInitReplies = [];
            for (const { clientId, origId } of waiters) {
                if (msg.error !== undefined) sendToClient(clientId, { jsonrpc: "2.0", id: origId, error: msg.error });
                else sendToClient(clientId, { jsonrpc: "2.0", id: origId, result: msg.result });
            }
            return;
        }

        if (msg.id !== undefined) {
            const unwrapped = unwrapId(msg.id);
            if (unwrapped) {
                sendToClient(unwrapped.clientId, { ...msg, id: unwrapped.origId });
                return;
            }
        }
        sendToClient(0, msg);
    }

    function maybeShutdownIdlePrimary() {
        if (mode === "primary" && localStdinClosed && secondaries.size === 0) {
            shutdown();
        }
    }

    function shutdown() {
        if (stopping) return;
        stopping = true;
        if (secondaryTimer) clearTimeout(secondaryTimer);
        if (ipcClient) {
            ipcClient.destroy();
            ipcClient = null;
        }
        if (ipcServer) {
            ipcServer.close();
            ipcServer = null;
            try { fs.rmSync(ipcPath, { force: true }); } catch {}
        }
        for (const sock of secondaries.values()) sock.destroy();
        secondaries.clear();
        if (tcpServer) {
            tcpServer.close();
            tcpServer = null;
        }
        for (const socket of wsSockets) socket.destroy();
        wsSockets.clear();
        if (main) {
            main.stdin.end();
            const mainKillTimer = setTimeout(() => {
                if (main && main.exitCode === null) main.kill("SIGTERM");
            }, 2000);
            mainKillTimer.unref();
        }
        process.stdin.destroy();
    }

    function becomePrimary() {
        if (stopping) return;
        const name = "gemini-web-bridge-" + port + "-" + randomUUID();
        const dockerArgs = ["--context", CONTEXT, "run", "--rm", "-i", "--init", "--pull=never",
            "--name", name, "--network", "none", "--read-only", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "256m",
            "--cpus", "1", "--log-driver", "none", "--user", process.getuid() + ":" + process.getgid(),
            "--mount", pairing, "--mount", sample, image];

        const server = net.createServer(socket => {
            socket.on("error", () => socket.destroy());
            if (stopping || !main || wsSockets.size >= 8) {
                socket.destroy();
                return;
            }
            wsSockets.add(socket);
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
                wsSockets.delete(socket);
                relay.stdin.end();
                relayKillTimer = setTimeout(() => {
                    if (relay.exitCode === null) relay.kill("SIGTERM");
                }, 1000);
                relayKillTimer.unref();
            });
            socket.pipe(relay.stdin);
            relay.stdout.pipe(socket);
        });

        server.once("error", error => {
            if (error?.code === "EADDRINUSE") {
                connectSecondary(0);
                return;
            }
            console.error("Could not listen on the configured loopback port.");
            process.exitCode = 1;
            shutdown();
        });

        server.listen(Number(port), "127.0.0.1", () => {
            if (stopping) {
                server.close();
                return;
            }
            tcpServer = server;
            mode = "primary";

            // Exclusive loopback port acquired; safe to recreate local user-only MCP IPC socket.
            try { fs.rmSync(ipcPath, { force: true }); } catch {}
            ipcServer = net.createServer(sock => {
                if (stopping || secondaries.size >= 16) {
                    sock.destroy();
                    return;
                }
                const cid = nextClientId++;
                secondaries.set(cid, sock);
                sock.on("error", () => sock.destroy());
                sock.once("close", () => {
                    secondaries.delete(cid);
                    maybeShutdownIdlePrimary();
                });
                attachLineReader(sock, line => forwardToBackend(cid, line), () => sock.destroy());
            });
            ipcServer.on("error", () => {});
            ipcServer.listen(ipcPath, () => {
                try { fs.chmodSync(ipcPath, 0o600); } catch {}
            });

            main = spawn(docker, dockerArgs, { stdio: ["pipe", "pipe", "inherit"] });
            main.once("error", () => { process.exitCode = 1; shutdown(); });
            main.once("close", code => { process.exitCode ||= code ?? 1; shutdown(); });
            main.stdin.on("error", shutdown);
            main.stdout.on("error", shutdown);
            attachLineReader(main.stdout, handleBackendLine, shutdown);

            // If we promoted from secondary after an earlier Primary exited, replay initialize silently.
            if (savedInitRequest && !backendInitSent) {
                backendInitSent = true;
                main.stdin.write(JSON.stringify({ ...savedInitRequest, id: "__gwb_init__" }) + "\n");
                if (savedInitializedNotification && !backendInitializedSent) {
                    backendInitializedSent = true;
                    main.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
                }
            }

            const queued = primaryInboxQueue;
            primaryInboxQueue = [];
            for (const item of queued) forwardToBackend(item.clientId, item.line);
            const secQueued = secondaryOutQueue;
            secondaryOutQueue = [];
            for (const line of secQueued) forwardToBackend(0, line);
            maybeShutdownIdlePrimary();
        });
    }

    function connectSecondary(attempt) {
        if (stopping) return;
        const stat = fs.lstatSync(ipcPath, { throwIfNoEntry: false });
        if (!stat?.isSocket() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
            if (attempt < 15) {
                secondaryTimer = setTimeout(() => {
                    if (attempt % 5 === 4) becomePrimary();
                    else connectSecondary(attempt + 1);
                }, 150);
                return;
            }
            console.error(`Port 127.0.0.1:${port} is already in use by another process that does not expose a compatible bridge IPC socket.`);
            process.exitCode = 1;
            shutdown();
            return;
        }

        const sock = net.createConnection(ipcPath);
        let opened = false;
        sock.once("connect", () => {
            if (stopping) { sock.destroy(); return; }
            opened = true;
            mode = "secondary";
            ipcClient = sock;
            const queued = primaryInboxQueue.map(x => x.line).concat(secondaryOutQueue);
            primaryInboxQueue = [];
            secondaryOutQueue = [];
            for (const line of queued) sock.write(line + "\n");
            if (localStdinClosed) shutdown();
        });
        attachLineReader(sock, line => {
            if (!process.stdout.destroyed && process.stdout.writable) process.stdout.write(line + "\n");
        }, () => sock.destroy());
        sock.once("error", () => {
            sock.destroy();
            if (!opened && !stopping) {
                if (attempt < 15) {
                    secondaryTimer = setTimeout(() => {
                        if (attempt % 4 === 3) becomePrimary();
                        else connectSecondary(attempt + 1);
                    }, 150);
                } else {
                    becomePrimary();
                }
            }
        });
        sock.once("close", () => {
            if (ipcClient === sock) ipcClient = null;
            if (opened && !stopping && !localStdinClosed) {
                // Previous Primary exited; promote self or attach to replacement Primary.
                mode = "starting";
                secondaryTimer = setTimeout(() => becomePrimary(), 200);
            }
        });
    }

    attachLineReader(process.stdin, line => {
        if (stopping) return;
        try {
            const parsed = JSON.parse(line);
            if (parsed?.method === "initialize") savedInitRequest = parsed;
            if (parsed?.method === "notifications/initialized") savedInitializedNotification = true;
        } catch {}
        if (mode === "primary") {
            forwardToBackend(0, line);
        } else if (mode === "secondary" && ipcClient && ipcClient.writable) {
            ipcClient.write(line + "\n");
        } else {
            secondaryOutQueue.push(line);
        }
    }, shutdown);

    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    process.stdin.once("end", () => {
        localStdinClosed = true;
        if (mode === "primary") maybeShutdownIdlePrimary();
        else shutdown();
    });
    process.stdin.on("error", shutdown);
    process.stdout.on("error", shutdown);

    becomePrimary();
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
