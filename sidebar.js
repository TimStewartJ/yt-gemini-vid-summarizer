/**
 * Displays a message in the loading container
 * @param {string} message - The message to display
 * @param {boolean} isError - Whether this is an error message (default: false)
 */
function displayMessage(message, isError = false) {
    const loadingElement = document.getElementById('loading');
    const messageDiv = document.createElement('div');
    messageDiv.textContent = message;
    messageDiv.style.color = isError ? '#ff6b6b' : '#999';
    loadingElement.innerHTML = ''; // Clear existing content
    loadingElement.appendChild(messageDiv);
}

/**
 * Initializes the sidebar by requesting video URL and handling navigation
 */
function initializeSidebar() {
    const id = new URL(location.href).searchParams.get('request');
    browser.runtime.sendMessage({ action: "getSidebarTarget", id })
        .then(response => {
            if (response && response.url) {
                location.replace(response.url);
            } else {
                // Show message if no video URL is available
                displayMessage('Click the extension icon while on a YouTube video to get started.');
            }
        })
        .catch(error => {
            console.error('Error getting video URL:', error);
            displayMessage('Error loading. Please try again.', true);
        });
}

// Initialize sidebar when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeSidebar, { once: true });
} else {
    initializeSidebar();
}
