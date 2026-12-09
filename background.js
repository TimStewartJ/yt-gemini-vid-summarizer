const GEMINI_URL = "https://gemini.google.com/app";
const GEMINI_ORIGIN = new URL(GEMINI_URL).origin;
const pending = new Map();
const contextVideos = new Map();
let promptTemplate = window.EXTENSION_CONSTANTS.DEFAULT_PROMPT;

browser.storage.sync.get("promptTemplate").then(settings => {
  promptTemplate = settings.promptTemplate || window.EXTENSION_CONSTANTS.DEFAULT_PROMPT;
}).catch(console.error);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.promptTemplate) {
    promptTemplate = changes.promptTemplate.newValue || window.EXTENSION_CONSTANTS.DEFAULT_PROMPT;
  }
});

function forget(id) {
  clearTimeout(pending.get(id)?.timeout);
  pending.delete(id);
}

function notify(message) {
  return browser.notifications.create({
    type: "basic", iconUrl: "icons/icon-48.png", title: "YouTube Summarizer", message
  });
}

function summarize(videoUrl, tab) {
  for (const [id, request] of pending) {
    if (request.windowId === tab.windowId) forget(id);
  }
  const id = crypto.randomUUID();
  const panel = browser.runtime.getURL(`sidebar.html?request=${id}`);
  const target = new URL(GEMINI_URL);
  target.searchParams.set("yt_summary", id);
  pending.set(id, {
    windowId: tab.windowId, target: target.href, panel,
    prompt: promptTemplate.replaceAll("{videoUrl}", videoUrl),
    timeout: setTimeout(() => forget(id), 30000)
  });

  // An open sidebar is not reloaded by open(). Give each click its own panel,
  // and call open synchronously while Firefox still recognizes the user gesture.
  Promise.all([
    browser.sidebarAction.setPanel({windowId: tab.windowId, panel}),
    browser.sidebarAction.open()
  ]).catch(error => {
    forget(id);
    console.error("Could not open the summarizer sidebar:", error);
    notify("Could not open Gemini. Please choose Summarize with Gemini again.");
  });
}

browser.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.action === "getSidebarTarget") {
    const request = pending.get(message.id);
    respond({url: request && sender.url === request.panel ? request.target : null});
  } else if (message.action === "claimPrompt") {
    // The Gemini page opened by the sidebar takes its prompt exactly once.
    const request = pending.get(message.id);
    const fromGemini = !!sender.url && new URL(sender.url).origin === GEMINI_ORIGIN;
    if (request && fromGemini) forget(message.id);
    respond({prompt: request && fromGemini ? request.prompt : null});
  } else if (message.action === "setContextVideoUrl" && sender.tab) {
    const url = window.URLUtils.watchUrl(message.videoUrl);
    if (url) contextVideos.set(sender.tab.id, url);
    else contextVideos.delete(sender.tab.id);
  }
});

function updatePageAction(tab) {
  if (!(tab.id >= 0)) return; // Zen reports some internal tabs with id -1.
  if (window.URLUtils.watchUrl(tab.url)) browser.pageAction.show(tab.id);
  else browser.pageAction.hide(tab.id);
}
browser.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url) contextVideos.delete(id);
  if (change.url || change.status === "complete") updatePageAction(tab);
});
browser.tabs.onActivated.addListener(({tabId}) => {
  browser.tabs.get(tabId).then(updatePageAction).catch(console.error);
});
browser.tabs.onRemoved.addListener(id => contextVideos.delete(id));
browser.pageAction.onClicked.addListener(tab => {
  const url = window.URLUtils.watchUrl(tab.url);
  if (url) summarize(url, tab);
});

function createContextMenu() {
  browser.contextMenus.create({
    id: "summarize-video", title: "Summarize with Gemini", contexts: ["image", "link", "page"],
    documentUrlPatterns: ["*://*.youtube.com/*"]
  });
}
browser.runtime.onStartup.addListener(createContextMenu);
browser.runtime.onInstalled.addListener(createContextMenu);
browser.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "summarize-video" || !tab) return;
  const url = window.URLUtils.watchUrl(info.linkUrl) || contextVideos.get(tab.id) || window.URLUtils.watchUrl(tab.url);
  contextVideos.delete(tab.id);
  if (url) summarize(url, tab);
  else notify("Right-click a YouTube video link or thumbnail to summarize it.");
});
