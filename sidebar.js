const SVG_NS = 'http://www.w3.org/2000/svg';

function showView(activeId) {
    for (const id of ['selectorView', 'loadingView', 'messageView']) {
        const el = document.getElementById(id);
        if (el) el.hidden = id !== activeId;
    }
}

function showLoading(title, detail = '') {
    document.getElementById('loadingTitle').textContent = title;
    const detailEl = document.getElementById('loadingDetail');
    detailEl.textContent = detail;
    detailEl.hidden = !detail;
    showView('loadingView');
}

function showMessage(title, detail, isError = false) {
    const titleEl = document.getElementById('messageTitle');
    titleEl.textContent = title;
    titleEl.className = isError ? 'status-title is-error' : 'status-title';
    document.getElementById('messageDetail').textContent = detail;
    showView('messageView');
}

function showInlineError(message) {
    const el = document.getElementById('inlineError');
    el.textContent = message;
    el.hidden = !message;
}

function createDepthIcon(bars) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');

    const rows = [
        { y: 3, width: 10 },
        { y: 7, width: 12 },
        { y: 11, width: 12 }
    ];

    rows.forEach((row, index) => {
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', '2');
        rect.setAttribute('y', String(row.y));
        rect.setAttribute('width', String(index < bars ? row.width : 8));
        rect.setAttribute('height', '2');
        rect.setAttribute('rx', '1');
        rect.setAttribute('fill', index < bars ? 'currentColor' : 'var(--bar-track)');
        svg.appendChild(rect);
    });

    return svg;
}

function createChevronIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('level-chevron');

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M6 3.5 10.5 8 6 12.5');
    svg.appendChild(path);
    return svg;
}

function formatCompactUrl(videoUrl, videoId) {
    if (videoId) return `youtube.com/watch?v=${videoId}`;
    return videoUrl.replace(/^https?:\/\/(www\.)?/, '');
}

function renderSelector(request) {
    const titleEl = document.getElementById('videoTitle');
    const urlEl = document.getElementById('videoUrl');
    const listEl = document.getElementById('levelList');

    titleEl.textContent = request.videoTitle || 'YouTube video';
    urlEl.textContent = formatCompactUrl(request.videoUrl, request.videoId);
    urlEl.title = request.videoUrl;
    showInlineError('');

    let submitting = false;
    const buttons = [];

    async function handleChoose(level) {
        if (submitting) return;
        submitting = true;
        showInlineError('');
        buttons.forEach(btn => { btn.disabled = true; });
        showLoading('Opening Gemini…', `Preparing ${level.label.toLowerCase()} summary`);

        try {
            const reply = await browser.runtime.sendMessage({
                action: 'selectDetailLevel',
                id: request.id,
                level: level.id
            });
            if (reply && reply.url) {
                location.replace(reply.url);
                return;
            }
            if (reply && reply.error === 'expired') {
                showMessage(
                    'Selection expired',
                    'Click Summarize with Gemini on the video again to start a fresh request.'
                );
                return;
            }
            throw new Error(reply?.error || 'Could not start summary');
        } catch (error) {
            console.error('Error sending detail selection:', error);
            submitting = false;
            buttons.forEach(btn => { btn.disabled = false; });
            showView('selectorView');
            showInlineError('Could not open Gemini. Please try again.');
        }
    }

    listEl.replaceChildren();
    let defaultButton = null;

    for (const level of request.levels) {
        const isDefault = level.id === request.defaultLevel;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = isDefault ? 'level-option is-default' : 'level-option';
        button.dataset.level = level.id;

        const iconWrap = document.createElement('span');
        iconWrap.className = 'depth-icon';
        iconWrap.appendChild(createDepthIcon(level.bars));

        const body = document.createElement('span');
        body.className = 'level-body';

        const top = document.createElement('span');
        top.className = 'level-top';

        const name = document.createElement('span');
        name.className = 'level-name';
        name.textContent = level.label;
        top.appendChild(name);

        if (isDefault) {
            const tag = document.createElement('span');
            tag.className = 'level-tag';
            tag.textContent = 'Last used';
            top.appendChild(tag);
        }

        const summary = document.createElement('span');
        summary.className = 'level-summary';
        summary.textContent = level.isCustom ? 'Custom prompt' : level.summary;

        body.appendChild(top);
        body.appendChild(summary);

        button.appendChild(iconWrap);
        button.appendChild(body);
        button.appendChild(createChevronIcon());

        button.addEventListener('click', () => handleChoose(level));
        buttons.push(button);
        listEl.appendChild(button);
        if (isDefault) defaultButton = button;
    }

    listEl.onkeydown = event => {
        const index = buttons.indexOf(document.activeElement);
        if (index === -1) return;
        let next = -1;
        if (event.key === 'ArrowDown') next = (index + 1) % buttons.length;
        else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = buttons.length - 1;
        if (next !== -1) {
            event.preventDefault();
            buttons[next].focus();
        }
    };

    showView('selectorView');
    if (defaultButton) defaultButton.focus();
}

function initializeSidebar() {
    const optionsButton = document.getElementById('openOptions');
    if (optionsButton) {
        optionsButton.addEventListener('click', () => {
            browser.runtime.openOptionsPage().catch(console.error);
        });
    }

    const id = new URL(location.href).searchParams.get('request');
    if (!id) {
        showMessage(
            'Ready to summarize',
            'Open a YouTube video and click the address-bar icon, or right-click any video thumbnail.'
        );
        return;
    }

    showLoading('Loading video…');
    browser.runtime.sendMessage({ action: 'getSidebarRequest', id })
        .then(response => {
            if (response && response.status === 'ready') {
                renderSelector(response);
            } else {
                showMessage(
                    'Ready to summarize',
                    'Open a YouTube video and click the address-bar icon, or right-click any video thumbnail.'
                );
            }
        })
        .catch(error => {
            console.error('Error loading sidebar request:', error);
            showMessage('Could not load', 'Close this panel and click Summarize with Gemini again.', true);
        });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeSidebar, { once: true });
} else {
    initializeSidebar();
}
