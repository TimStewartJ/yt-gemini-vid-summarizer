/**
 * Content script for detecting right-clicks on YouTube video thumbnails
 * and extracting video URLs and titles for the context menu functionality.
 */

document.addEventListener('contextmenu', event => {
    const context = window.URLUtils.findVideoContextFromElement(event.target);
    browser.runtime.sendMessage({
        action: 'setContextVideo',
        videoUrl: context.url,
        videoTitle: context.title
    }).catch(console.error);
}, true);
