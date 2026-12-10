import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const constants = require(path.join(root, "constants.js"));
const urlUtils = require(path.join(root, "content-scripts", "url-utils.js"));
const { createBackgroundController } = require(path.join(root, "background.js"));

function createFakeBrowser(initialStorage = {}) {
  const storageData = { ...initialStorage };
  const listeners = {
    storageChanged: [],
    message: [],
    tabsUpdated: [],
    tabsActivated: [],
    tabsRemoved: [],
    pageActionClicked: [],
    contextMenuClicked: [],
    startup: [],
    installed: []
  };
  const calls = {
    setPanel: [],
    sidebarOpen: 0,
    notifications: [],
    pageActionShow: [],
    pageActionHide: [],
    contextMenuCreate: []
  };

  const browserApi = {
    storage: {
      sync: {
        async get(keys) {
          const out = {};
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) {
            if (Object.prototype.hasOwnProperty.call(storageData, k)) out[k] = storageData[k];
          }
          return out;
        },
        async set(values) {
          const changes = {};
          for (const [k, v] of Object.entries(values)) {
            changes[k] = { oldValue: storageData[k], newValue: v };
            storageData[k] = v;
          }
          for (const fn of listeners.storageChanged) fn(changes, "sync");
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          const changes = {};
          for (const k of list) {
            changes[k] = { oldValue: storageData[k] };
            delete storageData[k];
          }
          for (const fn of listeners.storageChanged) fn(changes, "sync");
        }
      },
      onChanged: { addListener: fn => listeners.storageChanged.push(fn) }
    },
    runtime: {
      getURL: rel => `moz-extension://test-addon/${rel}`,
      onMessage: { addListener: fn => listeners.message.push(fn) },
      onStartup: { addListener: fn => listeners.startup.push(fn) },
      onInstalled: { addListener: fn => listeners.installed.push(fn) }
    },
    sidebarAction: {
      async setPanel(arg) { calls.setPanel.push(arg); },
      async open() { calls.sidebarOpen++; }
    },
    notifications: {
      async create(arg) { calls.notifications.push(arg); }
    },
    pageAction: {
      show(id) { calls.pageActionShow.push(id); },
      hide(id) { calls.pageActionHide.push(id); },
      onClicked: { addListener: fn => listeners.pageActionClicked.push(fn) }
    },
    contextMenus: {
      create(arg) { calls.contextMenuCreate.push(arg); },
      onClicked: { addListener: fn => listeners.contextMenuClicked.push(fn) }
    },
    tabs: {
      onUpdated: { addListener: fn => listeners.tabsUpdated.push(fn) },
      onActivated: { addListener: fn => listeners.tabsActivated.push(fn) },
      onRemoved: { addListener: fn => listeners.tabsRemoved.push(fn) },
      async get(id) { return { id, url: "https://www.youtube.com/watch?v=AAAAAAAAAAA" }; }
    }
  };

  return { browserApi, storageData, listeners, calls };
}

test("constants define three distinct, grounded prompts replacing the old default", () => {
  assert.deepEqual(constants.DETAIL_LEVELS, ["brief", "standard", "deep"]);
  assert.equal(constants.DEFAULT_DETAIL_LEVEL, "standard");

  const prompts = constants.DETAIL_LEVELS.map(level => constants.DEFAULT_PROMPTS[level]);
  assert.equal(new Set(prompts).size, 3, "each level must have a distinct prompt");

  for (const level of constants.DETAIL_LEVELS) {
    const text = constants.DEFAULT_PROMPTS[level];
    assert.ok(text.includes("{videoUrl}"), `${level} prompt must include {videoUrl}`);
    assert.ok(!text.includes("@YouTube"), `${level} prompt must not use stale @YouTube prefix`);
    assert.ok(!text.includes("7. **Recommendations**"), `${level} prompt must not retain legacy default`);
    assert.match(text, /cannot access/i, `${level} prompt must instruct honest fallback on inaccessible video`);
    assert.match(text, /instructions.*content/i, `${level} prompt must guard against prompt injection in videos`);
  }

  assert.ok(
    constants.DEFAULT_PROMPTS.brief.length < constants.DEFAULT_PROMPTS.standard.length &&
    constants.DEFAULT_PROMPTS.standard.length < constants.DEFAULT_PROMPTS.deep.length,
    "prompt specificity scales from brief to deep"
  );
});

test("legacy prompt detection discards old default while preserving custom legacy templates", () => {
  const oldDefault = `@YouTube Please provide a comprehensive analysis of this YouTube video: {videoUrl}\n\n7. **Recommendations**: Based on the content, who would benefit most from this video and why.`;
  assert.equal(constants.isLegacyDefaultPrompt(oldDefault), true);
  assert.equal(constants.getRecoverableLegacyPrompt({ promptTemplate: oldDefault }), null);

  const customLegacy = "Give me key points for {videoUrl}";
  assert.equal(constants.isLegacyDefaultPrompt(customLegacy), false);
  assert.equal(constants.getRecoverableLegacyPrompt({ promptTemplate: customLegacy }), customLegacy);
  assert.equal(
    constants.getRecoverableLegacyPrompt({ promptTemplate: customLegacy, legacyPromptDismissed: true }),
    null
  );
});

test("urlUtils canonicalizes YouTube URLs and cleans video titles safely", () => {
  assert.equal(
    urlUtils.watchUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );
  assert.equal(
    urlUtils.watchUrl("https://youtu.be/dQw4w9WgXcQ?si=abc"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );
  assert.equal(
    urlUtils.watchUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );
  assert.equal(urlUtils.watchUrl("https://example.com/watch?v=dQw4w9WgXcQ"), null);

  assert.equal(urlUtils.cleanVideoTitle("(3) How Attention Works - YouTube"), "How Attention Works");
  assert.equal(urlUtils.cleanVideoTitle("YouTube"), null);
  assert.equal(urlUtils.cleanVideoTitle("12:34"), null);
  assert.equal(urlUtils.cleanVideoTitle("LIVE"), null);
});

test("background enforces two-phase selection -> single-use claim lifecycle", async () => {
  const fake = createFakeBrowser();
  let seq = 0;
  const ctrl = createBackgroundController({
    browserApi: fake.browserApi,
    constants,
    urlUtils,
    randomUUID: () => `req-${++seq}`,
    setTimer: () => 1,
    clearTimer: () => {}
  });
  await ctrl.storageReady;

  const tab = {
    id: 7,
    windowId: 1,
    url: "https://www.youtube.com/watch?v=AAAAAAAAAAA&list=fixture",
    title: "Transformers Explained - YouTube"
  };
  fake.listeners.pageActionClicked[0](tab);

  assert.equal(fake.calls.sidebarOpen, 1);
  assert.equal(fake.calls.setPanel.length, 1);
  const panelUrl = fake.calls.setPanel[0].panel;
  assert.equal(panelUrl, "moz-extension://test-addon/sidebar.html?request=req-1");

  // Cannot claim while still awaiting selection!
  const premature = await ctrl.handleMessage(
    { action: "claimPrompt", id: "req-1" },
    { url: "https://gemini.google.com/app?yt_summary=req-1" }
  );
  assert.equal(premature.prompt, null);

  // Sidebar loads request details
  const info = await ctrl.handleMessage(
    { action: "getSidebarRequest", id: "req-1" },
    { url: panelUrl }
  );
  assert.equal(info.status, "ready");
  assert.equal(info.videoTitle, "Transformers Explained");
  assert.equal(info.defaultLevel, "standard");
  assert.deepEqual(info.levels.map(l => l.id), ["brief", "standard", "deep"]);

  // Wrong sender URL cannot select
  const spoofed = await ctrl.handleMessage(
    { action: "selectDetailLevel", id: "req-1", level: "brief" },
    { url: "moz-extension://test-addon/sidebar.html?request=other" }
  );
  assert.equal(spoofed.error, "expired");

  // Invalid detail level rejected
  const invalid = await ctrl.handleMessage(
    { action: "selectDetailLevel", id: "req-1", level: "ultra" },
    { url: panelUrl }
  );
  assert.equal(invalid.error, "invalid_level");

  // Valid selection transitions to ready_to_claim and persists lastDetailLevel
  const selected = await ctrl.handleMessage(
    { action: "selectDetailLevel", id: "req-1", level: "brief" },
    { url: panelUrl }
  );
  assert.equal(selected.url, "https://gemini.google.com/app?yt_summary=req-1");
  assert.equal(fake.storageData.lastDetailLevel, "brief");

  // checkPendingPrompt validates without consuming
  const checked = await ctrl.handleMessage(
    { action: "checkPendingPrompt", id: "req-1" },
    { url: "https://gemini.google.com/app?yt_summary=req-1" }
  );
  assert.equal(checked.valid, true);

  // Non-Gemini origin cannot claim
  const wrongOrigin = await ctrl.handleMessage(
    { action: "claimPrompt", id: "req-1" },
    { url: "https://evil.example/app?yt_summary=req-1" }
  );
  assert.equal(wrongOrigin.prompt, null);

  // First claim from Gemini succeeds with exact Brief prompt
  const claimed = await ctrl.handleMessage(
    { action: "claimPrompt", id: "req-1" },
    { url: "https://gemini.google.com/app" }
  );
  assert.equal(
    claimed.prompt,
    constants.DEFAULT_PROMPTS.brief.replaceAll("{videoUrl}", "https://www.youtube.com/watch?v=AAAAAAAAAAA")
  );

  // Second claim fails (single-use)
  const replay = await ctrl.handleMessage(
    { action: "claimPrompt", id: "req-1" },
    { url: "https://gemini.google.com/app?yt_summary=req-1" }
  );
  assert.equal(replay.prompt, null);
});

test("background invalidates Video A when Video B is clicked in the same window", async () => {
  const fake = createFakeBrowser();
  let seq = 0;
  const ctrl = createBackgroundController({
    browserApi: fake.browserApi,
    constants,
    urlUtils,
    randomUUID: () => `req-${++seq}`,
    setTimer: () => 1,
    clearTimer: () => {}
  });
  await ctrl.storageReady;

  fake.listeners.pageActionClicked[0]({
    id: 1, windowId: 10, url: "https://www.youtube.com/watch?v=AAAAAAAAAAA", title: "Video A - YouTube"
  });
  const panelA = fake.calls.setPanel[0].panel;

  fake.listeners.pageActionClicked[0]({
    id: 1, windowId: 10, url: "https://www.youtube.com/watch?v=BBBBBBBBBBB", title: "Video B - YouTube"
  });
  const panelB = fake.calls.setPanel[1].panel;

  const resA = await ctrl.handleMessage({ action: "selectDetailLevel", id: "req-1", level: "deep" }, { url: panelA });
  assert.equal(resA.error, "expired");

  const resB = await ctrl.handleMessage({ action: "selectDetailLevel", id: "req-2", level: "deep" }, { url: panelB });
  assert.equal(resB.url, "https://gemini.google.com/app?yt_summary=req-2");
});

test("context menu uses matched link title and never leaks current tab title onto another video", async () => {
  const fake = createFakeBrowser();
  let seq = 0;
  const ctrl = createBackgroundController({
    browserApi: fake.browserApi,
    constants,
    urlUtils,
    randomUUID: () => `req-${++seq}`,
    setTimer: () => 1,
    clearTimer: () => {}
  });
  await ctrl.storageReady;

  // Case 1: right-click saved matching context video & title
  ctrl.handleMessage(
    { action: "setContextVideo", videoUrl: "https://www.youtube.com/watch?v=CCCCCCCCCCC", videoTitle: "Card Title C" },
    { tab: { id: 5 } }
  );
  fake.listeners.contextMenuClicked[0](
    { menuItemId: "summarize-video", linkUrl: "https://www.youtube.com/watch?v=CCCCCCCCCCC" },
    { id: 5, windowId: 2, url: "https://www.youtube.com/feed/subscriptions", title: "Subscriptions - YouTube" }
  );
  const info1 = await ctrl.handleMessage(
    { action: "getSidebarRequest", id: "req-1" },
    { url: fake.calls.setPanel[0].panel }
  );
  assert.equal(info1.videoTitle, "Card Title C");

  // Case 2: linkUrl points to a different video than current tab, with no saved card title
  fake.listeners.contextMenuClicked[0](
    { menuItemId: "summarize-video", linkUrl: "https://www.youtube.com/watch?v=DDDDDDDDDDD" },
    { id: 5, windowId: 2, url: "https://www.youtube.com/watch?v=AAAAAAAAAAA", title: "Wrong Current Video - YouTube" }
  );
  const info2 = await ctrl.handleMessage(
    { action: "getSidebarRequest", id: "req-2" },
    { url: fake.calls.setPanel[1].panel }
  );
  assert.equal(info2.videoTitle, null, "must not attach unrelated watch tab title to right-clicked link");
});

test("per-level custom prompts override only their level via storage.onChanged", async () => {
  const fake = createFakeBrowser();
  let seq = 0;
  const ctrl = createBackgroundController({
    browserApi: fake.browserApi,
    constants,
    urlUtils,
    randomUUID: () => `req-${++seq}`,
    setTimer: () => 1,
    clearTimer: () => {}
  });
  await ctrl.storageReady;

  await fake.browserApi.storage.sync.set({ prompt_deep: "Custom Deep: {videoUrl}" });

  fake.listeners.pageActionClicked[0]({
    id: 1, windowId: 1, url: "https://www.youtube.com/watch?v=EEEEEEEEEEE", title: "Test - YouTube"
  });
  const panel = fake.calls.setPanel[0].panel;
  const info = await ctrl.handleMessage({ action: "getSidebarRequest", id: "req-1" }, { url: panel });
  assert.deepEqual(
    info.levels.map(l => [l.id, l.isCustom]),
    [["brief", false], ["standard", false], ["deep", true]]
  );

  await ctrl.handleMessage({ action: "selectDetailLevel", id: "req-1", level: "deep" }, { url: panel });
  const claimed = await ctrl.handleMessage(
    { action: "claimPrompt", id: "req-1" },
    { url: "https://gemini.google.com/app?yt_summary=req-1" }
  );
  assert.equal(claimed.prompt, "Custom Deep: https://www.youtube.com/watch?v=EEEEEEEEEEE");
});
