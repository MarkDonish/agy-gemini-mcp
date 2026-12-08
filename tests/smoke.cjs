// SPDX-License-Identifier: GPL-3.0-or-later
"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { createHmac, randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const test = require("node:test");

let WebSocket;
try {
    WebSocket = createRequire(require.resolve("../container/package.json"))("ws");
} catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    console.error("Install the locked test dependencies with npm --prefix container ci --ignore-scripts.");
    process.exit(1);
}

const [flag, image, ...extra] = process.argv.slice(2);
if (flag !== undefined && (flag !== "--docker-image" || !/^sha256:[0-9a-f]{64}$/.test(image) || extra.length)) {
    console.error("Usage: node tests/smoke.cjs [--docker-image sha256:<local-image-id>]");
    process.exit(2);
}

const PORT = "24652";
const ORIGIN = "https://gemini.google.com";
const TOOL = "consult_gemini_web_pro";
const EXPECTED_VERSION = "2.5.0";
const SAMPLE = path.resolve(__dirname, "../sample/hello.txt");
const HOST = path.resolve(__dirname, "../host/host-bridge.cjs");
const BRIDGE = path.resolve(__dirname, "../container/bridge.mjs");
const next = (emitter, event, ms = 8000) => once(emitter, event, { signal: AbortSignal.timeout(ms) });
const execDocker = (...args) => {
    const docker = execFileSync(process.execPath, [HOST, "--docker-path"], { encoding: "utf8" }).trim();
    return execFileSync(docker, ["--context", "desktop-linux", ...args], { encoding: "utf8" }).trim();
};

function checkTestPort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once("error", error => reject(error.code === "EADDRINUSE"
            ? new Error("Smoke test requires a free loopback port at 127.0.0.1:24652.") : error));
        probe.listen(Number(PORT), "127.0.0.1", () => probe.close(resolve));
    });
}

function findListeningPid(tcpPort) {
    if (process.platform === "win32") {
        const winDir = process.env.SystemRoot || process.env.WINDIR;
        const psBin = path.win32.join(winDir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        const ps = `(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ${Number(tcpPort)} -State Listen | Select-Object -First 1 -ExpandProperty OwningProcess)`;
        const out = execFileSync(psBin, ["-NoProfile", "-NonInteractive", "-Command", ps], {
            encoding: "utf8",
            windowsHide: true
        }).trim();
        return Number(out.split(/\s+/)[0]);
    }
    return Number(execFileSync("lsof", ["-nP", "-t", `-iTCP:${tcpPort}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split(/\s+/)[0]);
}

function fixtureDirs(baseDir, secret) {
    const folderName = process.platform === "win32" ? "app, (local)" : 'app, "local"';
    const appDir = path.join(baseDir, folderName);
    const pairing = path.join(appDir, "pairing");
    const sample = path.join(appDir, "sample");
    fs.mkdirSync(appDir, { mode: 0o700 });
    fs.mkdirSync(pairing, { mode: 0o700 });
    fs.mkdirSync(sample, { mode: 0o700 });
    const pairingFile = path.join(pairing, "secret");
    const sampleFile = path.join(sample, "hello.txt");
    fs.writeFileSync(pairingFile, secret + "\n", { mode: 0o600 });
    fs.copyFileSync(SAMPLE, sampleFile);
    const host = path.join(appDir, "host-bridge.cjs");
    fs.copyFileSync(HOST, host);
    return { appDir, pairingFile, sampleFile, host };
}

function spawnFixture(paths, spawnImage = image) {
    if (spawnImage) {
        return spawn(process.execPath, [paths.host, PORT, spawnImage], { stdio: ["pipe", "pipe", "pipe"] });
    }
    return spawn(process.execPath, [BRIDGE], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, BRIDGE_PORT: PORT, BRIDGE_PAIRING_FILE: paths.pairingFile, BRIDGE_SAMPLE_FILE: paths.sampleFile }
    });
}

function mcpClient(child) {
    const responses = new Map();
    const lines = readline.createInterface({ input: child.stdout });
    let id = 0;
    lines.on("line", line => {
        const response = JSON.parse(line);
        responses.get(response.id)?.(response);
    });
    function send(message) {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    }
    return {
        notify: (method, params) => send({ method, params }),
        raw: msg => child.stdin.write(JSON.stringify(msg) + "\n"),
        async requestRaw(method, params, explicitId = ++id) {
            const result = Promise.withResolvers();
            const timer = setTimeout(() => result.reject(new Error("No MCP response for " + method)), 8000);
            responses.set(explicitId, result.resolve);
            try {
                send({ id: explicitId, method, params });
                return await result.promise;
            } finally {
                clearTimeout(timer);
                responses.delete(explicitId);
            }
        },
        async request(method, params) {
            const response = await this.requestRaw(method, params);
            assert.equal(response.error, undefined, `Unexpected RPC error: ${JSON.stringify(response.error)}`);
            return response.result;
        },
        callWithId(args) {
            const requestId = ++id;
            let cancelWaitFn = () => {};
            const promise = (async () => {
                const result = Promise.withResolvers();
                const timer = setTimeout(() => result.reject(new Error("No MCP response for tools/call")), 8000);
                cancelWaitFn = () => {
                    clearTimeout(timer);
                    responses.delete(requestId);
                    result.resolve({ cancelledByClient: true });
                };
                responses.set(requestId, result.resolve);
                try {
                    send({ id: requestId, method: "tools/call", params: { name: TOOL, arguments: args } });
                    return await result.promise;
                } finally {
                    clearTimeout(timer);
                    responses.delete(requestId);
                }
            })();
            return { requestId, promise, cancelWait: () => cancelWaitFn() };
        }
    };
}

function dial(origin = ORIGIN, route = "/bridge", protocol = "agy.v1") {
    const ws = new WebSocket("ws://127.0.0.1:" + PORT + route, protocol, {
        origin,
        handshakeTimeout: 5000
    });
    ws.on("error", () => {});
    return ws;
}

async function read(ws) {
    const [data, binary] = await next(ws, "message");
    assert.equal(binary, false);
    return JSON.parse(data.toString("utf8"));
}

const send = (ws, data) => ws.send(JSON.stringify(data));
const toolError = (result, message) => {
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, message);
};

async function pairAuthenticatedBrowser(connect, secret) {
    const hmac = (key, data) => createHmac("sha256", key).update(data).digest("hex");
    const ws = connect();
    await next(ws, "open");
    const nonce = randomBytes(32).toString("hex");
    const pairedPromise = read(ws);
    send(ws, { type: "hello", nonce, proof: hmac(secret, "client:" + nonce) });
    const paired = await pairedPromise;
    assert.equal(paired.type, "paired");
    assert.match(paired.challenge, /^[0-9a-f]{64}$/);
    assert.equal(paired.proof, hmac(secret, "server:" + nonce + ":" + paired.challenge));
    const s2cKey = hmac(secret, "s2c:" + nonce + ":" + paired.challenge);
    const c2sKey = hmac(secret, "c2s:" + nonce + ":" + paired.challenge);
    let s2cSeq = 0;
    let c2sSeq = 0;
    const readyPromise = read(ws);
    send(ws, { type: "confirm", proof: hmac(secret, "confirm:" + nonce + ":" + paired.challenge) });
    const readyFrame = await readyPromise;
    assert.equal(readyFrame.seq, ++s2cSeq);
    assert.equal(readyFrame.mac, hmac(s2cKey, `${readyFrame.seq}:${readyFrame.payload}`));
    assert.deepEqual(JSON.parse(readyFrame.payload), { type: "ready" });
    return {
        ws,
        async readFrame() {
            const frame = await read(ws);
            assert.equal(frame.seq, ++s2cSeq);
            assert.equal(frame.mac, hmac(s2cKey, `${frame.seq}:${frame.payload}`));
            return JSON.parse(frame.payload);
        },
        sendFrame(body) {
            const seq = ++c2sSeq;
            const payload = JSON.stringify(body);
            const mac = hmac(c2sKey, `${seq}:${payload}`);
            send(ws, { seq, payload, mac });
        },
        sendTamperedFrame(body) {
            const seq = c2sSeq + 1;
            const payload = JSON.stringify(body);
            send(ws, { seq, payload, mac: "0".repeat(64) });
        }
    };
}

function checkDockerSettings() {
    const nameFilter = "name=gemini-web-bridge-" + PORT + "-";
    const id = execDocker("ps", "--filter", nameFilter, "--format", "{{.ID}}");
    assert.match(id, /^[a-f0-9]{12}$/);
    const [container] = JSON.parse(execDocker("inspect", id));
    assert.equal(container.Image, image);
    assert.equal(container.HostConfig.NetworkMode, "none");
    assert.equal(container.HostConfig.ReadonlyRootfs, true);
    assert.equal(container.HostConfig.AutoRemove, true);
    assert.deepEqual(container.HostConfig.CapDrop, ["ALL"]);
    assert.ok(container.HostConfig.SecurityOpt.includes("no-new-privileges"));
    assert.equal(container.HostConfig.LogConfig.Type, "none");
    assert.equal(container.Config.User, process.platform === "win32" ? "1000:1000" : process.getuid() + ":" + process.getgid());
    assert.equal(Object.keys(container.HostConfig.PortBindings ?? {}).length, 0);
    assert.deepEqual(container.Mounts.map(({ Destination, RW, Type }) => [Destination, RW, Type]).sort(), [
        ["/run/bridge-pairing/secret", false, "bind"],
        ["/share/hello.txt", false, "bind"]
    ]);
}

function assertDockerCleanedUp(forceRemove = false) {
    const nameFilter = "name=gemini-web-bridge-" + PORT + "-";
    const remaining = execDocker("ps", "-a", "--filter", nameFilter, "--format", "{{.ID}}");
    if (remaining && forceRemove) {
        for (const id of remaining.split(/\s+/).filter(Boolean)) {
            execDocker("rm", "-f", id);
        }
    }
    return remaining;
}

test("Manifest and package versions stay aligned at " + EXPECTED_VERSION, () => {
    const root = path.resolve(__dirname, "..");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "container/package.json"), "utf8"));
    const lock = JSON.parse(fs.readFileSync(path.join(root, "container/package-lock.json"), "utf8"));
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "extension/manifest.json"), "utf8"));
    const plugin = JSON.parse(fs.readFileSync(path.join(root, "plugin/plugin.json"), "utf8"));
    assert.equal(pkg.version, EXPECTED_VERSION);
    assert.equal(lock.version, EXPECTED_VERSION);
    assert.equal(lock.packages[""].version, EXPECTED_VERSION);
    assert.equal(manifest.version, EXPECTED_VERSION);
    assert.equal(plugin.version, EXPECTED_VERSION);
});

test(image ? "Docker relay on port 24652" : "Local MCP on port 24652", { timeout: 60000 }, async t => {
    await checkTestPort();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gwb-"));
    const secret = randomBytes(32).toString("hex");
    const paths = fixtureDirs(directory, secret);
    const sockets = [];
    const child = spawnFixture(paths);
    child.stdin.on("error", () => {});
    t.after(async () => {
        try {
            for (const ws of sockets) ws.terminate();
            const closed = child.exitCode === null ? next(child, "close") : Promise.resolve([child.exitCode]);
            child.stdin.end();
            const [status] = await closed;
            assert.equal(status, 0);
            if (image) assert.equal(assertDockerCleanedUp(true), "");
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    const connect = (...args) => {
        const ws = dial(...args);
        sockets.push(ws);
        return ws;
    };
    const client = mcpClient(child);
    const call = args => client.request("tools/call", { name: TOOL, arguments: args });
    const hmac = data => createHmac("sha256", secret).update(data).digest("hex");

    const result = await client.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "local-smoke", version: "1.0.0" }
    });
    await t.test("MCP handshake, tool discovery and runtime isolation", async () => {
        assert.equal(result.serverInfo.name, "gemini-web-bridge");
        assert.equal(result.serverInfo.version, EXPECTED_VERSION);
        client.notify("notifications/initialized");
        assert.deepEqual((await client.request("tools/list")).tools.map(tool => tool.name), [TOOL]);
        toolError(await call({ task: "Sample question" }), /Connect the dedicated Gemini tab/);
        if (image) checkDockerSettings();
    });

    await t.test("Rejects untrusted upgrades and invalid pairing proof", async () => {
        await assert.rejects(next(connect("https://example.invalid"), "open"), /Unexpected server response: 401/);
        await assert.rejects(next(connect(ORIGIN, "/other"), "open"), /Unexpected server response: 400/);
        await assert.rejects(next(connect(ORIGIN, "/bridge", "wrong.v1"), "open"), /Unexpected server response: 401/);
        const bad = connect();
        await next(bad, "open");
        const badClosed = next(bad, "close");
        send(bad, { type: "hello", nonce: randomBytes(32).toString("hex"), proof: randomBytes(32).toString("hex") });
        assert.equal((await badClosed)[0], 1008);
    });

    let browser;
    const replayNonce = randomBytes(32).toString("hex");
    await t.test("Mutual HMAC, confirmation, directional session keys and one paired tab", async () => {
        // Explicit nonce check so we can assert replay rejection later
        const ws = connect();
        await next(ws, "open");
        const pairedP = read(ws);
        send(ws, { type: "hello", nonce: replayNonce, proof: hmac("client:" + replayNonce) });
        const { challenge, proof } = await pairedP;
        assert.equal(proof, hmac("server:" + replayNonce + ":" + challenge));
        const s2cKey = createHmac("sha256", secret).update("s2c:" + replayNonce + ":" + challenge).digest("hex");
        const c2sKey = createHmac("sha256", secret).update("c2s:" + replayNonce + ":" + challenge).digest("hex");
        const frameHmac = (k, d) => createHmac("sha256", k).update(d).digest("hex");
        let s2cSeq = 0;
        let c2sSeq = 0;
        const readyP = read(ws);
        send(ws, { type: "confirm", proof: hmac("confirm:" + replayNonce + ":" + challenge) });
        const readyFrame = await readyP;
        assert.equal(readyFrame.seq, ++s2cSeq);
        assert.equal(readyFrame.mac, frameHmac(s2cKey, `${readyFrame.seq}:${readyFrame.payload}`));
        assert.deepEqual(JSON.parse(readyFrame.payload), { type: "ready" });
        await assert.rejects(next(connect(), "open"), /Unexpected server response: 401/);
        browser = {
            ws,
            async readFrame() {
                const frame = await read(ws);
                assert.equal(frame.seq, ++s2cSeq);
                assert.equal(frame.mac, frameHmac(s2cKey, `${frame.seq}:${frame.payload}`));
                return JSON.parse(frame.payload);
            },
            sendFrame(body) {
                const seq = ++c2sSeq;
                const payload = JSON.stringify(body);
                send(ws, { seq, payload, mac: frameHmac(c2sKey, `${seq}:${payload}`) });
            },
            sendTamperedFrame(body) {
                const seq = c2sSeq + 1;
                send(ws, { seq, payload: JSON.stringify(body), mac: "0".repeat(64) });
            }
        };
    });

    await t.test("File allowlist, model/reasoning validation and request-scoped cancellation", async () => {
        for (const filePaths of [["../hello.txt"], ["/etc/passwd"], ["hello.txt", "hello.txt"]]) {
            toolError(await call({ task: "Sample question", filePaths }), /Only the optional public sample/);
        }
        toolError(await call({ task: "Sample question", projectRoot: "/example" }), /Use only task/);
        toolError(await call({ task: "Sample question", model: "bad\nmodel" }), /valid single-line model/);
        toolError(await call({ task: "Sample question", reasoning: "turbo" }), /reasoning must be one of/);
        if (!image && process.platform !== "win32") {
            fs.unlinkSync(paths.sampleFile);
            fs.symlinkSync(SAMPLE, paths.sampleFile);
            toolError(await call({ task: "Sample question", filePaths: ["hello.txt"] }), /public sample is unavailable/);
            fs.unlinkSync(paths.sampleFile);
            fs.copyFileSync(SAMPLE, paths.sampleFile);
        }

        const promptP = browser.readFrame();
        const responseP = call({ task: "Sample question", filePaths: ["hello.txt"] });
        const request = await promptP;
        assert.equal(request.type, "prompt");
        assert.equal(request.model, "Gemini 4 Neon");
        assert.equal(request.reasoning, "xhigh");
        assert.equal(request.modelExplicit, false);
        assert.equal(request.reasoningExplicit, false);
        assert.equal(request.prompt, "Sample question\n\n--- hello.txt ---\n" + fs.readFileSync(SAMPLE, "utf8"));
        toolError(await call({ task: "Concurrent question" }), /already waiting/);
        browser.sendFrame({ id: "unrelated", reply: "ignored" });
        browser.sendFrame({ id: request.id, reply: "Synthetic Gemini response." });
        assert.deepEqual(await responseP, { content: [{ type: "text", text: "Synthetic Gemini response." }] });

        // Request-scoped cancellation sends authenticated cancel frame without closing the WebSocket.
        const cancelPromptP = browser.readFrame();
        const inFlight = client.callWithId({ task: "Cancellable question", model: "4 Hydrogen", reasoning: "low" });
        const cancelReq = await cancelPromptP;
        assert.equal(cancelReq.model, "4 Hydrogen");
        assert.equal(cancelReq.reasoning, "low");
        const cancelFrameP = browser.readFrame();
        client.notify("notifications/cancelled", { requestId: inFlight.requestId, reason: "user stop" });
        const cancelFrame = await cancelFrameP;
        assert.deepEqual(cancelFrame, { type: "cancel", id: cancelReq.id });
        inFlight.cancelWait();
        await inFlight.promise;
        browser.sendFrame({ id: cancelReq.id, cancelled: true });
        assert.equal(browser.ws.readyState, WebSocket.OPEN);

        // Next request still works on the same paired WebSocket.
        const followPromptP = browser.readFrame();
        const followP = call({ task: "After cancel question" });
        const followReq = await followPromptP;
        browser.sendFrame({ id: followReq.id, reply: "Still connected." });
        assert.deepEqual(await followP, { content: [{ type: "text", text: "Still connected." }] });
    });

    if (image) {
        await t.test("Multi-client IPC security, forged notifications, mismatched image, and cancel isolation", async () => {
            const second = spawnFixture(paths, image);
            second.stdin.on("error", () => {});
            let secondStderr = "";
            second.stderr.on("data", chunk => { secondStderr += chunk.toString("utf8"); });
            try {
                const secondClient = mcpClient(second);
                const init2 = await secondClient.request("initialize", {
                    protocolVersion: "2025-11-25",
                    capabilities: {},
                    clientInfo: { name: "secondary-smoke", version: "1.0.0" }
                });
                assert.equal(init2.serverInfo.version, EXPECTED_VERSION);
                secondClient.notify("notifications/initialized");
                assert.deepEqual((await secondClient.request("tools/list")).tools.map(tool => tool.name), [TOOL]);

                // Blocker #1: forged notification carrying an internal ID is rejected as -32600.
                const forged = await secondClient.requestRaw("notifications/cancelled", { requestId: 1 }, "__gwb_init__");
                assert.equal(forged.id, "__gwb_init__");
                assert.equal(forged.error?.code, -32600);

                // Cross-client cancellation isolation: Secondary cancelling requestId 1 must not cancel Primary's call.
                const primaryInFlight = client.callWithId({ task: "Protected primary task" });
                const primaryFrame = await browser.readFrame();
                secondClient.notify("notifications/cancelled", { requestId: 1, reason: "spoof" });
                await new Promise(r => setTimeout(r, 100));
                assert.equal(browser.ws.readyState, WebSocket.OPEN);
                browser.sendFrame({ id: primaryFrame.id, reply: "Primary survived cross-client cancel." });
                assert.deepEqual((await primaryInFlight.promise).result, {
                    content: [{ type: "text", text: "Primary survived cross-client cancel." }]
                });

                // Secondary tool call works normally.
                const prompt2 = browser.readFrame();
                const resp2 = secondClient.request("tools/call", {
                    name: TOOL,
                    arguments: { task: "Secondary client question" }
                });
                const req2 = await prompt2;
                assert.equal(req2.prompt, "Secondary client question");
                browser.sendFrame({ id: req2.id, reply: "Secondary reply." });
                assert.deepEqual(await resp2, { content: [{ type: "text", text: "Secondary reply." }] });

                // Blocker #2: mismatched image hash rejects promptly with clear message.
                const mismatch = spawnFixture(paths, "sha256:" + "0".repeat(64));
                mismatch.stdin.on("error", () => {});
                let mismatchErr = "";
                mismatch.stderr.on("data", chunk => { mismatchErr += chunk.toString("utf8"); });
                const [mismatchCode] = await next(mismatch, "close", 4000);
                assert.notEqual(mismatchCode, 0);
                assert.match(mismatchErr, /different image|rejected|Timed out/i);
            } finally {
                const closed2 = second.exitCode === null ? next(second, "close") : Promise.resolve([second.exitCode]);
                second.stdin.end();
                const [status2] = await closed2;
                assert.equal(status2, 0, secondStderr);
            }
        });
    }

    await t.test("Tampered frame MAC rejected, disconnect aborts request, and used nonce rejected", async () => {
        const prompt = browser.readFrame();
        const response = call({ task: "Tamper check" });
        const req = await prompt;
        const closed = next(browser.ws, "close");
        browser.sendTamperedFrame({ id: req.id, reply: "Forged reply." });
        assert.equal((await closed)[0], 1008);
        toolError(await response, /tab disconnected/);

        const replay = connect();
        await next(replay, "open");
        const replayClosed = next(replay, "close");
        send(replay, { type: "hello", nonce: replayNonce, proof: hmac("client:" + replayNonce) });
        assert.equal((await replayClosed)[0], 1008);
    });
});

if (image) {
    test("Concurrent cold startup, in-flight failover and Secondary promotion", { timeout: 45000 }, async t => {
        await checkTestPort();
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gwb-"));
        const secret = randomBytes(32).toString("hex");
        const paths = fixtureDirs(directory, secret);
        const sockets = [];
        const p1 = spawnFixture(paths);
        const p2 = spawnFixture(paths);
        p1.stdin.on("error", () => {});
        p2.stdin.on("error", () => {});
        t.after(async () => {
            try {
                for (const ws of sockets) ws.terminate();
                for (const p of [p1, p2]) {
                    if (p.exitCode === null && p.signalCode === null) {
                        p.stdin.end();
                        await next(p, "close", 6000).catch(() => p.kill("SIGKILL"));
                    }
                }
                assertDockerCleanedUp(true);
            } finally {
                fs.rmSync(directory, { recursive: true, force: true });
            }
        });

        const c1 = mcpClient(p1);
        const c2 = mcpClient(p2);
        const [i1, i2] = await Promise.all([
            c1.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "race-1", version: "1.0.0" } }),
            c2.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "race-2", version: "1.0.0" } })
        ]);
        assert.equal(i1.serverInfo.version, EXPECTED_VERSION);
        assert.equal(i2.serverInfo.version, EXPECTED_VERSION);
        c1.notify("notifications/initialized");
        c2.notify("notifications/initialized");
        const [t1, t2] = await Promise.all([c1.request("tools/list"), c2.request("tools/list")]);
        assert.deepEqual(t1.tools.map(x => x.name), [TOOL]);
        assert.deepEqual(t2.tools.map(x => x.name), [TOOL]);

        // Determine which process won port 24652 as Primary and which is Secondary.
        const listenerPid = findListeningPid(PORT);
        const primaryProc = p1.pid === listenerPid ? p1 : p2;
        const secondaryProc = p1.pid === listenerPid ? p2 : p1;
        const secondaryClient = p1.pid === listenerPid ? c2 : c1;

        const browser = await pairAuthenticatedBrowser(() => {
            const ws = dial();
            sockets.push(ws);
            return ws;
        }, secret);

        const primaryContainerId = execDocker("ps", "--filter", "name=gemini-web-bridge-" + PORT + "-", "--format", "{{.ID}}");
        assert.match(primaryContainerId, /^[a-f0-9]{12}$/);

        // Start in-flight tool call on Secondary, wait for prompt delivery, then crash Primary.
        const promptP = browser.readFrame();
        const inFlight = secondaryClient.callWithId({ task: "Failover prompt" });
        await promptP;
        primaryProc.kill("SIGKILL");
        await next(primaryProc, "close");

        // Blocker #3: Secondary immediately fails the uncertain in-flight call with -32000 instead of stranding.
        const failResp = await inFlight.promise;
        assert.equal(failResp.error?.code, -32000);
        assert.match(failResp.error?.message, /primary disconnected/i);

        // Clean up only the killed Primary's container, then verify Secondary promoted and serves RPCs.
        try { execDocker("rm", "-f", primaryContainerId); } catch {}
        const toolsAfterFailover = await secondaryClient.request("tools/list");
        assert.deepEqual(toolsAfterFailover.tools.map(x => x.name), [TOOL]);
        const newListenerPid = findListeningPid(PORT);
        assert.equal(newListenerPid, secondaryProc.pid);
    });
}
