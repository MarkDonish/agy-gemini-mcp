// SPDX-License-Identifier: GPL-3.0-or-later
// Modified 2026-12-08 for portable Docker discovery, fixed container restrictions,
// authenticated multi-client local MCP sharing, and deterministic failover.
"use strict";

const { spawn, spawnSync } = require("node:child_process");
const { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const CONTEXT = "desktop-linux";
const IPC_PROTOCOL = "gwb-ipc-v1";
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const MAX_QUEUE_MESSAGES = 64;
const MAX_QUEUE_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BUFFER_BYTES = 2 * 1024 * 1024;
const STARTUP_DEADLINE_MS = 6_000;
const INIT_TIMEOUT_MS = 8_000;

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

function assertPrivateDir(folder) {
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) {
        throw new Error("Use the bridge installed in a private, user-owned directory.");
    }
}

function installedFile(directory, name, isSecret = false) {
    const parent = path.join(__dirname, directory);
    const file = path.join(parent, name);
    assertPrivateDir(__dirname);
    assertPrivateDir(parent);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
        (stat.mode & 0o022) !== 0 || (isSecret && (stat.mode & 0o777) !== 0o600)) {
        throw new Error("Invalid local bridge files or permissions. Run the installer again.");
    }
    return file;
}

function readPairingSecret(file) {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
            (stat.mode & 0o777) !== 0o600 || stat.size > 128) {
            throw new Error("Invalid local pairing secret permissions.");
        }
        const secret = fs.readFileSync(fd, "utf8").trim();
        if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error("Invalid local pairing secret format.");
        return secret;
    } finally {
        fs.closeSync(fd);
    }
}

function resolveIpcPath(port) {
    const uid = process.getuid();
    const candidates = [
        path.join(path.dirname(__dirname), ".gwb-ipc-" + uid),
        path.join(os.homedir(), ".gemini", ".gwb-ipc-" + uid)
    ];
    for (const dir of candidates) {
        const sockPath = path.join(dir, "s" + port);
        if (Buffer.byteLength(sockPath) > 98) continue;
        const parent = path.dirname(dir);
        const parentStat = fs.lstatSync(parent, { throwIfNoEntry: false });
        if (!parentStat?.isDirectory() || parentStat.isSymbolicLink()) continue;
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
        if (stat?.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid && (stat.mode & 0o077) === 0) {
            return sockPath;
        }
    }
    throw new Error("Could not create a private user-owned IPC directory within macOS socket path limits.");
}

function unlinkVerifiedSocket(sockPath) {
    const stat = fs.lstatSync(sockPath, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isSocket() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
        throw new Error("Refusing to remove non-socket or foreign IPC path.");
    }
    fs.unlinkSync(sockPath);
}

function bindFile(file, destination) {
    return `type=bind,"source=${file.replaceAll('"', '""')}",target=${destination},readonly`;
}

function attachLineReader(stream, onLine, onError) {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", chunk => {
        buffer += chunk;
        if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) {
            buffer = "";
            onError?.();
            return;
        }
        let idx;
        while ((idx = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, idx).replace(/\r$/, "");
            buffer = buffer.slice(idx + 1);
            if (line.trim()) {
                try { onLine(line); } catch { onError?.(); return; }
            }
        }
    });
}

function isValidJsonRpcId(id) {
    return typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

function idKey(id) {
    return (typeof id === "number" ? "n:" : "s:") + String(id);
}

function ipcHmac(secret, text) {
    return createHmac("sha256", secret).update(text).digest("hex");
}

function safeHexEqual(expected, actual) {
    return typeof actual === "string" && /^[0-9a-f]{64}$/.test(actual) &&
        timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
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
    const secret = readPairingSecret(pairingFile);
    const installHash = createHash("sha256").update(fs.realpathSync(__dirname)).digest("hex");
    const ipcPath = resolveIpcPath(port);
    const pairing = bindFile(pairingFile, "/run/bridge-pairing/secret");
    const sample = bindFile(sampleFile, "/share/hello.txt");

    let stopping = false;
    let intentionalShutdown = false;
    let localStdinClosed = false;
    let mode = "starting"; // "starting" | "primary" | "secondary"
    const startupDeadline = Date.now() + STARTUP_DEADLINE_MS;

    // Local client lifecycle state (for failover & replay)
    let savedInitRequest = null;
    let savedInitializedNotification = false;
    let localInitAnswered = false;
    let pendingLocalInitId = null;
    let secondaryReadyForRpc = false;
    const secondaryInFlight = new Map(); // idKey(origId) -> { origId, method }
    const localQueue = []; // { line, bytes }
    let localQueueBytes = 0;

    // Primary state
    let containerName = null;
    let main = null;
    let tcpServer = null;
    let ipcServer = null;
    const wsSockets = new Set();
    let unauthWsCount = 0;
    const secondaries = new Map(); // clientId -> { sock, authed, initComplete, hostIds: Map<idKey, hostId> }
    const localClientState = { initComplete: false, hostIds: new Map() };
    let nextClientId = 1;
    let nextHostId = 1;
    const outstanding = new Map(); // hostId -> { clientId, origId, origKey }

    let backendInitInFlight = false;
    let backendInitTimer = null;
    let backendInitializedSent = false;
    let cachedInitResult = null;
    let pendingInitReplies = []; // { clientId, origId, protocolVersion }
    let primaryInboxQueue = [];
    let primaryInboxBytes = 0;

    // Secondary IPC socket state
    let ipcClient = null;
    let retryTimer = null;

    function clientRecord(clientId) {
        return clientId === 0 ? localClientState : secondaries.get(clientId);
    }

    function safeWriteLine(stream, obj, onOverflow) {
        if (!stream || stream.destroyed || !stream.writable) return false;
        if (stream.writableLength > MAX_WRITE_BUFFER_BYTES) {
            onOverflow?.();
            return false;
        }
        try {
            stream.write(JSON.stringify(obj) + "\n");
            return true;
        } catch {
            onOverflow?.();
            return false;
        }
    }

    function sendToClient(clientId, obj) {
        if (clientId === 0) {
            safeWriteLine(process.stdout, obj, () => shutdown(false));
            return;
        }
        const rec = secondaries.get(clientId);
        if (rec) safeWriteLine(rec.sock, obj, () => rec.sock.destroy());
    }

    function enqueueLocal(line) {
        const bytes = Buffer.byteLength(line);
        if (localQueue.length >= MAX_QUEUE_MESSAGES || localQueueBytes + bytes > MAX_QUEUE_BYTES) {
            console.error("Local MCP queue limit exceeded.");
            process.exitCode = 1;
            shutdown(false);
            return false;
        }
        localQueue.push({ line, bytes });
        localQueueBytes += bytes;
        return true;
    }

    function failInFlightOnDisconnect() {
        for (const { origId, method } of secondaryInFlight.values()) {
            if (method === "initialize") {
                pendingLocalInitId = origId;
                continue;
            }
            if (method === "__recover_init__") continue;
            sendToClient(0, {
                jsonrpc: "2.0",
                id: origId,
                error: {
                    code: -32000,
                    message: "Bridge primary disconnected during in-flight request. Check Gemini chat for any message already submitted before retrying."
                }
            });
        }
        secondaryInFlight.clear();
    }

    function cancelClientRequests(clientId) {
        pendingInitReplies = pendingInitReplies.filter(w => w.clientId !== clientId);
        const rec = clientRecord(clientId);
        if (!rec) return;
        for (const [key, hostId] of rec.hostIds.entries()) {
            outstanding.delete(hostId);
            rec.hostIds.delete(key);
            if (main && main.stdin.writable) {
                safeWriteLine(main.stdin, {
                    jsonrpc: "2.0",
                    method: "notifications/cancelled",
                    params: { requestId: hostId, reason: "MCP client disconnected" }
                });
            }
        }
    }

    function validateAndDispatch(clientId, line) {
        let msg;
        try { msg = JSON.parse(line); } catch {
            sendToClient(clientId, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
            return;
        }
        if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
            if (isValidJsonRpcId(msg?.id)) {
                sendToClient(clientId, { jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "Invalid Request" } });
            }
            return;
        }

        const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
        if (hasId && !isValidJsonRpcId(msg.id)) {
            sendToClient(clientId, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request ID" } });
            return;
        }

        // Strict JSON-RPC: notification methods MUST NOT carry a request id (prevents forged SDK error echoes).
        if (msg.method.startsWith("notifications/")) {
            if (hasId) {
                sendToClient(clientId, { jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "Notifications must not include an id." } });
                return;
            }
            if (!main || !main.stdin.writable) {
                if (primaryInboxQueue.length < MAX_QUEUE_MESSAGES && primaryInboxBytes + Buffer.byteLength(line) <= MAX_QUEUE_BYTES) {
                    primaryInboxQueue.push({ clientId, line });
                    primaryInboxBytes += Buffer.byteLength(line);
                }
                return;
            }
            if (msg.method === "notifications/initialized") {
                const rec = clientRecord(clientId);
                if (rec && cachedInitResult !== null && !backendInitializedSent) {
                    backendInitializedSent = true;
                    safeWriteLine(main.stdin, { jsonrpc: "2.0", method: "notifications/initialized" });
                }
                return;
            }
            if (msg.method === "notifications/cancelled") {
                const reqId = msg.params?.requestId;
                const rec = clientRecord(clientId);
                if (rec && isValidJsonRpcId(reqId)) {
                    const key = idKey(reqId);
                    const hostId = rec.hostIds.get(key);
                    if (hostId !== undefined) {
                        rec.hostIds.delete(key);
                        outstanding.delete(hostId);
                        safeWriteLine(main.stdin, {
                            jsonrpc: "2.0",
                            method: "notifications/cancelled",
                            params: { ...msg.params, requestId: hostId }
                        });
                    }
                }
                return;
            }
            return;
        }

        if (!hasId) return;

        if (!main || !main.stdin.writable) {
            const bytes = Buffer.byteLength(line);
            if (primaryInboxQueue.length >= MAX_QUEUE_MESSAGES || primaryInboxBytes + bytes > MAX_QUEUE_BYTES) {
                sendToClient(clientId, { jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "Bridge queue full." } });
                return;
            }
            primaryInboxQueue.push({ clientId, line });
            primaryInboxBytes += bytes;
            return;
        }

        if (msg.method === "initialize") {
            const reqProto = msg.params?.protocolVersion;
            if (typeof reqProto !== "string" || !reqProto.trim()) {
                sendToClient(clientId, { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "initialize requires protocolVersion." } });
                return;
            }
            if (cachedInitResult !== null) {
                const rec = clientRecord(clientId);
                if (rec) rec.initComplete = true;
                sendToClient(clientId, { jsonrpc: "2.0", id: msg.id, result: cachedInitResult });
                return;
            }
            pendingInitReplies.push({ clientId, origId: msg.id, protocolVersion: reqProto });
            if (backendInitInFlight) return;
            backendInitInFlight = true;
            backendInitTimer = setTimeout(() => {
                backendInitInFlight = false;
                backendInitTimer = null;
                const waiters = pendingInitReplies;
                pendingInitReplies = [];
                for (const w of waiters) {
                    sendToClient(w.clientId, { jsonrpc: "2.0", id: w.origId, error: { code: -32000, message: "MCP backend initialize timed out." } });
                }
            }, INIT_TIMEOUT_MS);
            backendInitTimer.unref();
            safeWriteLine(main.stdin, { ...msg, id: "__gwb_init__" });
            return;
        }

        const rec = clientRecord(clientId);
        if (!rec || !rec.initComplete) {
            sendToClient(clientId, { jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "Client must complete initialize first." } });
            return;
        }

        const hostId = "h" + (nextHostId++);
        const key = idKey(msg.id);
        outstanding.set(hostId, { clientId, origId: msg.id, origKey: key });
        rec.hostIds.set(key, hostId);
        safeWriteLine(main.stdin, { ...msg, id: hostId });
    }

    function handleBackendLine(line) {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (!msg || typeof msg !== "object") return;

        if (msg.id === "__gwb_init__") {
            backendInitInFlight = false;
            if (backendInitTimer) {
                clearTimeout(backendInitTimer);
                backendInitTimer = null;
            }
            const waiters = pendingInitReplies;
            pendingInitReplies = [];
            if (msg.error !== undefined || msg.result === undefined) {
                for (const w of waiters) {
                    sendToClient(w.clientId, {
                        jsonrpc: "2.0",
                        id: w.origId,
                        error: msg.error ?? { code: -32603, message: "Backend initialize failed." }
                    });
                }
                return;
            }
            cachedInitResult = msg.result;
            if (localInitAnswered) localClientState.initComplete = true;
            for (const w of waiters) {
                const rec = clientRecord(w.clientId);
                if (rec) rec.initComplete = true;
                if (w.clientId === 0) localInitAnswered = true;
                sendToClient(w.clientId, { jsonrpc: "2.0", id: w.origId, result: cachedInitResult });
            }
            if (savedInitializedNotification && !backendInitializedSent && main?.stdin.writable) {
                backendInitializedSent = true;
                safeWriteLine(main.stdin, { jsonrpc: "2.0", method: "notifications/initialized" });
            }
            const queued = primaryInboxQueue.splice(0);
            primaryInboxBytes = 0;
            for (const item of queued) validateAndDispatch(item.clientId, item.line);
            drainLocalQueue();
            return;
        }

        if (msg.id !== undefined) {
            const entry = outstanding.get(msg.id);
            if (!entry) return; // Never route unknown or spoofed IDs.
            outstanding.delete(msg.id);
            const rec = clientRecord(entry.clientId);
            if (rec && rec.hostIds.get(entry.origKey) === msg.id) {
                rec.hostIds.delete(entry.origKey);
            }
            sendToClient(entry.clientId, { ...msg, id: entry.origId });
        }
    }

    function drainLocalQueue() {
        if (stopping) return;
        if (mode === "primary") {
            if (!localClientState.initComplete && cachedInitResult === null) return;
            const queued = localQueue.splice(0);
            localQueueBytes = 0;
            for (const item of queued) validateAndDispatch(0, item.line);
            return;
        }
        if (mode === "secondary" && secondaryReadyForRpc && ipcClient?.writable) {
            const queued = localQueue.splice(0);
            localQueueBytes = 0;
            for (const item of queued) forwardLocalToSecondary(item.line);
        }
    }

    function forwardLocalToSecondary(line) {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (!msg || typeof msg !== "object") return;
        const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && isValidJsonRpcId(msg.id);
        if (hasId && !String(msg.method || "").startsWith("notifications/")) {
            secondaryInFlight.set(idKey(msg.id), { origId: msg.id, method: msg.method });
        }
        safeWriteLine(ipcClient, msg, () => ipcClient?.destroy());
    }

    function maybeShutdownIdlePrimary() {
        if (mode === "primary" && localStdinClosed && secondaries.size === 0) {
            shutdown(true);
        }
    }

    function cleanupDockerContainer() {
        if (!containerName) return;
        const target = containerName;
        containerName = null;
        try {
            spawnSync(docker, ["--context", CONTEXT, "rm", "-f", target], {
                stdio: "ignore",
                timeout: 4000
            });
        } catch {}
    }

    function shutdown(intentional = true) {
        if (stopping) return;
        stopping = true;
        intentionalShutdown = intentional;
        if (retryTimer) clearTimeout(retryTimer);
        if (backendInitTimer) clearTimeout(backendInitTimer);
        if (ipcClient) {
            ipcClient.destroy();
            ipcClient = null;
        }
        if (ipcServer) {
            ipcServer.close();
            ipcServer = null;
            try { unlinkVerifiedSocket(ipcPath); } catch {}
        }
        for (const { sock } of secondaries.values()) sock.destroy();
        secondaries.clear();
        if (tcpServer) {
            tcpServer.close();
            tcpServer = null;
        }
        for (const socket of wsSockets) socket.destroy();
        wsSockets.clear();
        if (main) {
            try { main.stdin.end(); } catch {}
            const killTimer = setTimeout(() => {
                if (main && main.exitCode === null) {
                    try { main.kill("SIGTERM"); } catch {}
                    cleanupDockerContainer();
                }
            }, 2500);
            killTimer.unref();
        }
        process.stdin.destroy();
    }

    function becomePrimary(isRecovery = false) {
        if (stopping) return;
        const name = "gemini-web-bridge-" + port + "-" + randomUUID();
        const dockerArgs = ["--context", CONTEXT, "run", "--rm", "-i", "--init", "--pull=never",
            "--name", name, "--network", "none", "--read-only", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "256m",
            "--cpus", "1", "--log-driver", "none", "--user", process.getuid() + ":" + process.getgid(),
            "--mount", pairing, "--mount", sample, image];

        const server = net.createServer(socket => {
            socket.on("error", () => socket.destroy());
            if (stopping || !main || wsSockets.size >= 8 || unauthWsCount >= 4) {
                socket.destroy();
                return;
            }
            wsSockets.add(socket);
            unauthWsCount++;
            let countedUnauth = true;
            const releaseUnauth = () => {
                if (countedUnauth) {
                    countedUnauth = false;
                    unauthWsCount = Math.max(0, unauthWsCount - 1);
                }
            };
            socket.setTimeout(15 * 60_000, () => socket.destroy());
            const preUpgradeTimer = setTimeout(() => {
                if (countedUnauth) socket.destroy();
            }, 20_000);
            preUpgradeTimer.unref();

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
            relay.stdout.once("data", chunk => {
                if (chunk.toString("latin1").startsWith("HTTP/1.1 101")) {
                    clearTimeout(preUpgradeTimer);
                    releaseUnauth();
                }
            });
            socket.once("close", () => {
                clearTimeout(preUpgradeTimer);
                releaseUnauth();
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
                connectSecondary(isRecovery);
                return;
            }
            console.error("Could not listen on the configured loopback port.");
            process.exitCode = 1;
            shutdown(false);
        });

        server.listen(Number(port), "127.0.0.1", () => {
            if (stopping) {
                server.close();
                return;
            }
            tcpServer = server;
            containerName = name;
            mode = "primary";

            try {
                unlinkVerifiedSocket(ipcPath);
            } catch (err) {
                console.error(err.message);
                process.exitCode = 1;
                shutdown(false);
                return;
            }

            ipcServer = net.createServer(sock => {
                if (stopping || secondaries.size >= 16) {
                    sock.destroy();
                    return;
                }
                const cid = nextClientId++;
                const rec = { sock, authed: false, initComplete: false, hostIds: new Map() };
                secondaries.set(cid, rec);
                const authTimer = setTimeout(() => {
                    if (!rec.authed) sock.destroy();
                }, 3000);
                authTimer.unref();

                sock.on("error", () => sock.destroy());
                sock.once("close", () => {
                    clearTimeout(authTimer);
                    secondaries.delete(cid);
                    cancelClientRequests(cid);
                    maybeShutdownIdlePrimary();
                });

                attachLineReader(sock, line => {
                    if (!rec.authed) {
                        let hello;
                        try { hello = JSON.parse(line); } catch { sock.destroy(); return; }
                        if (!hello || hello.type !== "__gwb_hello__" || hello.protocol !== IPC_PROTOCOL ||
                            typeof hello.nonce !== "string" || !/^[0-9a-f]{64}$/.test(hello.nonce)) {
                            safeWriteLine(sock, { type: "__gwb_reject__", reason: "Invalid bridge IPC handshake." });
                            sock.end();
                            return;
                        }
                        if (hello.image !== image || hello.installHash !== installHash) {
                            safeWriteLine(sock, {
                                type: "__gwb_reject__",
                                reason: "Running bridge uses a different image or installation (" + image.slice(0, 19) + "). Restart the older Antigravity/agy session."
                            });
                            sock.end();
                            return;
                        }
                        const expected = ipcHmac(secret, "ipc-client:" + hello.nonce + ":" + image + ":" + installHash);
                        if (!safeHexEqual(expected, hello.proof)) {
                            safeWriteLine(sock, { type: "__gwb_reject__", reason: "Bridge IPC authentication failed." });
                            sock.end();
                            return;
                        }
                        rec.authed = true;
                        clearTimeout(authTimer);
                        safeWriteLine(sock, {
                            type: "__gwb_welcome__",
                            proof: ipcHmac(secret, "ipc-server:" + hello.nonce + ":" + image + ":" + installHash)
                        });
                        return;
                    }
                    validateAndDispatch(cid, line);
                }, () => sock.destroy());
            });

            ipcServer.once("error", () => {
                console.error("Could not bind local bridge IPC socket.");
                process.exitCode = 1;
                shutdown(false);
            });
            ipcServer.listen(ipcPath, () => {
                try {
                    fs.chmodSync(ipcPath, 0o600);
                } catch {
                    console.error("Could not enforce 0600 permissions on local bridge IPC socket.");
                    process.exitCode = 1;
                    shutdown(false);
                }
            });

            main = spawn(docker, dockerArgs, { stdio: ["pipe", "pipe", "inherit"] });
            main.once("error", () => { process.exitCode = 1; shutdown(false); });
            main.once("close", code => {
                containerName = null;
                if (intentionalShutdown) {
                    process.exitCode = 0;
                } else {
                    process.exitCode = code && code !== 0 ? code : 1;
                }
                shutdown(intentionalShutdown);
            });
            main.stdin.on("error", () => shutdown(false));
            main.stdout.on("error", () => shutdown(false));
            attachLineReader(main.stdout, handleBackendLine, () => shutdown(false));

            if (savedInitRequest) {
                if (pendingLocalInitId !== null) {
                    const idToReply = pendingLocalInitId;
                    pendingLocalInitId = null;
                    validateAndDispatch(0, JSON.stringify({ ...savedInitRequest, id: idToReply }));
                } else if (localInitAnswered && !backendInitInFlight && cachedInitResult === null) {
                    backendInitInFlight = true;
                    backendInitTimer = setTimeout(() => {
                        backendInitInFlight = false;
                        backendInitTimer = null;
                        shutdown(false);
                    }, INIT_TIMEOUT_MS);
                    backendInitTimer.unref();
                    safeWriteLine(main.stdin, { ...savedInitRequest, id: "__gwb_init__" });
                }
            }

            if (localClientState.initComplete || cachedInitResult !== null) {
                const queued = primaryInboxQueue.splice(0);
                primaryInboxBytes = 0;
                for (const item of queued) validateAndDispatch(item.clientId, item.line);
                drainLocalQueue();
            }
            maybeShutdownIdlePrimary();
        });
    }

    function connectSecondary(isRecovery = false) {
        if (stopping) return;
        const deadline = isRecovery ? Date.now() + STARTUP_DEADLINE_MS : startupDeadline;

        function scheduleRetry(tryPrimaryNext, attemptNum) {
            if (stopping) return;
            if (Date.now() >= deadline) {
                console.error(`Timed out connecting to bridge on 127.0.0.1:${port}. Stop any incompatible process holding the port and retry.`);
                process.exitCode = 1;
                shutdown(false);
                return;
            }
            retryTimer = setTimeout(() => {
                if (tryPrimaryNext) becomePrimary(isRecovery);
                else attemptConnect(attemptNum + 1);
            }, 150);
        }

        function attemptConnect(n) {
            if (stopping) return;
            const stat = fs.lstatSync(ipcPath, { throwIfNoEntry: false });
            if (!stat?.isSocket() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
                scheduleRetry(n % 4 === 3, n);
                return;
            }

            const sock = net.createConnection(ipcPath);
            let authed = false;
            let rejected = false;
            const nonce = randomBytes(32).toString("hex");
            const authTimer = setTimeout(() => { if (!authed) sock.destroy(); }, 3000);
            authTimer.unref();

            sock.once("connect", () => {
                if (stopping) { sock.destroy(); return; }
                safeWriteLine(sock, {
                    type: "__gwb_hello__",
                    protocol: IPC_PROTOCOL,
                    image,
                    installHash,
                    nonce,
                    proof: ipcHmac(secret, "ipc-client:" + nonce + ":" + image + ":" + installHash)
                }, () => sock.destroy());
            });

            attachLineReader(sock, line => {
                let msg;
                try { msg = JSON.parse(line); } catch { sock.destroy(); return; }
                if (!authed) {
                    if (msg?.type === "__gwb_reject__") {
                        rejected = true;
                        clearTimeout(authTimer);
                        console.error(msg.reason || "Bridge IPC rejected connection.");
                        process.exitCode = 1;
                        sock.destroy();
                        shutdown(false);
                        return;
                    }
                    const expected = ipcHmac(secret, "ipc-server:" + nonce + ":" + image + ":" + installHash);
                    if (msg?.type !== "__gwb_welcome__" || !safeHexEqual(expected, msg.proof)) {
                        sock.destroy();
                        return;
                    }
                    authed = true;
                    clearTimeout(authTimer);
                    mode = "secondary";
                    ipcClient = sock;
                    if (localStdinClosed) { shutdown(true); return; }

                    if (isRecovery && savedInitRequest) {
                        secondaryReadyForRpc = false;
                        if (pendingLocalInitId !== null) {
                            const origId = pendingLocalInitId;
                            pendingLocalInitId = null;
                            forwardLocalToSecondary(JSON.stringify({ ...savedInitRequest, id: origId }));
                        } else if (localInitAnswered) {
                            secondaryInFlight.set("__gwb_recover_init__", { origId: "__gwb_recover_init__", method: "__recover_init__" });
                            safeWriteLine(sock, { ...savedInitRequest, id: "__gwb_recover_init__" }, () => sock.destroy());
                        }
                    } else {
                        secondaryReadyForRpc = true;
                        drainLocalQueue();
                    }
                    return;
                }

                if (msg?.id === "__gwb_recover_init__") {
                    secondaryInFlight.delete("__gwb_recover_init__");
                    if (msg.error !== undefined) {
                        sock.destroy();
                        return;
                    }
                    if (savedInitializedNotification) {
                        safeWriteLine(sock, { jsonrpc: "2.0", method: "notifications/initialized" }, () => sock.destroy());
                    }
                    secondaryReadyForRpc = true;
                    drainLocalQueue();
                    return;
                }
                if (msg && Object.prototype.hasOwnProperty.call(msg, "id") && isValidJsonRpcId(msg.id)) {
                    const key = idKey(msg.id);
                    const tracked = secondaryInFlight.get(key);
                    secondaryInFlight.delete(key);
                    if (tracked?.method === "initialize" && msg.result !== undefined) {
                        localInitAnswered = true;
                        secondaryReadyForRpc = true;
                    }
                }
                safeWriteLine(process.stdout, msg, () => shutdown(false));
                if (secondaryReadyForRpc) drainLocalQueue();
            }, () => sock.destroy());

            sock.once("error", () => {
                clearTimeout(authTimer);
                sock.destroy();
                if (!authed && !rejected && !stopping) scheduleRetry(n % 4 === 3, n);
            });

            sock.once("close", () => {
                clearTimeout(authTimer);
                if (ipcClient === sock) ipcClient = null;
                if (authed && !stopping && !localStdinClosed) {
                    failInFlightOnDisconnect();
                    mode = "starting";
                    secondaryReadyForRpc = false;
                    retryTimer = setTimeout(() => becomePrimary(true), 200);
                }
            });
        }

        attemptConnect(0);
    }

    attachLineReader(process.stdin, line => {
        if (stopping) return;
        let parsed = null;
        try { parsed = JSON.parse(line); } catch {}
        if (parsed?.method === "initialize") {
            savedInitRequest = parsed;
            if (isValidJsonRpcId(parsed.id)) pendingLocalInitId = parsed.id;
        }
        if (parsed?.method === "notifications/initialized") savedInitializedNotification = true;

        if (mode === "primary") {
            if (parsed?.method === "initialize") {
                pendingLocalInitId = null;
                validateAndDispatch(0, line);
            } else if (localInitAnswered && !localClientState.initComplete && cachedInitResult === null) {
                enqueueLocal(line);
            } else {
                validateAndDispatch(0, line);
            }
        } else if (mode === "secondary" && ipcClient?.writable) {
            if (parsed?.method === "initialize") {
                pendingLocalInitId = null;
                forwardLocalToSecondary(line);
            } else if (secondaryReadyForRpc) {
                forwardLocalToSecondary(line);
            } else {
                enqueueLocal(line);
            }
        } else {
            enqueueLocal(line);
        }
    }, () => shutdown(false));

    process.once("SIGTERM", () => shutdown(true));
    process.once("SIGINT", () => shutdown(true));
    process.stdin.once("end", () => {
        localStdinClosed = true;
        if (mode === "primary") {
            cancelClientRequests(0);
            maybeShutdownIdlePrimary();
        } else {
            shutdown(true);
        }
    });
    process.stdin.on("error", () => shutdown(false));
    process.stdout.on("error", () => shutdown(false));

    becomePrimary(false);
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
