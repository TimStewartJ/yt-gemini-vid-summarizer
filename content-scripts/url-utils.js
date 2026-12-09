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

/**
 * Finds the video URL from a thumbnail element or its parents
 * @param {Element} element - The element that was right-clicked
 * @returns {string|null} - The video URL or null if not found
 */
function findVideoUrlFromElement(element) {
    const link = element?.closest?.('a[href]');
    if (link) return watchUrl(link.href);
    const item = element?.closest?.('[data-video-id], yt-lockup-view-model, ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer');
    if (!item) return null;
    const id = item.dataset.videoId;
    if (id && /^[\w-]{11}$/.test(id)) return constructWatchUrl(id);
    for (const anchor of item.querySelectorAll('a[href]')) {
        const url = watchUrl(anchor.href);
        if (url) return url;
    }
    return null;
}

// Make functions available globally for use by other content scripts
if (typeof window !== 'undefined') {
    window.URLUtils = {
        watchUrl,
        findVideoUrlFromElement
    };
}
