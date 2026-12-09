/**
 * Content script for detecting right-clicks on YouTube video thumbnails
 * and extracting video URLs for the context menu functionality
 * 
 * This file serves as the main entry point and coordinates the various modules:
 * - URL utilities for video ID extraction and URL handling
 */

document.addEventListener('contextmenu', event => {
    browser.runtime.sendMessage({
        action: 'setContextVideoUrl',
        videoUrl: window.URLUtils.findVideoUrlFromElement(event.target)
    }).catch(console.error);
}, true);
