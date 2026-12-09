// SPDX-License-Identifier: GPL-3.0-or-later
"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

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

test("Multi-tab concurrency, auto-connect and background-tab hardening invariants stay intact", () => {
    const bridgeText = fs.readFileSync(path.join(ROOT, "container/bridge.mjs"), "utf8");
    assert.match(bridgeText, /const MAX_PAIRED_TABS = 5;/);
    assert.match(bridgeText, /const MAX_TABS_PER_ACCOUNT = 3;/);
    assert.match(bridgeText, /const MAX_QUEUED_REQUESTS = 20;/);
    assert.match(bridgeText, /const DISPATCH_STAGGER_MIN_MS = 1500;/);
    assert.match(bridgeText, /const DISPATCH_STAGGER_JITTER_MS = 600;/);
    assert.match(bridgeText, /const CONNECT_WAIT_MS = 15_000;/);
    assert.match(bridgeText, /Per-account tab limit reached/);
    assert.match(bridgeText, /body\.captcha === true/);
    assert.match(bridgeText, /const MAX_MISSED_PONGS = 2;/);
    assert.match(bridgeText, /const CANCEL_ACK_TIMEOUT_MS = 5_000;/);
    assert.match(bridgeText, /const pairedTabs = new Map\(\);/);
    assert.match(bridgeText, /const requestQueue = \[\];/);
    assert.match(bridgeText, /function drainQueue\(/);
    assert.match(bridgeText, /performance\.now\(\)/);
    assert.match(bridgeText, /tab\.busyUntilIdle = true;/);
    assert.match(bridgeText, /process\.stdin\.once\("close", closeBridge\)/);
    assert.ok(
        bridgeText.indexOf('socket.once("error", () => socket.terminate());') < bridgeText.indexOf("if (pairedTabs.size >= MAX_PAIRED_TABS)"),
        "bridge.mjs must attach socket error handler before rejecting 6th+ connections"
    );

    const hostText = fs.readFileSync(path.join(ROOT, "host/host-bridge.cjs"), "utf8");
    assert.match(hostText, /"--pids-limit", "128"/);
    assert.match(hostText, /wsSockets\.size >= 12 \|\| unauthWsCount >= 6/);

    const installShText = fs.readFileSync(path.join(ROOT, "scripts/install.sh"), "utf8");
    const installPsText = fs.readFileSync(path.join(ROOT, "scripts/install.ps1"), "utf8");
    for (const flag of [
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling"
    ]) {
        assert.ok(installShText.includes(flag), `install.sh must include ${flag}`);
        assert.ok(installPsText.includes(flag), `install.ps1 must include ${flag}`);
    }

    const contentText = fs.readFileSync(path.join(ROOT, "extension/content.js"), "utf8");
    assert.match(contentText, /RECONNECT_DELAYS_MS = \[1000, 2000, 3000, 5000\]/);
    assert.match(contentText, /AUTO_CONNECT_KEY = 'agyBridgeAutoConnect'/);
    assert.match(contentText, /let wantConnected = false;/);
    assert.match(contentText, /event\?\.code === 1008/);
    assert.match(contentText, /function scheduleReconnect\(/);
    assert.match(contentText, /function waitUntilIdle\(/);
    assert.match(contentText, /function isExtensionContextAlive\(/);
    assert.match(contentText, /function handleInvalidatedContext\(/);
    assert.match(contentText, /function detectVerificationChallenge\(/);
    assert.match(contentText, /Per-account tab limit/);
    assert.match(contentText, /accountKey/);
    assert.match(contentText, /isAutoConnectPageReady/);
    assert.match(contentText, /isActionReady/);
    assert.match(contentText, /addEventListener\('pageshow'/);
    assert.match(contentText, /function connect\(userInitiated = false\)/);

    const popupHtml = fs.readFileSync(path.join(ROOT, "extension/popup.html"), "utf8");
    const popupJs = fs.readFileSync(path.join(ROOT, "extension/popup.js"), "utf8");
    assert.ok(popupHtml.includes('id="autoConnectToggle"'), "popup.html must include autoConnectToggle");
    assert.ok(popupJs.includes("agyBridgeAutoConnect"), "popup.js must persist agyBridgeAutoConnect");
});

test("Extension UI automation and Markdown code-block extraction invariants", () => {
    const contentText = fs.readFileSync(path.join(ROOT, "extension/content.js"), "utf8");
    for (const symbol of [
        "findModeMenu",
        "getModeTriggers",
        "dismissStrayOverlays",
        "dispatchPointerClick",
        "pollUntil",
        "extractResponseText",
        "extractCodeBlock",
        "RESPONSE_NEEDS_CLEAN",
        "finishedSince",
        "sendDeadline"
    ]) {
        assert.ok(contentText.includes(symbol), `extension/content.js must include ${symbol}`);
    }

    const constStart = contentText.indexOf("    const RESPONSE_NEEDS_CLEAN =");
    const constEnd = contentText.indexOf("\n    const DEFAULT_MODEL =");
    const fnStart = contentText.indexOf("    const isCodeBlockEl =");
    const fnEnd = contentText.indexOf("\n    function readCleanText(");
    assert.ok(constStart !== -1 && constEnd > constStart, "response cleaning constants slice not found");
    assert.ok(fnStart !== -1 && fnEnd > fnStart, "response extraction helper slice not found");

    const sandbox = { Set, Math, RegExp, module: { exports: {} } };
    vm.runInNewContext(
        contentText.slice(constStart, constEnd) + "\n" + contentText.slice(fnStart, fnEnd) +
        "\nmodule.exports = { extractCodeBlock, extractResponseText, cleanResponse };",
        sandbox
    );
    const { extractCodeBlock, extractResponseText, cleanResponse } = sandbox.module.exports;

    const matchSimpleSelector = (node, selector) => {
        if (!node || node.nodeType !== 1) return false;
        const parts = selector.split(",").map(s => s.trim()).filter(Boolean);
        return parts.some(part => {
            const tokens = part.split(/\s+/);
            if (tokens.length > 1) {
                if (!matchSimpleSelector(node, tokens[tokens.length - 1])) return false;
                let cur = node.parentNode;
                for (let i = tokens.length - 2; i >= 0; i--) {
                    while (cur && !matchSimpleSelector(cur, tokens[i])) cur = cur.parentNode;
                    if (!cur) return false;
                    cur = cur.parentNode;
                }
                return true;
            }
            if (part === '[data-test-id*="thought"]') return (node.attrs["data-test-id"] || "").includes("thought");
            if (part.startsWith(".")) return (node.classes || []).includes(part.slice(1));
            return (node.tagName || "").toUpperCase() === part.toUpperCase();
        });
    };

    const el = (tag, { classes = [], attrs = {}, children = [], text = null } = {}) => {
        const node = {
            nodeType: 1,
            tagName: tag.toUpperCase(),
            classes,
            attrs,
            parentNode: null,
            childNodes: [],
            classList: { contains: c => classes.includes(c) },
            matches: sel => matchSimpleSelector(node, sel),
            closest: sel => {
                let cur = node;
                while (cur) {
                    if (cur.matches?.(sel)) return cur;
                    cur = cur.parentNode;
                }
                return null;
            },
            querySelectorAll: sel => {
                const out = [];
                const visit = n => {
                    for (const child of n.childNodes) {
                        if (child.nodeType === 1) {
                            if (child.matches(sel)) out.push(child);
                            visit(child);
                        }
                    }
                };
                visit(node);
                return out;
            },
            querySelector: sel => node.querySelectorAll(sel)[0] || null,
            get textContent() {
                return node.childNodes.map(c => c.textContent || "").join("");
            },
            get innerText() {
                return node.textContent;
            }
        };
        const items = text !== null ? [{ nodeType: 3, textContent: text, parentNode: node }] : children;
        for (const child of items) {
            child.parentNode = node;
            node.childNodes.push(child);
        }
        return node;
    };
    const txt = text => ({ nodeType: 3, textContent: text, parentNode: null });

    // 1. <code-block> with .code-block-decoration ("JavaScript" + Copy button)
    const codeBlock = el("code-block", {
        children: [
            el("div", {
                classes: ["code-block-decoration"],
                children: [
                    el("span", { text: "JavaScript" }),
                    el("button", { children: [el("span", { text: "Copy code" })] })
                ]
            }),
            el("pre", { children: [el("code", { text: "export class X {}\n" })] })
        ]
    });
    assert.equal(extractCodeBlock(codeBlock), "```javascript\nexport class X {}\n```");

    // 2. Code containing triple backticks gets wrapped in 4-backtick fences (and ignores "Copy code" header without language)
    const fencedInnerBlock = el("div", {
        classes: ["code-block"],
        children: [
            el("div", {
                classes: ["code-block-header"],
                children: [el("span", { text: "Copy code" })]
            }),
            el("pre", { children: [el("code", { text: "```js\nconst a = 1;\n```" })] })
        ]
    });
    assert.equal(extractCodeBlock(fencedInnerBlock), "````\n```js\nconst a = 1;\n```\n````");

    // 3. .sr-only / model-thoughts stripped while paragraphs, <br>, inline <code>, and code-block preserve clean separation
    const msg = el("message-content", {
        children: [
            el("model-thoughts", { text: "Thinking Duration: 12s internal trace" }),
            el("span", { classes: ["sr-only"], text: "Screen reader noise" }),
            el("p", { children: [txt("Use "), el("code", { text: "foo()" }), el("br"), txt("Next line.")] }),
            codeBlock,
            el("p", { text: "Done." })
        ]
    });
    const turn = el("model-response", { children: [msg] });
    assert.equal(
        cleanResponse(turn),
        "Use foo()\nNext line.\n\n```javascript\nexport class X {}\n```\n\nDone."
    );

    // 4. model-thoughts / .sr-only only must return empty string (no fallback leak)
    const thoughtsOnlyTurn = el("model-response", {
        children: [
            el("message-content", {
                children: [
                    el("model-thoughts", { text: "Thinking Duration: 9s trace" }),
                    el("span", { classes: ["sr-only"], text: "Accessible label" })
                ]
            })
        ]
    });
    assert.equal(cleanResponse(thoughtsOnlyTurn), "");

    // 5. Empty streaming <code-block> skeleton must return empty string (no "Python\nCopy code" leak)
    const skeletonTurn = el("model-response", {
        children: [
            el("message-content", {
                children: [
                    el("code-block", {
                        children: [
                            el("div", {
                                classes: ["code-block-decoration"],
                                children: [
                                    el("span", { text: "Python" }),
                                    el("button", { children: [el("span", { text: "Copy code" })] })
                                ]
                            }),
                            el("pre", { children: [el("code", { text: "" })] })
                        ]
                    })
                ]
            })
        ]
    });
    assert.equal(cleanResponse(skeletonTurn), "");

    // 6. <mat-icon> preceding language span & non-span header text with adjacent <button>
    const iconSpanBlock = el("code-block", {
        children: [
            el("div", {
                classes: ["code-block-decoration"],
                children: [
                    el("mat-icon", { text: "code" }),
                    el("span", { text: "Python" }),
                    el("button", { text: "Copy code" })
                ]
            }),
            el("pre", { children: [el("code", { text: "print(1)" })] })
        ]
    });
    assert.equal(extractCodeBlock(iconSpanBlock), "```python\nprint(1)\n```");

    const nonSpanHeaderBlock = el("div", {
        classes: ["code-block"],
        children: [
            el("div", {
                classes: ["code-block-header"],
                children: [
                    txt("Python"),
                    el("button", { text: "Copy code" })
                ]
            }),
            el("pre", { children: [el("code", { text: "print(1)" })] })
        ]
    });
    assert.equal(extractCodeBlock(nonSpanHeaderBlock), "```python\nprint(1)\n```");

    // 7. Table cells wrapped in <p>, adjacent <li> items, and adjacent <div> lines
    const tableBody = el("message-content", {
        children: [
            el("table", {
                children: [
                    el("tr", {
                        children: [
                            el("td", { children: [el("p", { text: "A" })] }),
                            el("td", { children: [el("p", { text: "B" })] })
                        ]
                    }),
                    el("tr", {
                        children: [
                            el("td", { children: [el("p", { text: "C" })] }),
                            el("td", { children: [el("p", { text: "D" })] })
                        ]
                    })
                ]
            })
        ]
    });
    assert.equal(extractResponseText(tableBody), "A\tB\nC\tD");

    const listBody = el("message-content", {
        children: [
            el("ul", {
                children: [
                    el("li", { text: "One" }),
                    el("li", { text: "Two" })
                ]
            })
        ]
    });
    assert.equal(extractResponseText(listBody), "One\nTwo");

    const divsBody = el("message-content", {
        children: [
            el("div", { text: "First" }),
            txt("\n  "),
            el("div", { text: "Second" })
        ]
    });
    assert.equal(extractResponseText(divsBody), "First\nSecond");
});

test("CAPTCHA challenge detection flags real verification UI without false positives on chat text", () => {
    const contentText = fs.readFileSync(path.join(ROOT, "extension/content.js"), "utf8");
    const startIdx = contentText.indexOf("    const captchaFrameSelector =");
    const endIdx = contentText.indexOf("\n    const modeTriggerSelector =");
    const fnStart = contentText.indexOf("    function detectVerificationChallenge()");
    const fnEnd = contentText.indexOf("\n    function createCaptchaError(");
    assert.ok(startIdx !== -1 && endIdx > startIdx, "captcha selector slice not found");
    assert.ok(fnStart !== -1 && fnEnd > fnStart, "detectVerificationChallenge slice not found");

    const runDetect = ({ pathname = "/app", href = "https://gemini.google.com/app", frames = [], widgets = [], dialogs = [] }) => {
        const sandbox = {
            location: { pathname, href },
            visible: el => el._visible !== false,
            normalize: s => String(s || "").replace(/\s+/g, " ").trim(),
            document: {
                querySelectorAll(sel) {
                    if (sel.includes("iframe")) return frames;
                    if (sel.includes(".g-recaptcha")) return widgets;
                    if (sel.includes('[role="dialog"]')) return dialogs;
                    return [];
                }
            },
            module: { exports: {} }
        };
        vm.runInNewContext(
            contentText.slice(startIdx, endIdx) + "\n" + contentText.slice(fnStart, fnEnd) +
            "\nmodule.exports = { detectVerificationChallenge };",
            sandbox
        );
        return sandbox.module.exports.detectVerificationChallenge();
    };

    const mkNode = ({ attrs = {}, text = "", width = 300, height = 200, inChat = false, classes = [], visible = true } = {}) => ({
        _visible: visible,
        innerText: text,
        textContent: text,
        classList: { contains: c => classes.includes(c) },
        getAttribute: k => attrs[k] || "",
        getBoundingClientRect: () => ({ width, height }),
        closest: sel => {
            if (inChat && sel.includes("model-response")) return {};
            if (classes.includes("grecaptcha-badge") && sel.includes(".grecaptcha-badge")) return {};
            return null;
        }
    });

    // Clean chat or invisible reCAPTCHA badge or normal reply mentioning CAPTCHA -> no false positive
    assert.equal(runDetect({}), "");
    assert.equal(runDetect({
        frames: [mkNode({ attrs: { src: "https://www.google.com/recaptcha/api2/anchor?size=invisible" }, width: 70, height: 60 })],
        widgets: [mkNode({ classes: ["grecaptcha-badge"] }), mkNode({ inChat: true })],
        dialogs: [mkNode({ text: "How does Google reCAPTCHA detect unusual traffic?", inChat: true })]
    }), "");

    // Real challenges must trigger immediately
    assert.match(runDetect({ pathname: "/sorry/index", href: "https://www.google.com/sorry/index?continue=x" }), /\/sorry/);
    assert.match(runDetect({ frames: [mkNode({ attrs: { src: "https://www.google.com/recaptcha/api2/bframe", title: "reCAPTCHA" }, width: 400, height: 500 })] }), /reCAPTCHA/);
    assert.match(runDetect({ dialogs: [mkNode({ text: "请确认您不是机器人，检测到异常流量" })] }), /人机验证/);
});
