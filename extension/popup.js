// SPDX-License-Identifier: GPL-3.0-or-later
(() => {
    'use strict';

    const AUTO_SEND_KEY = 'agyBridgeAutoSend';
    const MODEL_KEY = 'agyBridgeDefaultModel';
    const REASONING_KEY = 'agyBridgeDefaultReasoning';

    const DEFAULT_MODEL = 'Gemini 4 Neon';
    const DEFAULT_REASONING = 'xhigh';
    const VALID_MODELS = new Set(['Gemini 4 Neon', '4 Hydrogen', 'Auto', '4 Carbon', 'current']);
    const VALID_REASONING = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'current']);

    const modelRadios = [...document.querySelectorAll('input[name="model"]')];
    const segButtons = [...document.querySelectorAll('#reasoningGroup .seg-btn')];
    const keepCurrentReasoning = document.getElementById('keepCurrentReasoning');
    const autoSendToggle = document.getElementById('autoSendToggle');
    const activeSummary = document.getElementById('activeSummary');
    const reasoningNote = document.getElementById('reasoningNote');
    const saveState = document.getElementById('saveState');
    const resetBtn = document.getElementById('resetBtn');

    let state = {
        model: DEFAULT_MODEL,
        reasoning: DEFAULT_REASONING,
        lastActiveReasoning: DEFAULT_REASONING,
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
        for (const radio of modelRadios) {
            radio.checked = radio.value === state.model;
        }
        const isCurrentReasoning = state.reasoning === 'current';
        const isAutoModel = state.model === 'Auto';
        keepCurrentReasoning.checked = isCurrentReasoning;
        keepCurrentReasoning.disabled = isAutoModel;

        for (const btn of segButtons) {
            const selected = !isCurrentReasoning && btn.dataset.value === state.reasoning;
            btn.setAttribute('aria-checked', selected ? 'true' : 'false');
            btn.disabled = isCurrentReasoning || isAutoModel;
        }

        autoSendToggle.checked = state.autoSend;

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

    async function persist(patch, label = '已保存') {
        try {
            await chrome.storage.local.set(patch);
            saveState.textContent = label + ' · ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        } catch {
            saveState.textContent = '保存失败，请重新加载扩展';
        }
    }

    async function load() {
        try {
            const stored = await chrome.storage.local.get([AUTO_SEND_KEY, MODEL_KEY, REASONING_KEY]);
            state.model = normalizeModel(stored[MODEL_KEY]);
            state.reasoning = normalizeReasoning(stored[REASONING_KEY]);
            if (state.reasoning !== 'current') state.lastActiveReasoning = state.reasoning;
            state.autoSend = stored[AUTO_SEND_KEY] === true;
            saveState.textContent = '配置实时生效';
        } catch {
            saveState.textContent = '读取配置失败，使用默认值';
        }
        render();
    }

    for (const radio of modelRadios) {
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            state.model = normalizeModel(radio.value);
            render();
            persist({ [MODEL_KEY]: state.model }, '已更新默认模型');
        });
    }

    for (const btn of segButtons) {
        btn.addEventListener('click', () => {
            if (btn.disabled) return;
            state.reasoning = normalizeReasoning(btn.dataset.value);
            state.lastActiveReasoning = state.reasoning;
            render();
            persist({ [REASONING_KEY]: state.reasoning }, '已更新推理强度');
        });
    }

    keepCurrentReasoning.addEventListener('change', () => {
        if (keepCurrentReasoning.checked) {
            state.reasoning = 'current';
        } else {
            state.reasoning = state.lastActiveReasoning || DEFAULT_REASONING;
        }
        render();
        persist({ [REASONING_KEY]: state.reasoning }, '已更新推理强度');
    });

    autoSendToggle.addEventListener('change', () => {
        state.autoSend = autoSendToggle.checked;
        render();
        persist({ [AUTO_SEND_KEY]: state.autoSend }, state.autoSend ? '已开启自动发送' : '已切回审阅模式');
    });

    resetBtn.addEventListener('click', () => {
        state.model = DEFAULT_MODEL;
        state.reasoning = DEFAULT_REASONING;
        state.lastActiveReasoning = DEFAULT_REASONING;
        render();
        persist({ [MODEL_KEY]: DEFAULT_MODEL, [REASONING_KEY]: DEFAULT_REASONING }, '已恢复默认 (Neon · xHigh)');
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        let touched = false;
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
