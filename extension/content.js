// SPDX-License-Identifier: GPL-3.0-or-later
// Upstream copyright (C) 2026 Eyad / Trignod.ai. See NOTICE.
// Modified 2026-12-08 for Gemini-only access, paired requests and per-profile review.
(() => {
    'use strict';

    const editorSelector = 'div.ql-editor[contenteditable="true"], div[contenteditable="true"][role="textbox"]';
    const sendSelector = 'button.send-button, button[data-test-id="send-button"], button[aria-label="Send" i], button[aria-label="Send message" i], button[aria-label="发送"], button[aria-label="发送消息"], button[aria-label="發送"], button[aria-label="傳送訊息"]';
    const stopSelector = 'button.stop-button, button[aria-label*="Stop" i], button[aria-label*="停止"]';
    const accountSelector = '[aria-label*="Google Account" i], [aria-label*="Google 帐号"], [aria-label*="Google 账号"], [aria-label*="Google 帳戶"], a[aria-label*="@"], button[aria-label*="@"], a[href*="accounts.google.com/SignOutOptions"], [data-test-id*="account-button"]';
    const attachmentSelector = 'file-preview, uploader-file-preview, attachment-preview, .attachment-chip, .file-preview, .upload-preview, [data-test-id*="file-preview"], [aria-label*="Remove file" i], [aria-label*="Remove attachment" i], [aria-label*="移除文件"], [aria-label*="移除附件"]';
    const completedSelector = 'button[aria-label*="Copy response" i], button[aria-label="Copy" i], button[aria-label*="Copy" i][data-test-id*="copy" i], button[aria-label*="复制回答"], button[aria-label*="复制回复"], button[aria-label="复制"], button[aria-label*="複製回覆"], button[aria-label="複製"], copy-response-button, message-actions [data-test-id="copy-button"], .response-container-footer [data-test-id="copy-button"]';
    const errorSelector = '[role="alert"], .generation-error, .response-error, [data-test-id="response-error"], [data-test-id="generation-stopped"]';
    const modeTriggerSelector = 'button[aria-label*="mode picker" i], button[aria-label*="模式选择"], button[aria-label*="模型选择"], button[aria-label*="切换模式"], bard-mode-switcher button';
    const modeMenuSelector = 'gem-menu[data-test-id="gem-mode-menu"], [data-test-id="bard-mode-popover-menu"]';
    const RESPONSE_NEEDS_CLEAN = 'code-block, .code-block, pre, .code-block-decoration, .code-block-header, .cdk-visually-hidden, .sr-only, model-thoughts, .thoughts-container, [data-test-id*="thought"]';
    const RESPONSE_SKIP_SELECTOR = '.code-block-decoration, .code-block-header, .cdk-visually-hidden, .sr-only, button, mat-icon, style, script, noscript, svg, model-thoughts, .thoughts-container, [data-test-id*="thought"]';
    const IGNORED_LANG_LABELS = new Set(['copy', 'copied', 'code', 'snippet', 'download', '复制', '已复制', '代码', '下载']);
    const RESPONSE_BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'TABLE', 'UL', 'OL']);
    const RESPONSE_LINE_TAGS = new Set(['LI', 'DIV']);
    const DEFAULT_MODEL = 'Gemini 4 Neon';
    const DEFAULT_REASONING = 'xhigh';
    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const STORAGE_KEY = 'agyBridgeAutoSend';
    const MODEL_STORAGE_KEY = 'agyBridgeDefaultModel';
    const REASONING_STORAGE_KEY = 'agyBridgeDefaultReasoning';
    const VALID_REASONING = new Set(['xhigh', 'max', 'high', 'medium', 'low', 'current']);
    const HARD_DEADLINE_MS = 540_000;
    const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 12000, 20000];

    let socket = null;
    let pending = null;
    let autoSend = false;
    let wantConnected = false;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    let pageUnloading = false;

    // Isolate the extension controls from page styles.
    const host = document.createElement('div');
    const shadow = host.attachShadow({mode: 'closed'});
    const bar = document.createElement('div');
    bar.style.cssText = 'all:initial;position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;display:inline-flex;align-items:center;gap:6px;font:600 13px system-ui;';

    const pillCss = 'all:initial;color:#fff;border:1px solid #62666d;border-radius:20px;padding:7px 14px;font:600 13px system-ui;cursor:pointer;box-shadow:0 2px 6px #0005;white-space:nowrap;';
    const status = document.createElement('button');
    status.type = 'button';
    status.style.cssText = pillCss + 'background:#202124;';

    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.disabled = true;
    modeBtn.style.cssText = pillCss + 'background:#303134;padding:7px 12px;font-size:12px;';
    modeBtn.title = '切换发送模式：逐次审阅（弹窗确认）或自动发送（免弹窗直接发给当前会话）';

    bar.append(status, modeBtn);
    shadow.append(bar);
    document.documentElement.append(host);

    function renderMode() {
        modeBtn.textContent = autoSend ? '自动发送：开' : '审阅模式';
        modeBtn.style.background = autoSend ? '#1f4e5f' : '#303134';
        modeBtn.style.borderColor = autoSend ? '#3c8da8' : '#62666d';
    }

    async function storedPreferences() {
        try {
            const stored = await chrome.storage.local.get([STORAGE_KEY, MODEL_STORAGE_KEY, REASONING_STORAGE_KEY]);
            const rawModel = typeof stored[MODEL_STORAGE_KEY] === 'string' ? stored[MODEL_STORAGE_KEY].trim() : '';
            const rawReasoning = typeof stored[REASONING_STORAGE_KEY] === 'string' ? stored[REASONING_STORAGE_KEY].trim().toLowerCase() : '';
            return {
                autoSend: stored[STORAGE_KEY] === true,
                model: rawModel && rawModel.length <= 64 && !/[\x00-\x1f\x7f]/.test(rawModel) ? rawModel : DEFAULT_MODEL,
                reasoning: VALID_REASONING.has(rawReasoning) ? rawReasoning : DEFAULT_REASONING
            };
        } catch {
            return { autoSend: false, model: DEFAULT_MODEL, reasoning: DEFAULT_REASONING };
        }
    }

    async function storedAutoSend() {
        return (await storedPreferences()).autoSend;
    }

    function show(label, color = '#202124') {
        status.textContent = label;
        status.style.background = color;
    }

    function idle() {
        show('连接到 Antigravity');
        status.title = '连接本标签页到 Antigravity；可多开几个 Gemini 标签页分别连接实现并发';
    }

    function connected() {
        show('已连接 Antigravity · 点击断开', '#285634');
        status.title = '支持最多 4 个 Gemini 标签页并行处理多个任务，断线后自动重连';
    }

    const visible = el => !!el && el.getClientRects().length > 0;
    const visibleElement = (selector, root = document) => [...root.querySelectorAll(selector)].find(visible);
    const currentAccount = () => visibleElement(accountSelector)?.getAttribute('aria-label') || '';
    const isChat = () => /^\/(?:u\/\d+\/)?app(?:\/[^/]+)?\/?$/.test(location.pathname);
    const accountSlot = url => (new URL(url).pathname.match(/^\/u\/(\d+)\//) || [])[1] || '';
    const isNewChatUrl = url => /^\/(?:u\/\d+\/)?app\/?$/.test(new URL(url).pathname);

    function assertContext(req, exactURL = true) {
        if (req.cancelled) throw new Error('Antigravity 已取消此次任务。');
        if (req.autoSendRevoked) throw new Error('自动发送已关闭，已中止未发送任务。');
        if (pending !== req || socket !== req.socket || socket.readyState !== WebSocket.OPEN ||
            !isChat() || currentAccount() !== req.account || accountSlot(location.href) !== req.accountSlot ||
            (exactURL && location.href !== req.url)) {
            throw new Error('配对连接、账号或会话已变更，请重新发起任务。');
        }
        if (Date.now() >= req.hardDeadline) throw new Error('任务处理已超时，请检查 Gemini 会话状态。');
        if (req.stopped) throw new Error('用户停止了 Gemini 生成，已放弃不完整的答复。');
    }

    function composerOf(editor) {
        return editor.closest('input-area-v2, input-container, chat-input, .input-area, .input-area-container, form');
    }

    function hasAttachments(composer) {
        if ([...document.querySelectorAll('input[type="file"]')].some(el => el.files?.length)) return true;
        return [...composer.querySelectorAll(attachmentSelector)].some(visible);
    }

    function reviewPages(text) {
        const pages = [];
        let page = '';
        let lines = 1;
        for (const ch of text) {
            if (page.length >= 460 || lines >= 8) {
                pages.push(page);
                page = '';
                lines = 1;
            }
            page += ch;
            if (ch === '\n') lines++;
        }
        if (page) pages.push(page);
        return pages;
    }

    function review(req) {
        const pages = reviewPages(req.prompt);
        for (let i = 0; i < pages.length; i++) {
            assertContext(req);
            if (Date.now() >= req.expiresAt) throw new Error('审阅已超时。');
            if (!window.confirm('待发送正文 · ' + (i + 1) + '/' + pages.length + '\n确定继续审阅，取消结束任务。\n\n' + pages[i])) {
                throw new Error('用户取消了发送。');
            }
        }
        assertContext(req);
        if (Date.now() >= req.expiresAt) throw new Error('审阅已超时。');
        if (!window.confirm('发送刚刚审阅的完整内容到此 Gemini 会话？\n\n' + location.origin + location.pathname + '\n' +
            '目标模型：' + req.model + ' · 推理强度：' + req.reasoning + '\n' +
            (req.account || '请核对网页中当前已登录的账号。') + '\n请确认输入框为空且没有附件。')) throw new Error('用户取消了发送。');
        if (Date.now() >= req.expiresAt) throw new Error('审阅已超时。');
    }

    function currentComposer(req) {
        assertContext(req);
        const editors = [...document.querySelectorAll(editorSelector)].filter(visible);
        const editor = editors[0];
        const composer = editor && composerOf(editor);
        if (editors.length !== 1 || !composer || visibleElement(stopSelector) || hasAttachments(composer)) {
            throw new Error('请打开空闲的 Gemini 对话并清除已选附件。');
        }
        return editor;
    }

    function putText(editor, text) {
        editor.focus();
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (!document.execCommand('insertText', false, text)) {
            editor.innerText = text;
            editor.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}));
        }
    }

    const normalize = text => text.replace(/\s+/g, ' ').trim();
    const normalizeDraft = text => text
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(/\n{2,}/g, '\n')
        .trim();
    const draft = editor => editor.innerText.replace(/\r\n?/g, '\n').replace(/\n$/, '');

    function clearUnchangedDraft(req) {
        try {
            const editor = req?.injectedEditor;
            if (!editor || !editor.isConnected || !isChat() || location.href !== req.url) return;
            if (!req.expectedDraft || normalizeDraft(draft(editor)) !== req.expectedDraft) return;
            editor.focus();
            const range = document.createRange();
            range.selectNodeContents(editor);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            if (!document.execCommand('delete', false)) {
                editor.textContent = '';
                editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
            }
        } catch {}
    }

    const responses = () => {
        const turns = [...document.querySelectorAll('model-response')];
        return turns.length ? turns : [...document.querySelectorAll('message-content')];
    };
    const queries = () => [...document.querySelectorAll('user-query')];
    const isCodeBlockEl = el => {
        const tag = el?.tagName?.toUpperCase?.() || '';
        return tag === 'CODE-BLOCK' || tag === 'PRE' || !!el?.classList?.contains?.('code-block');
    };
    function readHeaderLabelText(headerEl) {
        if (!headerEl) return '';
        const parts = [];
        const walkHeader = node => {
            if (!node) return;
            if (node.nodeType === 3) {
                const s = (node.textContent || '').trim();
                if (s) parts.push(s);
                return;
            }
            if (node.nodeType !== 1) return;
            const tag = (node.tagName || '').toUpperCase();
            if (tag === 'BUTTON' || tag === 'MAT-ICON' || tag === 'SVG' ||
                tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') return;
            if (node.matches?.('.cdk-visually-hidden, .sr-only')) return;
            for (const child of node.childNodes || []) walkHeader(child);
        };
        for (const child of headerEl.childNodes || []) walkHeader(child);
        return parts.join(' ').trim();
    }
    function extractCodeBlock(el) {
        const headerSpans = [...(el.querySelectorAll?.('.code-block-decoration span, .code-block-header span') || [])]
            .filter(span => !span.matches?.(RESPONSE_SKIP_SELECTOR) &&
                !span.closest?.('button, mat-icon, svg, .cdk-visually-hidden, .sr-only'));
        const spanText = headerSpans.map(span => (span.textContent || '').trim()).find(Boolean) || '';
        const headerEl = el.querySelector?.('.code-block-decoration, .code-block-header');
        const labelSource = spanText || readHeaderLabelText(headerEl);
        const rawToken = (labelSource.split(/\s+/)[0] || '').toLowerCase();
        const lang = /^[a-z0-9_+#.-]{1,24}$/i.test(rawToken) && !IGNORED_LANG_LABELS.has(rawToken) ? rawToken : '';
        const codeNode = el.querySelector?.('pre code') || el.querySelector?.('code') || el.querySelector?.('pre') || el;
        const code = (codeNode?.textContent || '').replace(/\r\n?/g, '\n').replace(/^\n/, '').replace(/\n$/, '');
        if (!code) return '';
        let maxBacktickRun = 0;
        for (const run of code.match(/`+/g) || []) {
            if (run.length > maxBacktickRun) maxBacktickRun = run.length;
        }
        const fence = '`'.repeat(Math.max(3, maxBacktickRun + 1));
        return fence + lang + '\n' + code + '\n' + fence;
    }
    function extractResponseText(body) {
        const chunks = [];
        const pushProse = text => {
            if (!text) return;
            const prev = chunks[chunks.length - 1];
            if (prev && !prev.raw) prev.text += text;
            else chunks.push({ raw: false, text });
        };
        const ensureNewlines = count => {
            if (!chunks.length) return;
            let prev = chunks[chunks.length - 1];
            if (!prev.raw) {
                prev.text = prev.text.replace(/[ \t]+$/, '');
                if (!prev.text) {
                    chunks.pop();
                    if (!chunks.length) return;
                    prev = chunks[chunks.length - 1];
                }
            }
            if (prev.raw) {
                chunks.push({ raw: false, text: '\n'.repeat(count) });
                return;
            }
            const existing = (prev.text.match(/\n+$/) || [''])[0].length;
            if (existing < count) prev.text += '\n'.repeat(count - existing);
        };
        const walk = node => {
            if (!node) return;
            if (node.nodeType === 3) {
                const text = (node.textContent || '').replace(/[ \t]*[\r\n]+[ \t]*/g, ' ').replace(/\t+/g, ' ');
                pushProse(text);
                return;
            }
            if (node.nodeType !== 1) return;
            if (node.matches?.(RESPONSE_SKIP_SELECTOR)) return;
            if (isCodeBlockEl(node)) {
                const fenced = extractCodeBlock(node);
                if (fenced) {
                    ensureNewlines(2);
                    chunks.push({ raw: true, text: fenced });
                    ensureNewlines(2);
                }
                return;
            }
            const tag = (node.tagName || '').toUpperCase();
            if (tag === 'BR') { pushProse('\n'); return; }
            if (tag === 'HR') { ensureNewlines(2); pushProse('---'); ensureNewlines(2); return; }
            if (tag === 'TR') {
                const cells = [];
                for (const child of node.childNodes || []) {
                    if (child.nodeType !== 1 || child.matches?.(RESPONSE_SKIP_SELECTOR)) continue;
                    const ctag = (child.tagName || '').toUpperCase();
                    if (ctag === 'TD' || ctag === 'TH') {
                        cells.push(extractResponseText(child).replace(/\s*\n+\s*/g, ' ').trim());
                    }
                }
                if (cells.some(Boolean)) {
                    ensureNewlines(1);
                    pushProse(cells.join('\t'));
                    ensureNewlines(1);
                }
                return;
            }
            if (RESPONSE_BLOCK_TAGS.has(tag)) {
                ensureNewlines(2);
                for (const child of node.childNodes || []) walk(child);
                ensureNewlines(2);
                return;
            }
            if (RESPONSE_LINE_TAGS.has(tag)) {
                ensureNewlines(1);
                for (const child of node.childNodes || []) walk(child);
                ensureNewlines(1);
                return;
            }
            for (const child of node.childNodes || []) walk(child);
        };
        for (const child of body.childNodes || []) walk(child);
        const normalized = chunks.map((chunk, idx) => {
            if (chunk.raw) return chunk.text;
            let s = chunk.text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n');
            if (idx === 0) s = s.replace(/^[ \t]+/, '');
            if (idx === chunks.length - 1) s = s.replace(/[ \t]+$/, '');
            return s;
        }).join('');
        return normalized.replace(/^\n+|\n+$/g, '');
    }
    function cleanResponse(turn) {
        const body = turn.matches('message-content') ? turn : turn.querySelector('message-content, .model-response-text');
        if (!body) return '';
        if (!body.querySelector(RESPONSE_NEEDS_CLEAN)) return body.innerText.trim();
        return extractResponseText(body);
    }
    function readCleanText(el) {
        const clone = el.cloneNode(true);
        clone.querySelectorAll('.cdk-visually-hidden, .sr-only').forEach(node => node.remove());
        return clone.innerText || clone.textContent || '';
    }
    function queryTextOf(userTurn) {
        if (!userTurn) return '';
        const lines = [...userTurn.querySelectorAll('.query-text-line')];
        if (lines.length) return lines.map(readCleanText).join('\n');
        const container = userTurn.querySelector('.query-text, .query-content') || userTurn;
        return readCleanText(container);
    }
    function stripLeadingSpeakerPrefix(text) {
        return text.replace(/^(?:you\s+said|你说|你說)\s*[:：]?\s*/i, '');
    }
    function matchesPrompt(displayedText, expectedPrompt) {
        const got = stripLeadingSpeakerPrefix(normalize(displayedText || ''));
        const want = normalize(expectedPrompt || '');
        return !!got && !!want && got === want;
    }

    const isSelectedItem = el => !!el && (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true' || el.classList.contains('selected'));
    const isLockedItem = el => {
        if (!el) return true;
        const tid = el.getAttribute('data-test-id') || el.closest('[data-test-id]')?.getAttribute('data-test-id') || '';
        return /upsell/i.test(tid) || el.disabled === true || el.getAttribute('aria-disabled') === 'true' ||
            !!el.querySelector('mat-icon[fonticon="lock"], [data-test-id*="lock"]');
    };

    const MODEL_ALIASES = [
        { keys: ['neon', '4 neon', 'gemini 4 neon', 'deeper analysis'], rowPatterns: [/\b4\s*neon\b/i, /\bdeeper\s*analysis\b/i] },
        { keys: ['hydrogen', '4 hydrogen', 'gemini 4 hydrogen', 'everyday help'], rowPatterns: [/\b4\s*hydrogen\b/i, /\beveryday\s*help\b/i] },
        { keys: ['carbon', '4 carbon', 'gemini 4 carbon', 'code & complex work'], rowPatterns: [/\b4\s*carbon\b/i, /\bcode\s*&\s*complex\s*work\b/i] },
        { keys: ['auto'], rowPatterns: [/^auto\b/i] }
    ];

    function matchModelItems(items, target) {
        const raw = normalize(target).toLowerCase();
        const alias = MODEL_ALIASES.find(entry => entry.keys.includes(raw));
        if (alias) {
            return items.filter(el => {
                const text = normalize(el.innerText || el.textContent || '');
                return alias.rowPatterns.some(re => re.test(text));
            });
        }
        const stripped = raw.replace(/^gemini\s+/i, '');
        return items.filter(el => {
            const lines = (el.innerText || el.textContent || '')
                .split(/\r?\n/)
                .map(s => normalize(s).toLowerCase())
                .filter(Boolean);
            const whole = normalize(lines.join(' '));
            return whole === raw || whole === stripped || lines.includes(raw) || lines.includes(stripped);
        });
    }

    function modelTriggerReflects(target, editor) {
        const raw = normalize(target).toLowerCase().replace(/^gemini\s+/i, '');
        const composer = editor && composerOf(editor);
        const triggers = [
            ...(composer ? [...composer.querySelectorAll(modeTriggerSelector)] : []),
            ...document.querySelectorAll(modeTriggerSelector)
        ].filter(visible);
        return triggers.some(btn => {
            const txt = normalize((btn.innerText || '') + ' ' + (btn.getAttribute('aria-label') || '')).toLowerCase();
            return (raw && txt.includes(raw)) || (raw.startsWith('4 ') && txt.includes(raw.slice(2)));
        });
    }

    function reasoningRank(el) {
        const t = normalize(el.innerText || el.textContent || '').toLowerCase();
        if (/\bultra\b/.test(t)) return 6;
        if (/\bmax\b|\bhighest\b|最高/.test(t)) return 5;
        if (/\bxhigh\b|extra\s*high|极高/.test(t)) return 4;
        if (/\bhigh\b|extra\s*thorough|极度深入|(?:^|[\s·(（])高(?:[\s·)）]|$)/.test(t)) return 3;
        if (/\bmedium\b|\bbalanced\b|均衡|(?:^|[\s·(（])中(?:[\s·)）]|$)/.test(t)) return 2;
        if (/\blow\b|\bfast\b|\bminimal\b|快速|(?:^|[\s·(（])低(?:[\s·)）]|$)/.test(t)) return 1;
        return 0;
    }

    const isThinkingLabel = text => /^(?:(?:low|medium|high|xhigh|max|ultra|minimal|fast|balanced|extra\s*thorough)\b|低|中|高|最高|快速|均衡|深度|极高)/i.test(normalize(text));

    function findModeMenu() {
        const direct = visibleElement(modeMenuSelector);
        if (direct) return direct;
        return [...document.querySelectorAll('gem-menu[role="menu"], [role="menu"], .cdk-overlay-pane')]
            .find(m => visible(m) && m.querySelector('[data-test-id^="bard-mode-option-"]')) || null;
    }

    const isEnabledTrigger = btn => !!btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';

    function getModeTriggers(editor = null) {
        const composer = editor && composerOf(editor);
        const triggers = [];
        if (composer) {
            for (const btn of composer.querySelectorAll(modeTriggerSelector)) {
                if (visible(btn)) triggers.push(btn);
            }
        }
        for (const btn of document.querySelectorAll(modeTriggerSelector)) {
            if (visible(btn) && !triggers.includes(btn)) triggers.push(btn);
        }
        const scoreOf = btn => {
            const label = (btn.getAttribute('aria-label') || '').toLowerCase();
            const explicitPicker = /mode\s*picker|模式选择|模型选择|切换模式/.test(label) || !!btn.getAttribute('aria-haspopup');
            return (isEnabledTrigger(btn) ? 4 : 0) + (composer && composer.contains(btn) ? 2 : 0) + (explicitPicker ? 1 : 0);
        };
        return triggers.sort((a, b) => scoreOf(b) - scoreOf(a));
    }

    function dismissStrayOverlays() {
        const esc = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true });
        (document.activeElement || document.body)?.dispatchEvent(esc);
        document.dispatchEvent(esc);
        for (const bd of document.querySelectorAll('.cdk-overlay-backdrop, .cdk-overlay-backdrop-showing')) {
            if (visible(bd)) bd.click();
        }
    }

    function dispatchPointerClick(el) {
        el.scrollIntoView?.({ block: 'nearest' });
        el.focus?.({ preventScroll: true });
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
            const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
            el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window }));
        }
        el.click();
    }

    async function pollUntil(req, checkFn, timeoutMs, intervalMs = 120, onTick = null) {
        const start = Date.now();
        const deadline = start + timeoutMs;
        let result = checkFn();
        if (result) return result;
        while (Date.now() < deadline) {
            await sleep(intervalMs);
            assertContext(req);
            result = checkFn();
            if (result) return result;
            if (onTick) {
                await onTick(Date.now() - start);
                assertContext(req);
                result = checkFn();
                if (result) return result;
            }
        }
        assertContext(req);
        return checkFn();
    }

    const waitForMenu = (req, timeoutMs) => pollUntil(req, findModeMenu, timeoutMs, 120);

    async function openModeMenu(req, editor = null) {
        assertContext(req);
        let menu = findModeMenu();
        if (menu) return { menu, trigger: getModeTriggers(editor)[0] || null };

        if (!getModeTriggers(editor).some(isEnabledTrigger)) {
            await pollUntil(req, () => !!findModeMenu() || getModeTriggers(editor).some(isEnabledTrigger), 2000, 150);
        }
        menu = findModeMenu();
        if (menu) return { menu, trigger: getModeTriggers(editor)[0] || null };
        if (!getModeTriggers(editor).length) {
            throw new Error('未找到 Gemini 模型选择器，请确认处于对话页或改用 model="current"。');
        }

        const tryActivate = async (trigger, activate, timeoutMs) => {
            const existing = findModeMenu();
            if (existing) return { menu: existing, trigger: trigger || getModeTriggers(editor)[0] || null };
            if (!trigger) return null;
            activate(trigger);
            const opened = await waitForMenu(req, timeoutMs);
            return opened ? { menu: opened, trigger } : null;
        };

        let result = await tryActivate(getModeTriggers(editor)[0], t => {
            t.scrollIntoView?.({ block: 'nearest' });
            t.focus?.({ preventScroll: true });
            t.click();
        }, 1200);
        if (result) return result;

        dismissStrayOverlays();
        await sleep(180);
        assertContext(req);
        result = await tryActivate(getModeTriggers(editor)[0], dispatchPointerClick, 1200);
        if (result) return result;

        result = await tryActivate(getModeTriggers(editor)[0], t => {
            t.scrollIntoView?.({ block: 'nearest' });
            t.focus?.({ preventScroll: true });
            for (const key of ['Enter', 'ArrowDown']) {
                if (key === 'ArrowDown' && findModeMenu()) break;
                t.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode: key === 'Enter' ? 13 : 40, bubbles: true, cancelable: true }));
            }
        }, 1000);
        if (result) return result;

        dismissStrayOverlays();
        await sleep(250);
        assertContext(req);
        for (let idx = 0; idx < 3; idx++) {
            const live = getModeTriggers(editor);
            const enabled = live.filter(isEnabledTrigger);
            const candidate = (enabled.length ? enabled : live)[idx];
            if (!candidate) break;
            result = await tryActivate(candidate, dispatchPointerClick, 900);
            if (result) return result;
        }

        const all = getModeTriggers(editor);
        const enabled = all.filter(isEnabledTrigger);
        const backdrops = [...document.querySelectorAll('.cdk-overlay-backdrop, .cdk-overlay-backdrop-showing')].filter(visible).length;
        throw new Error('无法展开 Gemini 模型选择菜单（triggers=' + all.length + ', enabled=' + enabled.length +
            ', backdrops=' + backdrops + ', hidden=' + (document.hidden ? 1 : 0) + '）。');
    }

    async function closeModeMenu(trigger = null, editor = null) {
        const findOpenMenu = () => findModeMenu() ||
            [...document.querySelectorAll('gem-menu[role="menu"], [role="menu"]')].find(m => visible(m) &&
                (m.querySelector('[data-test-id^="bard-mode-option-"]') ||
                    [...m.querySelectorAll('[role="menuitemradio"]')].some(el => isThinkingLabel(el.innerText || el.textContent || ''))));
        let openMenu = findOpenMenu();
        if (!openMenu) return;
        const esc = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true });
        openMenu.dispatchEvent(esc);
        document.dispatchEvent(esc);
        await sleep(180);
        openMenu = findOpenMenu();
        if (openMenu) {
            const activeTrigger = (trigger && visible(trigger) ? trigger : null) ||
                getModeTriggers(editor)[0] || null;
            activeTrigger?.click();
            await sleep(200);
            openMenu = findOpenMenu();
        }
        if (openMenu) {
            for (const bd of document.querySelectorAll('.cdk-overlay-backdrop, .cdk-overlay-backdrop-showing')) {
                if (visible(bd)) bd.click();
            }
            await sleep(180);
        }
        if (findOpenMenu()) throw new Error('无法关闭 Gemini 模型选择菜单，请手动收起后再试。');
    }

    async function ensureModelAndReasoning(req, editor = null) {
        const wantModel = (req.model || DEFAULT_MODEL).trim();
        const wantReasoning = (req.reasoning || DEFAULT_REASONING).trim().toLowerCase();
        if (wantModel.toLowerCase() === 'current' && wantReasoning === 'current') return;
        if (wantModel.toLowerCase() !== 'current' && wantReasoning === 'current' &&
            !/^auto\b/i.test(wantModel) && modelTriggerReflects(wantModel, editor)) return;

        let opened = await openModeMenu(req, editor);
        let menu = opened.menu;
        let trigger = opened.trigger;
        let activeModelText = '';
        let modelSwitched = false;
        const findThinkingItem = m => [...(m?.querySelectorAll('gem-menu-item[role="menuitem"], [role="menuitem"]') || [])]
            .find(el => visible(el) && /thinking\s*level|思考|推理/i.test(normalize(el.innerText || el.textContent || ''))) || null;
        try {
            if (wantModel.toLowerCase() !== 'current') {
                const modelItems = [...menu.querySelectorAll('gem-menu-item[role="menuitemradio"][data-test-id^="bard-mode-option-"]')].filter(visible);
                const matches = matchModelItems(modelItems, wantModel);
                if (matches.length !== 1) {
                    throw new Error(matches.length > 1
                        ? '在 Gemini 模型菜单中匹配到多个「' + wantModel + '」，请给出更精确的名称。'
                        : '在 Gemini 模型菜单中未找到「' + wantModel + '」，请指定可用模型或改用 model="current"。');
                }
                const match = matches[0];
                if (isLockedItem(match)) {
                    throw new Error('当前 Gemini 账号未解锁模型「' + wantModel + '」，请改用其他模型或 model="current"。');
                }
                activeModelText = normalize(match.innerText || match.textContent || '');
                if (!isSelectedItem(match)) {
                    modelSwitched = true;
                    match.click();
                    let retriedMatch = false;
                    const confirmed = await pollUntil(req,
                        () => isSelectedItem(match) || (!visible(menu) && modelTriggerReflects(wantModel, editor)),
                        1200, 120, elapsed => {
                            if (!retriedMatch && elapsed >= 450 && visible(match) && !isSelectedItem(match)) {
                                retriedMatch = true;
                                dispatchPointerClick(match);
                            }
                        });
                    if (!confirmed) {
                        opened = await openModeMenu(req, editor);
                        menu = opened.menu;
                        trigger = opened.trigger;
                        const verifyItems = [...menu.querySelectorAll('gem-menu-item[role="menuitemradio"][data-test-id^="bard-mode-option-"]')].filter(visible);
                        const verifyMatches = matchModelItems(verifyItems, wantModel);
                        if (verifyMatches.length !== 1 || !isSelectedItem(verifyMatches[0])) {
                            throw new Error('未能确认 Gemini 模型已切换至「' + wantModel + '」。');
                        }
                    }
                }
            } else {
                const selectedModel = [...menu.querySelectorAll('gem-menu-item[role="menuitemradio"][data-test-id^="bard-mode-option-"]')]
                    .find(el => visible(el) && isSelectedItem(el));
                activeModelText = normalize(selectedModel?.innerText || selectedModel?.textContent || '');
            }

            if (wantReasoning !== 'current') {
                if (modelSwitched) {
                    await sleep(150);
                    assertContext(req);
                }
                opened = await openModeMenu(req, editor);
                menu = opened.menu;
                trigger = opened.trigger;
                // Matches both wide-viewport flyout submenu ("Thinking level ▸") and narrow-viewport accordion ("Thinking level ⌄").
                let thinkingItem = findThinkingItem(menu);
                const isAutoModel = /^auto\b/i.test(activeModelText);
                if (!thinkingItem) {
                    if (isAutoModel && !req.reasoningExplicit) return;
                    throw new Error('未找到「Thinking level」推理强度菜单，无法设置推理强度。');
                }
                const getLevelItems = () => {
                    const inline = thinkingItem && visible(thinkingItem)
                        ? [...thinkingItem.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"]')].filter(visible)
                        : [];
                    if (inline.length) return inline;
                    return [...document.querySelectorAll('gem-menu[role="menu"] gem-menu-item[role="menuitemradio"], [role="menu"] [role="menuitemradio"], .cdk-overlay-pane [role="menuitemradio"]')]
                        .filter(el => visible(el) &&
                            !(el.getAttribute('data-test-id') || '').startsWith('bard-mode-option-') &&
                            isThinkingLabel(el.innerText || el.textContent || ''));
                };
                let levels = getLevelItems();
                if (!levels.length) {
                    const dispatchHover = target => {
                        for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']) {
                            const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
                            target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true }));
                        }
                    };
                    const triggerThinking = item => {
                        if (!item || !visible(item)) return;
                        const target = item.querySelector('gem-menu-item-content, .label-container, .label') || item;
                        dispatchHover(item);
                        dispatchHover(target);
                        target.click();
                    };
                    triggerThinking(thinkingItem);
                    let clickedRetry = false;
                    let arrowRetry = false;
                    await pollUntil(req, () => {
                        levels = getLevelItems();
                        return levels.length > 0;
                    }, 2500, 120, async elapsed => {
                        if (!visible(thinkingItem)) {
                            opened = await openModeMenu(req, editor);
                            menu = opened.menu;
                            trigger = opened.trigger;
                            thinkingItem = findThinkingItem(menu);
                            if (!thinkingItem) return;
                            triggerThinking(thinkingItem);
                            return;
                        }
                        if (!clickedRetry && elapsed >= 500) {
                            clickedRetry = true;
                            if (visible(thinkingItem)) thinkingItem.click();
                        } else if (!arrowRetry && elapsed >= 1100) {
                            arrowRetry = true;
                            if (visible(thinkingItem)) {
                                dispatchHover(thinkingItem);
                                thinkingItem.focus?.({ preventScroll: true });
                                thinkingItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }));
                            }
                        }
                    });
                }
                const unlocked = levels.filter(el => !isLockedItem(el));
                if (!unlocked.length) throw new Error('未能展开「Thinking level」推理强度档位列表。');
                let chosen = null;
                if (wantReasoning === 'xhigh' || wantReasoning === 'max') {
                    const ranked = unlocked.map(el => ({ el, rank: reasoningRank(el) })).sort((a, b) => b.rank - a.rank);
                    chosen = ranked[0].rank > 0 ? ranked[0].el : unlocked[unlocked.length - 1];
                } else if (wantReasoning === 'high') {
                    chosen = unlocked.find(el => reasoningRank(el) === 3) || unlocked.find(el => /\bhigh\b|extra\s*thorough|高/i.test(normalize(el.innerText)));
                } else if (wantReasoning === 'medium') {
                    chosen = unlocked.find(el => reasoningRank(el) === 2) || unlocked.find(el => /\bmedium\b|balanced|中/i.test(normalize(el.innerText)));
                } else if (wantReasoning === 'low') {
                    chosen = unlocked.find(el => reasoningRank(el) === 1) || unlocked.find(el => /\blow\b|fast|minimal|低/i.test(normalize(el.innerText)));
                }
                if (!chosen) throw new Error('在 Thinking level 中未找到推理强度档位：' + wantReasoning);
                if (!isSelectedItem(chosen)) {
                    chosen.click();
                    let retriedChosen = false;
                    const settled = await pollUntil(req, () => !visible(chosen) || isSelectedItem(chosen),
                        1500, 120, elapsed => {
                            if (!retriedChosen && elapsed >= 450 && visible(chosen) && !isSelectedItem(chosen)) {
                                retriedChosen = true;
                                dispatchPointerClick(chosen);
                            }
                        });
                    if (!settled) {
                        throw new Error('未能确认 Thinking level 已切换至：' + wantReasoning);
                    }
                }
            }
        } finally {
            try { await closeModeMenu(trigger, editor); } catch {}
        }
    }

    async function execute(req, skipReview = false) {
        let editor = currentComposer(req);
        if (editor.innerText.trim()) throw new Error('输入框已有草稿，请先处理草稿。');
        if (!skipReview) {
            review(req);
            editor = currentComposer(req);
            if (editor.innerText.trim()) throw new Error('输入框或草稿已变更。');
        }
        await ensureModelAndReasoning(req, editor);
        editor = currentComposer(req);
        if (editor.innerText.trim()) throw new Error('切换模型后输入框出现意外内容，请手动检查。');
        const priorQueries = queries().length;
        const priorResponses = responses().length;
        putText(editor, req.prompt);

        const expectedDraft = normalizeDraft(req.prompt);
        req.injectedEditor = editor;
        req.expectedDraft = expectedDraft;
        req.submitted = false;
        let sent = false;
        const sendDeadline = Date.now() + 5000;
        let firstSendCheck = true;
        while (firstSendCheck || Date.now() < sendDeadline) {
            await sleep(firstSendCheck ? 60 : 150);
            firstSendCheck = false;
            if (currentComposer(req) !== editor || normalizeDraft(draft(editor)) !== expectedDraft) {
                throw new Error('输入框内容与待发送正文不符，请手动检查草稿。');
            }
            const buttons = [...composerOf(editor).querySelectorAll(sendSelector)].filter(visible);
            const send = buttons[0];
            if (buttons.length === 1 && !send.disabled && send.getAttribute('aria-disabled') !== 'true') {
                if (skipReview && (!await storedAutoSend() || req.autoSendRevoked)) throw new Error('自动发送已关闭，请重新发起任务。');
                if (currentComposer(req) !== editor || normalizeDraft(draft(editor)) !== expectedDraft ||
                    !visible(send) || send.disabled || send.getAttribute('aria-disabled') === 'true') {
                    throw new Error('输入框内容或发送按钮已变更，请手动检查草稿。');
                }
                req.submitted = true;
                send.click();
                sent = true;
                break;
            }
        }
        if (!sent) throw new Error('Gemini 发送按钮不可用，请手动检查草稿。');

        const deadline = Math.min(req.hardDeadline, Date.now() + 480000);
        const startDeadline = Math.min(req.hardDeadline, Date.now() + 90000);
        let allocatedUrl = '';
        let lastText = '';
        let stable = 0;
        let finished = false;
        let finishedSince = 0;
        while (Date.now() < deadline) {
            await sleep(finished ? 350 : 600);
            assertContext(req, false);
            const userTurns = queries();
            const userTurn = userTurns[priorQueries];
            let displayedText = queryTextOf(userTurn);
            let matched = !!displayedText && matchesPrompt(displayedText, req.prompt);
            if (userTurn && !matched && !req.expandedQuery) {
                const expandBtn = [...userTurn.querySelectorAll('button[aria-expanded="false"], button[aria-label*="Show more" i], button[aria-label*="展开"], button[aria-label*="展開"]')].find(visible);
                if (expandBtn) {
                    expandBtn.click();
                    req.expandedQuery = true;
                    await sleep(120);
                    assertContext(req, false);
                    displayedText = queryTextOf(userTurn);
                    matched = !!displayedText && matchesPrompt(displayedText, req.prompt);
                }
            }
            if (allocatedUrl && allocatedUrl !== location.href) throw new Error('等待确认新会话期间页面再次改变。');
            if (location.href !== req.url) {
                if (!isNewChatUrl(req.url) || isNewChatUrl(location.href) || accountSlot(req.url) !== accountSlot(location.href) ||
                    priorQueries || priorResponses || userTurns.length > 1) throw new Error('等待答复时会话已改变。');
                allocatedUrl = location.href;
                if (!matched) {
                    if (Date.now() >= startDeadline) throw new Error('无法确认新会话的第一条用户消息。');
                    continue;
                }
                req.url = allocatedUrl;
            }
            if (userTurns.length > priorQueries + 1) throw new Error('Gemini 对话内出现其他消息，已停止读取。');
            const turns = responses();
            if (turns.length > priorResponses + 1) throw new Error('同一对话中出现多条回复，无法匹配。');
            const streaming = !!visibleElement(stopSelector);
            const turn = turns[priorResponses];
            const globalAlerts = [...document.querySelectorAll('main [role="alert"], chat-window [role="alert"]')].filter(visible);
            const turnErrors = turn ? [turn, ...turn.querySelectorAll(errorSelector)].filter(el => el.matches?.(errorSelector) && visible(el)) : [];
            if (turnErrors.length || globalAlerts.length) throw new Error('Gemini 报告生成出错，已放弃答复。');
            if (!turn || !matched) {
                finished = false;
                stable = 0;
                finishedSince = 0;
                if (Date.now() >= startDeadline) throw new Error('未能确认当前请求对应的 Gemini 新回复。');
                continue;
            }
            const text = cleanResponse(turn);
            finished = !streaming && [...turn.querySelectorAll(completedSelector)].some(el =>
                visible(el) && !el.closest('pre, code, code-block, .code-block, .code-block-decoration, [class*="code-block"], [class*="code-container"]'));
            if (finished && text && text === lastText) {
                if (!finishedSince) finishedSince = Date.now();
                if (++stable >= 2 && (Date.now() - finishedSince >= 1100)) return text;
            } else {
                stable = 0;
                finishedSince = 0;
            }
            lastText = text;
        }
        throw new Error('Gemini 回复超时，无法确认完整答复。');
    }

    function sendSigned(targetSocket, payloadObj) {
        const session = targetSocket?._session;
        if (!session?.c2sCryptoKey) return Promise.resolve();
        session.sendChain = session.sendChain.then(async () => {
            if (targetSocket.readyState !== WebSocket.OPEN) return;
            const seq = session.c2sSeq + 1;
            let payload = JSON.stringify(payloadObj);
            let mac = session.hex(await crypto.subtle.sign('HMAC', session.c2sCryptoKey, session.encoder.encode(seq + ':' + payload)));
            let frame = JSON.stringify({ seq, payload, mac });
            if (session.encoder.encode(frame).length > 256 * 1024) {
                payload = JSON.stringify({ id: payloadObj.id, error: 'Gemini 回复超出桥接长度限制。' });
                mac = session.hex(await crypto.subtle.sign('HMAC', session.c2sCryptoKey, session.encoder.encode(seq + ':' + payload)));
                frame = JSON.stringify({ seq, payload, mac });
            }
            if (targetSocket.readyState !== WebSocket.OPEN) return;
            session.c2sSeq = seq;
            targetSocket.send(frame);
        }).catch(() => {
            try { targetSocket.close(1008, 'Frame signing error'); } catch {}
        });
        return session.sendChain;
    }

    function waitUntilIdle(targetSocket) {
        let checks = 0;
        const timer = setInterval(() => {
            if (socket !== targetSocket || targetSocket.readyState !== WebSocket.OPEN || !visibleElement(stopSelector) || ++checks >= 120) {
                clearInterval(timer);
                if (socket === targetSocket && targetSocket.readyState === WebSocket.OPEN) {
                    sendSigned(targetSocket, { type: 'idle' });
                    if (!pending) connected();
                }
            }
        }, 1000);
    }

    function finish(req, payload) {
        if (pending !== req) return;
        clearTimeout(req.timer);
        pending = null;
        if (!req.submitted) clearUnchangedDraft(req);
        if (socket === req.socket && socket.readyState === WebSocket.OPEN) {
            if (req.cancelled) {
                const stillStreaming = req.submitted && !!visibleElement(stopSelector);
                sendSigned(req.socket, { id: req.id, cancelled: true, ...(stillStreaming ? { busy: true } : {}) });
                if (stillStreaming) {
                    show('等待原请求停稳后再接新任务', '#2b426c');
                    waitUntilIdle(req.socket);
                } else {
                    connected();
                }
                return;
            }
            sendSigned(req.socket, { id: req.id, ...payload });
            connected();
        }
    }

    function runRequest(req, skipReview) {
        if (req.working) return;
        req.working = true;
        req.skipReview = skipReview;
        clearTimeout(req.timer);
        show(skipReview ? '自动处理 Gemini 任务中' : '正在处理 Gemini 任务', '#2b426c');
        execute(req, skipReview).then(
            reply => finish(req, {reply}),
            err => finish(req, {error: err.message || '网页任务失败。'})
        );
    }

    function cancelReconnect() {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
    }

    function scheduleReconnect(immediate = false) {
        if (pageUnloading || !wantConnected || socket || !isChat()) return;
        if (reconnectTimer) {
            if (!immediate) return;
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        const delay = immediate
            ? 250
            : RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
        if (!immediate) reconnectAttempt++;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!pageUnloading && wantConnected && !socket && isChat()) connect();
        }, delay);
    }

    function connect(userInitiated = false) {
        cancelReconnect();
        if (socket) return;
        if (!isChat()) {
            if (userInitiated) wantConnected = false;
            show('请先打开 Gemini 对话，再点击连接');
            return;
        }
        if (typeof AGY_BRIDGE_PAIRING !== 'string' || !/^[0-9a-f]{64}$/.test(AGY_BRIDGE_PAIRING)) {
            wantConnected = false;
            show('缺少配对设置，请加载安装脚本生成的扩展');
            return;
        }
        if (userInitiated) {
            wantConnected = true;
            reconnectAttempt = 0;
        }
        const client = new WebSocket('ws://127.0.0.1:24651/bridge', 'agy.v1');
        socket = client;
        show('正在连接 Antigravity', '#695100');
        const encoder = new TextEncoder();
        const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
        client._session = { encoder, hex, s2cCryptoKey: null, c2sCryptoKey: null, s2cSeq: 0, c2sSeq: 0, sendChain: Promise.resolve() };
        let key, nonce, pairingState = 'awaiting-server';
        let pairingTimeout = setTimeout(() => client.close(), 60000);
        client.onopen = async () => {
            clearTimeout(pairingTimeout);
            pairingTimeout = setTimeout(() => client.close(), 5000);
            try {
                if (socket !== client || client.protocol !== 'agy.v1') throw new Error();
                nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
                key = await crypto.subtle.importKey('raw', encoder.encode(AGY_BRIDGE_PAIRING), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
                const proof = hex(await crypto.subtle.sign('HMAC', key, encoder.encode('client:' + nonce)));
                if (socket === client && client.readyState === WebSocket.OPEN) client.send(JSON.stringify({type: 'hello', nonce, proof}));
            } catch { client.close(); }
        };
        client.onclose = event => {
            clearTimeout(pairingTimeout);
            if (socket !== client) return;
            socket = null;
            if (pending) {
                clearTimeout(pending.timer);
                if (!pending.submitted) clearUnchangedDraft(pending);
            }
            pending = null;
            if (pageUnloading || !wantConnected) {
                idle();
                return;
            }
            if (event?.code === 1008) {
                wantConnected = false;
                cancelReconnect();
                show('已达并发上限或配对被拒 · 点击重试');
                return;
            }
            if (!isChat()) {
                show('已离开对话页 · 回到对话后自动重连', '#695100');
                return;
            }
            scheduleReconnect();
            show('连接已断开 · 自动重连中（点击停止）', '#695100');
        };
        let receiveQueue = Promise.resolve();
        client.onmessage = event => {
            receiveQueue = receiveQueue.then(() => receive(event)).catch(() => client.close());
        };
        async function verifyServerFrame(msg) {
            const session = client._session;
            if (!session?.s2cCryptoKey || !msg || typeof msg !== 'object' ||
                !Number.isInteger(msg.seq) || msg.seq !== session.s2cSeq + 1 ||
                typeof msg.payload !== 'string' ||
                typeof msg.mac !== 'string' || !/^[a-f0-9]{64}$/.test(msg.mac)) {
                throw new Error('Invalid frame header');
            }
            const macBytes = Uint8Array.from(msg.mac.match(/../g), byte => parseInt(byte, 16));
            const ok = await crypto.subtle.verify('HMAC', session.s2cCryptoKey, macBytes, encoder.encode(msg.seq + ':' + msg.payload));
            if (!ok) throw new Error('Invalid frame MAC');
            session.s2cSeq = msg.seq;
            return JSON.parse(msg.payload);
        }
        async function receive(event) {
            if (socket !== client) return;
            if (typeof event.data !== 'string' || event.data.length > 128000) { client.close(); return; }
            let msg;
            try { msg = JSON.parse(event.data); } catch { client.close(); return; }
            if (pairingState === 'awaiting-server') {
                if (!key || msg?.type !== 'paired' ||
                    typeof msg.proof !== 'string' || !/^[a-f0-9]{64}$/.test(msg.proof) ||
                    typeof msg.challenge !== 'string' || !/^[a-f0-9]{64}$/.test(msg.challenge)) { client.close(); return; }
                const signature = Uint8Array.from(msg.proof.match(/../g), byte => parseInt(byte, 16));
                if (!await crypto.subtle.verify('HMAC', key, signature, encoder.encode('server:' + nonce + ':' + msg.challenge))) {
                    client.close();
                    return;
                }
                const proof = hex(await crypto.subtle.sign('HMAC', key, encoder.encode('confirm:' + nonce + ':' + msg.challenge)));
                const s2cKeyHex = hex(await crypto.subtle.sign('HMAC', key, encoder.encode('s2c:' + nonce + ':' + msg.challenge)));
                const c2sKeyHex = hex(await crypto.subtle.sign('HMAC', key, encoder.encode('c2s:' + nonce + ':' + msg.challenge)));
                client._session.s2cCryptoKey = await crypto.subtle.importKey('raw', encoder.encode(s2cKeyHex), {name: 'HMAC', hash: 'SHA-256'}, false, ['verify']);
                client._session.c2sCryptoKey = await crypto.subtle.importKey('raw', encoder.encode(c2sKeyHex), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
                if (socket !== client || client.readyState !== WebSocket.OPEN) return;
                pairingState = 'awaiting-ready';
                client.send(JSON.stringify({type: 'confirm', proof}));
                return;
            }
            const payload = await verifyServerFrame(msg);
            if (pairingState === 'awaiting-ready') {
                if (payload?.type !== 'ready') { client.close(); return; }
                pairingState = 'ready';
                reconnectAttempt = 0;
                clearTimeout(pairingTimeout);
                connected();
                return;
            }
            if (payload?.type === 'cancel' && typeof payload.id === 'string') {
                if (pending && pending.id === payload.id) {
                    const cancelledReq = pending;
                    cancelledReq.cancelled = true;
                    clearTimeout(cancelledReq.timer);
                    if (!cancelledReq.working) {
                        pending = null;
                        clearUnchangedDraft(cancelledReq);
                        connected();
                        sendSigned(client, { id: payload.id, cancelled: true });
                    }
                }
                return;
            }
            const modelExplicit = payload?.modelExplicit;
            const reasoningExplicit = payload?.reasoningExplicit;
            const rawMsgModel = payload?.model;
            const rawMsgReasoning = payload?.reasoning;
            if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string' || !payload.id || payload.id.length > 128) return;
            if (payload.type !== 'prompt' || typeof payload.prompt !== 'string' || !payload.prompt.trim() ||
                payload.prompt.length > 20000 ||
                typeof modelExplicit !== 'boolean' || typeof reasoningExplicit !== 'boolean' ||
                typeof rawMsgModel !== 'string' || !rawMsgModel.trim() || rawMsgModel.length > 64 || /[\x00-\x1f\x7f]/.test(rawMsgModel) ||
                typeof rawMsgReasoning !== 'string' || !VALID_REASONING.has(rawMsgReasoning.trim().toLowerCase())) {
                sendSigned(client, { id: payload.id, error: '任务参数或帧格式无效，已拒绝执行。' });
                return;
            }
            if (pending || !isChat()) {
                sendSigned(client, { id: payload.id, error: '当前会话正忙或未处于 Gemini 对话页。' });
                return;
            }
            const prefs = await storedPreferences();
            if (socket !== client || client.readyState !== WebSocket.OPEN) return;
            if (pending || !isChat() || pageUnloading) {
                sendSigned(client, { id: payload.id, error: '当前会话正忙或未处于 Gemini 对话页。' });
                return;
            }
            const model = modelExplicit ? rawMsgModel.trim() : prefs.model;
            const reasoning = reasoningExplicit ? rawMsgReasoning.trim().toLowerCase() : prefs.reasoning;
            const req = {
                id: payload.id,
                socket: client,
                prompt: payload.prompt,
                model,
                reasoning,
                reasoningExplicit,
                url: location.href,
                account: currentAccount(),
                accountSlot: accountSlot(location.href),
                hardDeadline: Date.now() + HARD_DEADLINE_MS,
                expiresAt: Date.now() + 120000,
                working: false,
                submitted: false,
                cancelled: false,
                autoSendRevoked: false
            };
            const dispatchAutomatically = prefs.autoSend;
            pending = req;
            if (dispatchAutomatically) {
                runRequest(req, true);
            } else {
                req.timer = setTimeout(() => finish(req, {error: '等待用户审阅超时。'}), 120000);
                show('审阅待发送内容 · Antigravity', '#764d00');
            }
        }
    }

    window.addEventListener('pagehide', () => {
        pageUnloading = true;
        cancelReconnect();
        if (socket) {
            try { socket.close(1000, 'Page unloading'); } catch {}
        }
    });

    window.addEventListener('pageshow', () => {
        pageUnloading = false;
        if (wantConnected && !socket && isChat()) {
            reconnectAttempt = 0;
            scheduleReconnect(true);
        }
    });

    setInterval(() => {
        if (socket && !pending && !isChat()) {
            try { socket.close(1000, 'Left chat'); } catch {}
        } else if (wantConnected && !pageUnloading && !socket && !reconnectTimer && isChat()) {
            scheduleReconnect(true);
        }
    }, 2000);

    const resumeReconnect = () => {
        if (!document.hidden && wantConnected && !pageUnloading && !socket && isChat()) {
            reconnectAttempt = 0;
            scheduleReconnect(true);
        }
    };
    document.addEventListener('visibilitychange', resumeReconnect);
    window.addEventListener('online', resumeReconnect);

    document.addEventListener('click', event => {
        if (event.isTrusted && pending?.working && event.composedPath().some(node => node?.matches?.(stopSelector))) {
            pending.stopped = true;
        }
    }, true);

    modeBtn.addEventListener('click', async event => {
        if (!event.isTrusted || modeBtn.disabled) return;
        modeBtn.disabled = true;
        try {
            const next = !autoSend;
            await chrome.storage.local.set({[STORAGE_KEY]: next});
            autoSend = next;
        } catch {
            autoSend = await storedAutoSend();
            modeBtn.title = '保存模式失败，请重新加载扩展后再试。';
        } finally {
            renderMode();
            modeBtn.disabled = false;
        }
    });

    status.addEventListener('click', event => {
        if (!event.isTrusted) return;
        if (pending) {
            runRequest(pending, false);
        } else if (socket || wantConnected) {
            wantConnected = false;
            cancelReconnect();
            if (socket) {
                const stale = socket;
                socket = null;
                idle();
                try { stale.close(1000, 'User disconnected'); } catch {}
            } else {
                idle();
            }
        } else {
            connect(true);
        }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && STORAGE_KEY in changes) {
            autoSend = changes[STORAGE_KEY].newValue === true;
            renderMode();
            if (!autoSend && pending?.skipReview && !pending.submitted) {
                pending.autoSendRevoked = true;
            }
        }
    });
    renderMode();
    storedAutoSend().then(mode => {
        autoSend = mode;
        renderMode();
        modeBtn.disabled = false;
    });
    idle();
})();
