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
const SAMPLE = path.resolve(__dirname, "../sample/hello.txt");
const HOST = path.resolve(__dirname, "../host/host-bridge.cjs");
const BRIDGE = path.resolve(__dirname, "../container/bridge.mjs");
const next = (emitter, event) => once(emitter, event, { signal: AbortSignal.timeout(8000) });

function checkTestPort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once("error", error => reject(error.code === "EADDRINUSE"
            ? new Error("Smoke test requires a free loopback port at 127.0.0.1:24652.") : error));
        probe.listen(Number(PORT), "127.0.0.1", () => probe.close(resolve));
    });
}

function fixture(directory, secret) {
    const pairing = path.join(directory, "pairing");
    const sample = path.join(directory, "sample");
    fs.mkdirSync(pairing, { mode: 0o700 });
    fs.mkdirSync(sample, { mode: 0o700 });
    const pairingFile = path.join(pairing, "secret");
    const sampleFile = path.join(sample, "hello.txt");
    fs.writeFileSync(pairingFile, secret + "\n", { mode: 0o600 });
    fs.copyFileSync(SAMPLE, sampleFile);
    if (image) {
        const host = path.join(directory, "host-bridge.cjs");
        fs.copyFileSync(HOST, host);
        return spawn(process.execPath, [host, PORT, image], { stdio: ["pipe", "pipe", "inherit"] });
    }
    return spawn(process.execPath, [BRIDGE], {
        stdio: ["pipe", "pipe", "inherit"],
        env: { ...process.env, BRIDGE_PORT: PORT, BRIDGE_PAIRING_FILE: pairingFile, BRIDGE_SAMPLE_FILE: sampleFile }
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
        async request(method, params) {
            const requestId = ++id;
            const result = Promise.withResolvers();
            const timer = setTimeout(() => result.reject(new Error("No MCP response for " + method)), 8000);
            responses.set(requestId, result.resolve);
            try {
                send({ id: requestId, method, params });
                const response = await result.promise;
                assert.equal(response.error, undefined);
                return response.result;
            } finally {
                clearTimeout(timer);
                responses.delete(requestId);
            }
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

function dockerSettings() {
    const docker = execFileSync(process.execPath, [HOST, "--docker-path"], { encoding: "utf8" }).trim();
    const execDocker = (...args) => execFileSync(docker, ["--context", "desktop-linux", ...args], { encoding: "utf8" }).trim();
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
    assert.equal(container.Config.User, process.getuid() + ":" + process.getgid());
    assert.equal(Object.keys(container.HostConfig.PortBindings ?? {}).length, 0);
    assert.deepEqual(container.Mounts.map(({ Destination, RW, Type }) => [Destination, RW, Type]).sort(), [
        ["/run/bridge-pairing/secret", false, "bind"],
        ["/share/hello.txt", false, "bind"]
    ]);
    return () => assert.equal(execDocker("ps", "-a", "--filter", nameFilter, "--format", "{{.ID}}"), "");
}

test(image ? "Docker relay on port 24652" : "Local MCP on port 24652", { timeout: 45000 }, async t => {
    await checkTestPort();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-bridge smoke, "local"-'));
    const secret = randomBytes(32).toString("hex");
    const sockets = [];
    const child = fixture(directory, secret);
    let checkDockerCleanup;
    child.stdin.on("error", () => {});
    t.after(async () => {
        try {
            for (const ws of sockets) ws.terminate();
            const closed = child.exitCode === null ? next(child, "close") : Promise.resolve([child.exitCode]);
            child.stdin.end();
            const [status] = await closed;
            assert.equal(status, 0);
            checkDockerCleanup?.();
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
        client.notify("notifications/initialized");
        assert.deepEqual((await client.request("tools/list")).tools.map(tool => tool.name), [TOOL]);
        toolError(await call({ task: "Sample question" }), /Connect the dedicated Gemini tab/);
        if (image) checkDockerCleanup = dockerSettings();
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

    const nonce = randomBytes(32).toString("hex");
    const hello = { type: "hello", nonce, proof: hmac("client:" + nonce) };
    let browser;
    await t.test("Mutual HMAC, confirmation and one paired tab", async () => {
        browser = connect();
        await next(browser, "open");
        const paired = read(browser);
        send(browser, hello);
        const { type, challenge, proof } = await paired;
        assert.equal(type, "paired");
        assert.match(challenge, /^[0-9a-f]{64}$/);
        assert.equal(proof, hmac("server:" + nonce + ":" + challenge));
        toolError(await call({ task: "Sample question" }), /Connect the dedicated Gemini tab/);
        const ready = read(browser);
        send(browser, { type: "confirm", proof: hmac("confirm:" + nonce + ":" + challenge) });
        assert.deepEqual(await ready, { type: "ready" });
        await assert.rejects(next(connect(), "open"), /Unexpected server response: 401/);
    });

    await t.test("File allowlist, single request and correlated response", async () => {
        for (const filePaths of [["../hello.txt"], ["/etc/passwd"], ["hello.txt", "hello.txt"]]) {
            toolError(await call({ task: "Sample question", filePaths }), /Only the optional public sample/);
        }
        toolError(await call({ task: "Sample question", projectRoot: "/example" }), /Use only task/);
        toolError(await call({ task: "Sample question", model: "bad\nmodel" }), /valid single-line model/);
        toolError(await call({ task: "Sample question", reasoning: "turbo" }), /reasoning must be one of/);
        if (!image) {
            const mountedSample = path.join(directory, "sample", "hello.txt");
            fs.unlinkSync(mountedSample);
            fs.symlinkSync(SAMPLE, mountedSample);
            toolError(await call({ task: "Sample question", filePaths: ["hello.txt"] }), /public sample is unavailable/);
            fs.unlinkSync(mountedSample);
            fs.copyFileSync(SAMPLE, mountedSample);
        }
        const prompt = read(browser);
        const response = call({ task: "Sample question", filePaths: ["hello.txt"] });
        const request = await prompt;
        assert.equal(request.type, "prompt");
        assert.equal(request.model, "Gemini 4 Neon");
        assert.equal(request.reasoning, "xhigh");
        assert.equal(request.modelExplicit, false);
        assert.equal(request.reasoningExplicit, false);
        assert.equal(request.prompt, "Sample question\n\n--- hello.txt ---\n" + fs.readFileSync(SAMPLE, "utf8"));
        toolError(await call({ task: "Concurrent question" }), /already waiting/);
        send(browser, { id: "unrelated", reply: "ignored" });
        send(browser, { id: request.id, reply: "Synthetic Gemini response." });
        assert.deepEqual(await response, { content: [{ type: "text", text: "Synthetic Gemini response." }] });

        const customPrompt = read(browser);
        const customResponse = call({ task: "Custom model check", model: "4 Hydrogen", reasoning: "low" });
        const customRequest = await customPrompt;
        assert.equal(customRequest.model, "4 Hydrogen");
        assert.equal(customRequest.reasoning, "low");
        assert.equal(customRequest.modelExplicit, true);
        assert.equal(customRequest.reasoningExplicit, true);
        send(browser, { id: customRequest.id, reply: "Custom model response." });
        assert.deepEqual(await customResponse, { content: [{ type: "text", text: "Custom model response." }] });
    });

    if (image) {
        await t.test("Concurrent secondary Antigravity client shares the same bridge without EADDRINUSE", async () => {
            const host = path.join(directory, "host-bridge.cjs");
            const second = spawn(process.execPath, [host, PORT, image], { stdio: ["pipe", "pipe", "inherit"] });
            second.stdin.on("error", () => {});
            try {
                const secondClient = mcpClient(second);
                const init2 = await secondClient.request("initialize", {
                    protocolVersion: "2025-11-25",
                    capabilities: {},
                    clientInfo: { name: "secondary-smoke", version: "1.0.0" }
                });
                assert.equal(init2.serverInfo.name, "gemini-web-bridge");
                secondClient.notify("notifications/initialized");
                assert.deepEqual((await secondClient.request("tools/list")).tools.map(tool => tool.name), [TOOL]);
                const prompt2 = read(browser);
                const resp2 = secondClient.request("tools/call", {
                    name: TOOL,
                    arguments: { task: "Secondary client question" }
                });
                const req2 = await prompt2;
                assert.equal(req2.prompt, "Secondary client question");
                send(browser, { id: req2.id, reply: "Secondary reply." });
                assert.deepEqual(await resp2, { content: [{ type: "text", text: "Secondary reply." }] });
            } finally {
                const closed2 = second.exitCode === null ? next(second, "close") : Promise.resolve([second.exitCode]);
                second.stdin.end();
                const [status2] = await closed2;
                assert.equal(status2, 0);
            }
        });
    }

    await t.test("Disconnect aborts the request and a used nonce is rejected", async () => {
        const prompt = read(browser);
        const response = call({ task: "Disconnect check" });
        await prompt;
        const closed = next(browser, "close");
        browser.close();
        await closed;
        toolError(await response, /tab disconnected/);
        const replay = connect();
        await next(replay, "open");
        const replayClosed = next(replay, "close");
        send(replay, hello);
        assert.equal((await replayClosed)[0], 1008);
    });
});
