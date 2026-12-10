const C = window.EXTENSION_CONSTANTS;
const SVG_NS = 'http://www.w3.org/2000/svg';

let activeLevel = C.DEFAULT_DETAIL_LEVEL;
let savedSettings = {};
let drafts = {};
let statusTimer = null;
let resetAllConfirmTimer = null;
let awaitingResetAllConfirm = false;

function showStatus(message, isError = false) {
    const el = document.getElementById('statusMessage');
    clearTimeout(statusTimer);
    el.textContent = message;
    el.className = `status-message ${isError ? 'status-error' : 'status-success'}`;
    el.hidden = false;
    statusTimer = setTimeout(() => {
        el.hidden = true;
    }, 4000);
}

function createTabDepthIcon(bars) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');

    [3, 7, 11].forEach((y, index) => {
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', '2');
        rect.setAttribute('y', String(y));
        rect.setAttribute('width', String(index < bars ? (index === 0 ? 10 : 12) : 8));
        rect.setAttribute('height', '2');
        rect.setAttribute('rx', '1');
        rect.setAttribute('fill', index < bars ? 'currentColor' : 'var(--bar-track)');
        svg.appendChild(rect);
    });
    return svg;
}

function hasUnsavedDraft(level) {
    const saved = C.getEffectivePrompt(level, savedSettings);
    return (drafts[level] ?? saved).trim() !== saved.trim();
}

function renderTabs() {
    const container = document.getElementById('levelTabs');
    container.replaceChildren();

    for (const level of C.DETAIL_LEVELS) {
        const meta = C.DETAIL_LEVEL_META[level];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tab-button';
        btn.setAttribute('role', 'tab');
        btn.dataset.level = level;
        btn.setAttribute('aria-selected', String(level === activeLevel));

        btn.appendChild(createTabDepthIcon(meta.bars));

        const label = document.createElement('span');
        label.textContent = meta.label;
        btn.appendChild(label);

        if (C.isCustomPrompt(level, savedSettings) || hasUnsavedDraft(level)) {
            const dot = document.createElement('span');
            dot.className = 'tab-dot';
            dot.title = hasUnsavedDraft(level) ? 'Unsaved changes' : 'Customized';
            btn.appendChild(dot);
        }

        btn.addEventListener('click', () => selectTab(level));
        container.appendChild(btn);
    }
}

function renderEditor() {
    const meta = C.DETAIL_LEVEL_META[activeLevel];
    const textarea = document.getElementById('promptTemplate');
    const label = document.getElementById('editorLabel');
    const badge = document.getElementById('editorBadge');
    const applyLegacyBtn = document.getElementById('applyLegacyButton');

    label.textContent = `${meta.label} prompt`;
    textarea.value = drafts[activeLevel] ?? C.getEffectivePrompt(activeLevel, savedSettings);
    textarea.dataset.level = activeLevel;

    if (hasUnsavedDraft(activeLevel)) {
        badge.textContent = 'Unsaved changes';
    } else if (C.isCustomPrompt(activeLevel, savedSettings)) {
        badge.textContent = 'Custom prompt';
    } else {
        badge.textContent = 'Default prompt';
    }

    if (applyLegacyBtn) {
        applyLegacyBtn.textContent = `Load into ${meta.label}`;
    }

    renderTabs();
}

function renderLegacyBanner() {
    const banner = document.getElementById('legacyBanner');
    const legacy = C.getRecoverableLegacyPrompt(savedSettings);
    banner.hidden = !legacy;
}

function selectTab(level) {
    if (!C.isDetailLevel(level) || level === activeLevel) return;
    drafts[activeLevel] = document.getElementById('promptTemplate').value;
    activeLevel = level;
    renderEditor();
}

function cancelResetAllConfirm() {
    clearTimeout(resetAllConfirmTimer);
    awaitingResetAllConfirm = false;
    const btn = document.getElementById('resetAllButton');
    btn.textContent = 'Reset all';
    btn.classList.remove('btn-danger');
}

async function loadSettings() {
    try {
        savedSettings = await browser.storage.sync.get(C.ALL_SYNC_KEYS);
    } catch (error) {
        console.error('Error loading settings:', error);
        savedSettings = {};
        showStatus('Could not load saved settings. Showing default prompts.', true);
    }

    drafts = {};
    for (const level of C.DETAIL_LEVELS) {
        drafts[level] = C.getEffectivePrompt(level, savedSettings);
    }
    activeLevel = C.normalizeDetailLevel(savedSettings[C.STORAGE_KEYS.LAST_DETAIL_LEVEL]);
    renderLegacyBanner();
    renderEditor();
}

async function saveSettings() {
    cancelResetAllConfirm();
    drafts[activeLevel] = document.getElementById('promptTemplate').value;

    const toSet = {};
    const toRemove = [];

    for (const level of C.DETAIL_LEVELS) {
        const key = C.getPromptStorageKey(level);
        const raw = (drafts[level] ?? '').trim();
        const effective = raw || C.DEFAULT_PROMPTS[level];

        if (!effective.includes('{videoUrl}')) {
            activeLevel = level;
            renderEditor();
            showStatus(
                `${C.DETAIL_LEVEL_META[level].label} prompt must include {videoUrl} so Gemini receives the video link.`,
                true
            );
            return;
        }

        drafts[level] = effective;
        if (effective === C.DEFAULT_PROMPTS[level]) {
            toRemove.push(key);
        } else {
            toSet[key] = effective;
        }
    }

    try {
        if (Object.keys(toSet).length > 0) {
            await browser.storage.sync.set(toSet);
        }
        if (toRemove.length > 0) {
            await browser.storage.sync.remove(toRemove);
        }
        for (const key of toRemove) delete savedSettings[key];
        Object.assign(savedSettings, toSet);
        renderEditor();
        showStatus('Settings saved.');
    } catch (error) {
        console.error('Error saving settings:', error);
        showStatus('Could not save settings. Please try again.', true);
    }
}

async function resetCurrentLevel() {
    cancelResetAllConfirm();
    const key = C.getPromptStorageKey(activeLevel);
    const defaultText = C.DEFAULT_PROMPTS[activeLevel];
    drafts[activeLevel] = defaultText;

    try {
        await browser.storage.sync.remove(key);
        delete savedSettings[key];
        renderEditor();
        showStatus(`${C.DETAIL_LEVEL_META[activeLevel].label} prompt reset to default.`);
    } catch (error) {
        console.error('Error resetting prompt:', error);
        showStatus('Could not reset prompt. Please try again.', true);
    }
}

async function resetAllLevels() {
    const btn = document.getElementById('resetAllButton');
    if (!awaitingResetAllConfirm) {
        awaitingResetAllConfirm = true;
        btn.textContent = 'Confirm reset all?';
        btn.classList.add('btn-danger');
        clearTimeout(resetAllConfirmTimer);
        resetAllConfirmTimer = setTimeout(cancelResetAllConfirm, 5000);
        return;
    }

    cancelResetAllConfirm();
    const keys = C.DETAIL_LEVELS.map(C.getPromptStorageKey);
    try {
        await browser.storage.sync.remove(keys);
        for (const level of C.DETAIL_LEVELS) {
            delete savedSettings[C.getPromptStorageKey(level)];
            drafts[level] = C.DEFAULT_PROMPTS[level];
        }
        renderEditor();
        showStatus('All prompts reset to default.');
    } catch (error) {
        console.error('Error resetting all prompts:', error);
        showStatus('Could not reset prompts. Please try again.', true);
    }
}

function applyLegacyPrompt() {
    const legacy = C.getRecoverableLegacyPrompt(savedSettings);
    if (!legacy) return;
    drafts[activeLevel] = legacy;
    renderEditor();
    showStatus(`Loaded earlier custom prompt into ${C.DETAIL_LEVEL_META[activeLevel].label}. Click Save changes to keep it.`);
}

async function dismissLegacyPrompt() {
    try {
        await browser.storage.sync.set({ [C.STORAGE_KEYS.LEGACY_DISMISSED]: true });
        savedSettings[C.STORAGE_KEYS.LEGACY_DISMISSED] = true;
        renderLegacyBanner();
    } catch (error) {
        console.error('Error dismissing legacy notice:', error);
    }
}

let initialized = false;
function initializeOptions() {
    if (initialized) return;
    initialized = true;

    loadSettings();

    document.getElementById('promptTemplate').addEventListener('input', event => {
        drafts[activeLevel] = event.target.value;
        const badge = document.getElementById('editorBadge');
        badge.textContent = hasUnsavedDraft(activeLevel) ? 'Unsaved changes' :
            (C.isCustomPrompt(activeLevel, savedSettings) ? 'Custom prompt' : 'Default prompt');
        renderTabs();
    });

    document.getElementById('saveButton').addEventListener('click', saveSettings);
    document.getElementById('resetLevelButton').addEventListener('click', resetCurrentLevel);
    document.getElementById('resetAllButton').addEventListener('click', resetAllLevels);
    document.getElementById('applyLegacyButton').addEventListener('click', applyLegacyPrompt);
    document.getElementById('dismissLegacyButton').addEventListener('click', dismissLegacyPrompt);

    document.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            saveSettings();
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeOptions, { once: true });
} else {
    initializeOptions();
}
