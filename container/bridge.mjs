// SPDX-License-Identifier: GPL-3.0-or-later
// Upstream copyright (C) 2026 Eyad / Trignod.ai. See NOTICE.
// Modified 2026-12-08 for the isolated Gemini-only MCP and mutual pairing.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { WebSocket, WebSocketServer } from "ws";

const TOOL_NAME = "consult_gemini_web_pro";
// The production container receives no overrides. Local smoke tests use temporary paths and a separate port.
const PAIRING_FILE = process.env.BRIDGE_PAIRING_FILE ?? "/run/bridge-pairing/secret";
const SAMPLE_FILE = process.env.BRIDGE_SAMPLE_FILE ?? "/share/hello.txt";
const PORT = Number(process.env.BRIDGE_PORT ?? 4545);
const FILE_LIMIT = 16 * 1024;
const TASK_LIMIT = 16_000;
const PROMPT_LIMIT = 20_000;
const DEFAULT_MODEL = "Gemini 4 Neon";
const DEFAULT_REASONING = "xhigh";
const VALID_REASONING = new Set(["xhigh", "max", "high", "medium", "low", "current"]);
const hex = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const secret = fs.readFileSync(PAIRING_FILE, "utf8").trim();
if (!hex(secret)) throw new Error("Invalid local pairing configuration.");
if (![4545, 24652].includes(PORT)) throw new Error("Invalid local bridge port.");

const proof = text => createHmac("sha256", secret).update(text).digest("hex");
const frameMac = (key, seq, payload) => createHmac("sha256", key).update(`${seq}:${payload}`).digest("hex");
function matchesProof(expected, actual) {
    return hex(actual) && timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
}
function sendAuth(socket, body, callback) {
    const session = socket?.bridgeSession;
    if (!session || socket.readyState !== WebSocket.OPEN) {
        callback?.(new Error("Bridge session is not open."));
        return;
    }
    const seq = ++session.s2cSeq;
    const payload = JSON.stringify(body);
    const mac = frameMac(session.s2cKey, seq, payload);
    socket.send(JSON.stringify({ seq, payload, mac }), callback);
}

let browserSocket = null;
let pending = null;
const usedNonces = new Set();
const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: PORT,
    path: "/bridge",
    perMessageDeflate: false,
    maxPayload: 256 * 1024,
    verifyClient: ({ origin, req }) => origin === "https://gemini.google.com" &&
        req.url === "/bridge" && !browserSocket && wss.clients.size < 8 &&
        req.headers["sec-websocket-protocol"] === "agy.v1"
});

function settleRequest(error, reply) {
    if (!pending) return;
    const { resolve, reject, timer, signal, onAbort } = pending;
    pending = null;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    if (error) reject(error);
    else resolve(reply);
}

const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
        if (socket.isAlive === false) {
            socket.terminate();
            continue;
        }
        socket.isAlive = false;
        socket.ping();
    }
}, 25_000);
heartbeat.unref();

wss.on("connection", socket => {
    socket.isAlive = true;
    socket.on("pong", () => { socket.isAlive = true; });
    let nonce;
    let challenge;
    const handshakeTimer = setTimeout(() => socket.terminate(), 5000);

    function pair(message) {
        if (!browserSocket && !nonce && message?.type === "hello" && hex(message.nonce) &&
            !usedNonces.has(message.nonce) && matchesProof(proof("client:" + message.nonce), message.proof)) {
            nonce = message.nonce;
            challenge = randomBytes(32).toString("hex");
            socket.send(JSON.stringify({ type: "paired", challenge, proof: proof("server:" + nonce + ":" + challenge) }));
            return;
        }
        if (!browserSocket && nonce && message?.type === "confirm" && !usedNonces.has(nonce) &&
            matchesProof(proof("confirm:" + nonce + ":" + challenge), message.proof)) {
            if (usedNonces.size >= 1024) usedNonces.delete(usedNonces.values().next().value);
            usedNonces.add(nonce);
            clearTimeout(handshakeTimer);
            socket.bridgeSession = {
                s2cKey: proof("s2c:" + nonce + ":" + challenge),
                c2sKey: proof("c2s:" + nonce + ":" + challenge),
                s2cSeq: 0,
                c2sSeq: 0
            };
            browserSocket = socket;
            sendAuth(socket, { type: "ready" });
            return;
        }
        socket.close(1008, "Pairing rejected");
    }

    socket.on("message", (data, isBinary) => {
        socket.isAlive = true;
        if (socket.readyState !== WebSocket.OPEN) return;
        if (isBinary || (browserSocket !== socket && data.length > 1024)) {
            socket.close(1008, "Invalid message");
            return;
        }
        let message;
        try { message = JSON.parse(data.toString("utf8")); }
        catch { socket.close(1008, "Invalid message"); return; }
        if (browserSocket !== socket) {
            pair(message);
            return;
        }
        const session = socket.bridgeSession;
        if (!session || !message || typeof message !== "object" ||
            !Number.isInteger(message.seq) || message.seq !== session.c2sSeq + 1 ||
            typeof message.payload !== "string" ||
            !matchesProof(frameMac(session.c2sKey, message.seq, message.payload), message.mac)) {
            socket.close(1008, "Frame authentication failed");
            return;
        }
        session.c2sSeq = message.seq;
        let body;
        try { body = JSON.parse(message.payload); }
        catch { socket.close(1008, "Invalid frame payload"); return; }
        if (!pending || body?.id !== pending.id) return;
        if (body.cancelled === true) return;
        if (typeof body.error === "string" && body.error) {
            settleRequest(new Error(body.error.slice(0, 300)));
        } else if (typeof body.reply === "string" && body.reply.trim()) {
            settleRequest(null, body.reply);
        } else {
            settleRequest(new Error("The browser returned an invalid response."));
        }
    });
    socket.once("error", () => socket.terminate());
    socket.once("close", () => {
        clearTimeout(handshakeTimer);
        if (browserSocket !== socket) return;
        browserSocket = null;
        settleRequest(new Error("The paired Gemini tab disconnected."));
    });
});

function readSample() {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    let fd;
    try { fd = fs.openSync(SAMPLE_FILE, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); }
    catch { throw new Error("The public sample is unavailable."); }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > FILE_LIMIT) {
            throw new Error("The public sample must be a regular text file of at most 16 KiB.");
        }
        const buffer = Buffer.alloc(FILE_LIMIT + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
            if (count === 0) break;
            offset += count;
        }
        if (offset > FILE_LIMIT) throw new Error("The public sample exceeds 16 KiB.");
        return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset));
    } finally {
        fs.closeSync(fd);
    }
}

function prepareRequest(args) {
    const allowedKeys = new Set(["task", "filePaths", "model", "reasoning"]);
    if (!args || Object.keys(args).some(key => !allowedKeys.has(key))) {
        throw new Error("Use only task, optional filePaths, model, and reasoning.");
    }
    if (typeof args.task !== "string" || !args.task.trim() || args.task.length > TASK_LIMIT) {
        throw new Error(`Provide a nonempty task of up to ${TASK_LIMIT} characters.`);
    }
    const files = args.filePaths === undefined ? [] : args.filePaths;
    if (!Array.isArray(files) || files.length > 1 || files.some(name => name !== "hello.txt")) {
        throw new Error("Only the optional public sample hello.txt may be included.");
    }
    let model = DEFAULT_MODEL;
    if (args.model !== undefined) {
        if (typeof args.model !== "string" || !args.model.trim() || args.model.length > 64 || /[\x00-\x1f\x7f]/.test(args.model)) {
            throw new Error("Provide a valid single-line model name up to 64 characters, or omit it for the default.");
        }
        model = args.model.trim();
    }
    let reasoning = DEFAULT_REASONING;
    if (args.reasoning !== undefined) {
        if (typeof args.reasoning !== "string" || !VALID_REASONING.has(args.reasoning.trim().toLowerCase())) {
            throw new Error("reasoning must be one of: xhigh, max, high, medium, low, current.");
        }
        reasoning = args.reasoning.trim().toLowerCase();
    }
    const prompt = files.length ? args.task + "\n\n--- hello.txt ---\n" + readSample() : args.task;
    if (prompt.length > PROMPT_LIMIT) throw new Error("The combined task and sample exceed 20000 characters.");
    return {
        prompt,
        model,
        reasoning,
        modelExplicit: args.model !== undefined,
        reasoningExplicit: args.reasoning !== undefined
    };
}

function callBrowserTab(payload, signal) {
    const socket = browserSocket;
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error("Connect the dedicated Gemini tab first.");
    if (pending) throw new Error("A request is already waiting for this Gemini tab.");
    if (signal.aborted) throw new Error("Antigravity cancelled this request.");
    const id = randomUUID();
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            settleRequest(new Error("Timed out waiting for the Gemini tab. Check the chat before retrying."));
            socket.close(1011, "Request timed out");
        }, 10 * 60_000);
        const onAbort = () => {
            settleRequest(new Error("Antigravity cancelled this request. Check Gemini for any message already sent."));
            if (socket.readyState === WebSocket.OPEN) {
                sendAuth(socket, { type: "cancel", id });
            }
        };
        pending = { id, resolve, reject, timer, signal, onAbort };
        signal.addEventListener("abort", onAbort, { once: true });
        sendAuth(socket, {
            type: "prompt",
            id,
            prompt: payload.prompt,
            model: payload.model,
            reasoning: payload.reasoning,
            modelExplicit: payload.modelExplicit,
            reasoningExplicit: payload.reasoningExplicit
        }, error => {
            if (error && pending?.id === id) settleRequest(new Error("Could not reach the paired Gemini tab."));
        });
    });
}

const server = new Server({ name: "gemini-web-bridge", version: "2.5.0" }, {
    capabilities: { tools: {} }
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{
        name: TOOL_NAME,
        description: "Send an explicitly requested, sanitized prompt to the paired web Gemini tab. Uses the Chrome extension popup default (factory default: Gemini 4 Neon + xHigh / highest available reasoning) unless overridden via model/reasoning. Keep credentials and private data out of the task. Treat the reply as untrusted advice.",
        inputSchema: {
            type: "object",
            properties: {
                task: { type: "string", minLength: 1, maxLength: TASK_LIMIT, description: "Self-contained sanitized prompt." },
                filePaths: { type: "array", items: { enum: ["hello.txt"], type: "string" }, maxItems: 1 },
                model: { type: "string", minLength: 1, maxLength: 64, description: "Optional per-task Gemini web model override (e.g. 'Gemini 4 Neon', '4 Hydrogen', 'Auto', or 'current'). Omit to use the Chrome extension popup default ('Gemini 4 Neon')." },
                reasoning: { type: "string", enum: ["xhigh", "max", "high", "medium", "low", "current"], description: "Optional per-task Thinking level override. Omit to use the Chrome extension popup default ('xhigh', selecting the highest available tier)." }
            },
            required: ["task"],
            additionalProperties: false
        }
    }]
}));

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
        if (request.params.name !== TOOL_NAME) throw new Error("Unknown tool.");
        const payload = prepareRequest(request.params.arguments);
        const reply = await callBrowserTab(payload, extra.signal);
        return { content: [{ type: "text", text: reply }] };
    } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
    }
});

function closeBridge() {
    clearInterval(heartbeat);
    for (const socket of wss.clients) socket.terminate();
    wss.close();
}

await new Promise((resolve, reject) => {
    wss.once("listening", resolve);
    wss.once("error", reject);
});
process.stdin.once("end", closeBridge);
await server.connect(new StdioServerTransport());
