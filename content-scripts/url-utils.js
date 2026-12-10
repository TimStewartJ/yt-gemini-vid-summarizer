/**
 * URL Utilities for YouTube Video Processing
 * Handles video ID extraction, URL construction, and video element detection
 */

/**
 * Extracts YouTube video ID from various URL formats
 * @param {string} url - The URL to extract video ID from
 * @returns {string|null} - The video ID or null if not found
 */
function extractVideoId(value) {
    if (!value) return null;
    let url;
    try { url = new URL(value); } catch { return null; }
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    let id;
    if (url.hostname === 'youtu.be') {
        id = url.pathname.slice(1);
    } else if (/(^|\.)youtube\.com$/.test(url.hostname)) {
        id = url.pathname === '/watch' ? url.searchParams.get('v')
            : url.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/]+)\/?$/)?.[1];
    }
    return /^[\w-]{11}$/.test(id || '') ? id : null;
}

/**
 * Constructs a full YouTube watch URL from a video ID
 * @param {string} videoId - The YouTube video ID
 * @returns {string} - The full YouTube watch URL
 */
function constructWatchUrl(videoId) {
    return `https://www.youtube.com/watch?v=${videoId}`;
}

function watchUrl(value) {
    const id = extractVideoId(value);
    return id ? constructWatchUrl(id) : null;
}

const CARD_SELECTOR = '[data-video-id], yt-lockup-view-model, ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer';

function cleanVideoTitle(title) {
    if (typeof title !== 'string') return null;
    const cleaned = title
        .replace(/^\(\d+\+?\)\s+/, '')
        .replace(/\s*-\s*YouTube$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned || /^youtube$/i.test(cleaned)) return null;
    if (/^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(cleaned)) return null;
    if (/^(?:live|shorts|now playing|upcoming)$/i.test(cleaned)) return null;
    return cleaned.length > 160 ? `${cleaned.slice(0, 159)}…` : cleaned;
}

function readTitleFromElement(el) {
    if (!el) return null;
    return cleanVideoTitle(el.getAttribute?.('title')) ||
        cleanVideoTitle(el.getAttribute?.('aria-label')) ||
        cleanVideoTitle(el.textContent);
}

/**
 * Finds the video URL and (when matched to that exact video) its title
 * from a right-clicked thumbnail, link, or YouTube card element.
 * @param {Element} element - The element that was right-clicked
 * @returns {{url: string|null, title: string|null}}
 */
function findVideoContextFromElement(element) {
    const link = element?.closest?.('a[href]');
    const card = element?.closest?.(CARD_SELECTOR);
    let url = link ? watchUrl(link.href) : null;

    if (!url && card) {
        const id = card.dataset?.videoId;
        if (id && /^[\w-]{11}$/.test(id)) {
            url = constructWatchUrl(id);
        } else {
            for (const anchor of card.querySelectorAll('a[href]')) {
                const candidate = watchUrl(anchor.href);
                if (candidate) {
                    url = candidate;
                    break;
                }
            }
        }
    }

    if (!url) return { url: null, title: null };

    const targetId = extractVideoId(url);
    let title = null;

    if (card) {
        for (const el of card.querySelectorAll('#video-title, a#video-title-link, h3 a[href], h3')) {
            const anchor = el.matches?.('a[href]') ? el : el.querySelector?.('a[href]');
            if (anchor && extractVideoId(anchor.href) && extractVideoId(anchor.href) !== targetId) {
                continue;
            }
            const candidate = readTitleFromElement(el);
            if (candidate) {
                title = candidate;
                break;
            }
        }
    }

    if (!title && link) {
        title = readTitleFromElement(link);
    }

    return { url, title };
}

/**
 * Finds the video URL from a thumbnail element or its parents
 * @param {Element} element - The element that was right-clicked
 * @returns {string|null} - The video URL or null if not found
 */
function findVideoUrlFromElement(element) {
    return findVideoContextFromElement(element).url;
}

const URLUtils = {
    extractVideoId,
    constructWatchUrl,
    watchUrl,
    cleanVideoTitle,
    findVideoUrlFromElement,
    findVideoContextFromElement
};

// Make functions available globally for use by other content scripts and Node tests
if (typeof module !== 'undefined' && module.exports) {
    module.exports = URLUtils;
} else if (typeof window !== 'undefined') {
    window.URLUtils = URLUtils;
}
