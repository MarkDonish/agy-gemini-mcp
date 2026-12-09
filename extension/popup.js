// SPDX-License-Identifier: GPL-3.0-or-later
(() => {
    'use strict';

    const AUTO_SEND_KEY = 'agyBridgeAutoSend';
    const AUTO_CONNECT_KEY = 'agyBridgeAutoConnect';
    const MODEL_KEY = 'agyBridgeDefaultModel';
    const REASONING_KEY = 'agyBridgeDefaultReasoning';

    const DEFAULT_MODEL = 'Gemini 4 Neon';
    const DEFAULT_REASONING = 'xhigh';
    const VALID_MODELS = new Set(['Gemini 4 Neon', '4 Hydrogen', 'Auto', '4 Carbon', 'current']);
    const VALID_REASONING = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'current']);

    const modelRadios = [...document.querySelectorAll('input[name="model"]')];
    const reasoningRadios = [...document.querySelectorAll('input[name="reasoning"]')];
    const keepCurrentReasoning = document.getElementById('keepCurrentReasoning');
    const autoConnectToggle = document.getElementById('autoConnectToggle');
    const autoSendToggle = document.getElementById('autoSendToggle');
    const activeSummary = document.getElementById('activeSummary');
    const reasoningNote = document.getElementById('reasoningNote');
    const saveState = document.getElementById('saveState');
    const resetBtn = document.getElementById('resetBtn');

    let busy = false;
    let state = {
        model: DEFAULT_MODEL,
        reasoning: DEFAULT_REASONING,
        lastActiveReasoning: DEFAULT_REASONING,
        autoConnect: true,
        autoSend: false
    };

    function normalizeReasoning(value) {
        const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
        if (v === 'max') return 'xhigh';
        return VALID_REASONING.has(v) ? v : DEFAULT_REASONING;
    }

    function normalizeModel(value) {
        const v = typeof value === 'string' ? value.trim() : '';
        return VALID_MODELS.has(v) ? v : DEFAULT_MODEL;
    }

    function shortModel(model) {
        if (model === 'Gemini 4 Neon') return 'Neon';
        if (model === '4 Hydrogen') return 'Hydrogen';
        if (model === '4 Carbon') return 'Carbon';
        if (model === 'current') return '当前模型';
        return model;
    }

    function shortReasoning(reasoning) {
        if (reasoning === 'xhigh' || reasoning === 'max') return 'xHigh';
        if (reasoning === 'high') return 'High';
        if (reasoning === 'medium') return 'Medium';
        if (reasoning === 'low') return 'Low';
        if (reasoning === 'current') return '当前档';
        return reasoning;
    }

    function render() {
        const isCurrentReasoning = state.reasoning === 'current';
        const isAutoModel = state.model === 'Auto';

        for (const radio of modelRadios) {
            radio.checked = radio.value === state.model;
            radio.disabled = busy;
        }
        keepCurrentReasoning.checked = isCurrentReasoning;
        keepCurrentReasoning.disabled = busy || isAutoModel;

        for (const radio of reasoningRadios) {
            radio.checked = !isCurrentReasoning && radio.value === state.reasoning;
            radio.disabled = busy || isCurrentReasoning || isAutoModel;
        }

        autoConnectToggle.checked = state.autoConnect;
        autoConnectToggle.disabled = busy;
        autoSendToggle.checked = state.autoSend;
        autoSendToggle.disabled = busy;
        resetBtn.disabled = busy;

        if (isAutoModel) {
            activeSummary.textContent = 'Auto';
            reasoningNote.textContent = 'Auto 模式由 Gemini 自行调度，不单独设置 Thinking level。';
        } else if (isCurrentReasoning) {
            activeSummary.textContent = shortModel(state.model) + ' · 当前档';
            reasoningNote.textContent = '保持网页中当前已选的 Thinking level，不自动修改。';
        } else if (state.reasoning === 'xhigh') {
            activeSummary.textContent = shortModel(state.model) + ' · xHigh';
            reasoningNote.textContent = 'xHigh 自动选择账号 Thinking level 中可用的最高档位（当前为 High · Extra thorough）。';
        } else {
            activeSummary.textContent = shortModel(state.model) + ' · ' + shortReasoning(state.reasoning);
            reasoningNote.textContent = '每次 /gemini 未显式指定推理强度时，自动切换到 ' + shortReasoning(state.reasoning) + ' 档。';
        }
    }

    async function readDurableState() {
        const stored = await chrome.storage.local.get([AUTO_SEND_KEY, AUTO_CONNECT_KEY, MODEL_KEY, REASONING_KEY]);
        state.model = normalizeModel(stored[MODEL_KEY]);
        state.reasoning = normalizeReasoning(stored[REASONING_KEY]);
        if (state.reasoning !== 'current') state.lastActiveReasoning = state.reasoning;
        state.autoConnect = stored[AUTO_CONNECT_KEY] !== false;
        state.autoSend = stored[AUTO_SEND_KEY] === true;
    }

    async function persist(patch, nextState, label = '已保存') {
        if (busy) return;
        busy = true;
        saveState.textContent = '正在保存…';
        render();
        try {
            await chrome.storage.local.set(patch);
            Object.assign(state, nextState);
            if (state.reasoning !== 'current') state.lastActiveReasoning = state.reasoning;
            saveState.textContent = label + ' · ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        } catch {
            try { await readDurableState(); } catch {}
            saveState.textContent = '保存失败，已恢复已保存状态';
        } finally {
            busy = false;
            render();
        }
    }

    async function load() {
        try {
            await readDurableState();
            saveState.textContent = '配置实时生效';
        } catch {
            saveState.textContent = '读取配置失败，使用默认值';
        }
        render();
    }

    for (const radio of modelRadios) {
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            const model = normalizeModel(radio.value);
            persist({ [MODEL_KEY]: model }, { model }, '已更新默认模型');
        });
    }

    for (const radio of reasoningRadios) {
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            const reasoning = normalizeReasoning(radio.value);
            persist({ [REASONING_KEY]: reasoning }, { reasoning }, '已更新推理强度');
        });
    }

    keepCurrentReasoning.addEventListener('change', () => {
        const reasoning = keepCurrentReasoning.checked ? 'current' : (state.lastActiveReasoning || DEFAULT_REASONING);
        persist({ [REASONING_KEY]: reasoning }, { reasoning }, '已更新推理强度');
    });

    autoConnectToggle.addEventListener('change', () => {
        const autoConnect = autoConnectToggle.checked;
        persist({ [AUTO_CONNECT_KEY]: autoConnect }, { autoConnect }, autoConnect ? '已开启自动连接' : '已关闭自动连接');
    });

    autoSendToggle.addEventListener('change', () => {
        const autoSend = autoSendToggle.checked;
        persist({ [AUTO_SEND_KEY]: autoSend }, { autoSend }, autoSend ? '已开启自动发送' : '已切回审阅模式');
    });

    resetBtn.addEventListener('click', () => {
        persist(
            { [MODEL_KEY]: DEFAULT_MODEL, [REASONING_KEY]: DEFAULT_REASONING },
            { model: DEFAULT_MODEL, reasoning: DEFAULT_REASONING },
            '已恢复默认 (Neon · xHigh)'
        );
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || busy) return;
        let touched = false;
        if (AUTO_CONNECT_KEY in changes) {
            state.autoConnect = changes[AUTO_CONNECT_KEY].newValue !== false;
            touched = true;
        }
        if (AUTO_SEND_KEY in changes) {
            state.autoSend = changes[AUTO_SEND_KEY].newValue === true;
            touched = true;
        }
        if (MODEL_KEY in changes) {
            state.model = normalizeModel(changes[MODEL_KEY].newValue);
            touched = true;
        }
        if (REASONING_KEY in changes) {
            state.reasoning = normalizeReasoning(changes[REASONING_KEY].newValue);
            if (state.reasoning !== 'current') state.lastActiveReasoning = state.reasoning;
            touched = true;
        }
        if (touched) render();
    });

    load();
})();
