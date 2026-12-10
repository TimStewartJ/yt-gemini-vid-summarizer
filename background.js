const DEFAULT_GEMINI_URL = "https://gemini.google.com/app";
const SELECTION_TIMEOUT_MS = 15 * 60 * 1000;
const CLAIM_TIMEOUT_MS = 60 * 1000;

function createBackgroundController({
  browserApi,
  constants,
  urlUtils,
  geminiUrl = DEFAULT_GEMINI_URL,
  randomUUID = () => crypto.randomUUID(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id)
}) {
  const geminiOrigin = new URL(geminiUrl).origin;
  const pending = new Map();
  const contextVideos = new Map();
  const windowGenerations = new Map();
  let settingsCache = {};

  const storageReady = browserApi.storage.sync.get(constants.ALL_SYNC_KEYS)
    .then(settings => {
      settingsCache = { ...settings };
      return settingsCache;
    })
    .catch(error => {
      console.error("Could not load summarizer settings:", error);
      return settingsCache;
    });

  browserApi.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const [key, change] of Object.entries(changes)) {
      if (!constants.ALL_SYNC_KEYS.includes(key)) continue;
      if (Object.prototype.hasOwnProperty.call(change, "newValue")) {
        settingsCache[key] = change.newValue;
      } else {
        delete settingsCache[key];
      }
    }
  });

  function forget(id) {
    const request = pending.get(id);
    if (!request) return;
    clearTimer(request.timeout);
    pending.delete(id);
  }

  function notify(message) {
    return browserApi.notifications.create({
      type: "basic",
      iconUrl: "icons/icon-48.png",
      title: "YouTube Summarizer",
      message
    });
  }

  function startSelection(videoUrl, tab, videoTitle = null) {
    const generation = (windowGenerations.get(tab.windowId) || 0) + 1;
    windowGenerations.set(tab.windowId, generation);

    for (const [existingId, request] of pending) {
      if (request.windowId === tab.windowId) forget(existingId);
    }

    const id = randomUUID();
    const panel = browserApi.runtime.getURL(`sidebar.html?request=${id}`);
    pending.set(id, {
      id,
      windowId: tab.windowId,
      generation,
      panel,
      videoUrl,
      videoTitle: urlUtils.cleanVideoTitle(videoTitle),
      phase: "awaiting_selection",
      timeout: setTimer(() => forget(id), SELECTION_TIMEOUT_MS)
    });

    // An open sidebar is not reloaded by open(). Give each click its own panel,
    // and call open synchronously while Firefox still recognizes the user gesture.
    Promise.all([
      browserApi.sidebarAction.setPanel({ windowId: tab.windowId, panel }),
      browserApi.sidebarAction.open()
    ]).catch(error => {
      forget(id);
      console.error("Could not open the summarizer sidebar:", error);
      notify("Could not open Gemini. Please choose Summarize with Gemini again.");
    });

    return id;
  }

  function isFromGemini(senderUrl) {
    if (!senderUrl) return false;
    try {
      return new URL(senderUrl).origin === geminiOrigin;
    } catch {
      return false;
    }
  }

  async function handleGetSidebarRequest(message, sender) {
    await storageReady;
    const request = pending.get(message.id);
    if (!request || sender.url !== request.panel || request.phase !== "awaiting_selection") {
      return { status: "none" };
    }
    return {
      status: "ready",
      id: request.id,
      videoUrl: request.videoUrl,
      videoId: urlUtils.extractVideoId(request.videoUrl),
      videoTitle: request.videoTitle,
      defaultLevel: constants.normalizeDetailLevel(settingsCache[constants.STORAGE_KEYS.LAST_DETAIL_LEVEL]),
      levels: constants.DETAIL_LEVELS.map(levelId => ({
        ...constants.DETAIL_LEVEL_META[levelId],
        isCustom: constants.isCustomPrompt(levelId, settingsCache)
      }))
    };
  }

  async function handleSelectDetailLevel(message, sender) {
    if (!constants.isDetailLevel(message.level)) {
      return { error: "invalid_level" };
    }
    await storageReady;
    const request = pending.get(message.id);
    if (
      !request ||
      sender.url !== request.panel ||
      request.phase !== "awaiting_selection" ||
      windowGenerations.get(request.windowId) !== request.generation
    ) {
      return { error: "expired" };
    }

    const prompt = constants.buildPrompt(message.level, request.videoUrl, settingsCache);
    const target = new URL(geminiUrl);
    target.searchParams.set("yt_summary", request.id);

    clearTimer(request.timeout);
    request.phase = "ready_to_claim";
    request.level = message.level;
    request.prompt = prompt;
    request.target = target.href;
    request.timeout = setTimer(() => forget(request.id), CLAIM_TIMEOUT_MS);

    settingsCache[constants.STORAGE_KEYS.LAST_DETAIL_LEVEL] = message.level;
    browserApi.storage.sync.set({
      [constants.STORAGE_KEYS.LAST_DETAIL_LEVEL]: message.level
    }).catch(console.error);

    return { url: request.target, level: message.level };
  }

  function handleMessage(message, sender) {
    if (!message || typeof message.action !== "string") return undefined;

    if (message.action === "getSidebarRequest") {
      return handleGetSidebarRequest(message, sender);
    }
    if (message.action === "selectDetailLevel") {
      return handleSelectDetailLevel(message, sender);
    }
    if (message.action === "checkPendingPrompt") {
      const request = pending.get(message.id);
      const valid = Boolean(request && request.phase === "ready_to_claim" && isFromGemini(sender.url));
      return Promise.resolve({ valid });
    }
    if (message.action === "claimPrompt") {
      // The Gemini page opened by the sidebar takes its prompt exactly once.
      const request = pending.get(message.id);
      const valid = Boolean(request && request.phase === "ready_to_claim" && isFromGemini(sender.url));
      const prompt = valid ? request.prompt : null;
      if (valid) forget(message.id);
      return Promise.resolve({ prompt });
    }
    if ((message.action === "setContextVideo" || message.action === "setContextVideoUrl") && sender.tab) {
      const url = urlUtils.watchUrl(message.videoUrl);
      if (url) {
        contextVideos.set(sender.tab.id, {
          url,
          title: urlUtils.cleanVideoTitle(message.videoTitle)
        });
      } else {
        contextVideos.delete(sender.tab.id);
      }
      return undefined;
    }
    return undefined;
  }

  function updatePageAction(tab) {
    if (!tab || !(tab.id >= 0)) return; // Zen reports some internal tabs with id -1.
    if (urlUtils.watchUrl(tab.url)) browserApi.pageAction.show(tab.id);
    else browserApi.pageAction.hide(tab.id);
  }

  function createContextMenu() {
    browserApi.contextMenus.create({
      id: "summarize-video",
      title: "Summarize with Gemini",
      contexts: ["image", "link", "page"],
      documentUrlPatterns: ["*://*.youtube.com/*"]
    });
  }

  function handleContextMenuClick(info, tab) {
    if (info.menuItemId !== "summarize-video" || !tab) return;
    const saved = contextVideos.get(tab.id);
    contextVideos.delete(tab.id);

    const linkUrl = urlUtils.watchUrl(info.linkUrl);
    if (linkUrl) {
      const matchedTitle = saved && saved.url === linkUrl ? saved.title : null;
      startSelection(linkUrl, tab, matchedTitle);
      return;
    }
    if (saved && saved.url) {
      startSelection(saved.url, tab, saved.title);
      return;
    }
    const pageUrl = urlUtils.watchUrl(tab.url);
    if (pageUrl) {
      startSelection(pageUrl, tab, tab.title);
      return;
    }
    notify("Right-click a YouTube video link or thumbnail to summarize it.");
  }

  browserApi.runtime.onMessage.addListener(handleMessage);
  browserApi.tabs.onUpdated.addListener((id, change, tab) => {
    if (change.url) contextVideos.delete(id);
    if (change.url || change.status === "complete") updatePageAction(tab);
  });
  browserApi.tabs.onActivated.addListener(({ tabId }) => {
    browserApi.tabs.get(tabId).then(updatePageAction).catch(console.error);
  });
  browserApi.tabs.onRemoved.addListener(id => contextVideos.delete(id));
  browserApi.pageAction.onClicked.addListener(tab => {
    const url = urlUtils.watchUrl(tab.url);
    if (url) startSelection(url, tab, tab.title);
  });
  browserApi.runtime.onStartup.addListener(createContextMenu);
  browserApi.runtime.onInstalled.addListener(createContextMenu);
  browserApi.contextMenus.onClicked.addListener(handleContextMenuClick);

  return {
    storageReady,
    startSelection,
    handleMessage,
    handleContextMenuClick,
    updatePageAction,
    pending,
    contextVideos
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createBackgroundController, SELECTION_TIMEOUT_MS, CLAIM_TIMEOUT_MS };
} else if (typeof browser !== "undefined") {
  createBackgroundController({
    browserApi: browser,
    constants: window.EXTENSION_CONSTANTS,
    urlUtils: window.URLUtils,
    geminiUrl: DEFAULT_GEMINI_URL
  });
}
