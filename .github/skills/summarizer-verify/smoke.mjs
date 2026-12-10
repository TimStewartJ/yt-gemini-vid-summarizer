// Node 22+ zero-footprint Firefox WebExtension E2E smoke test.
// Uses Playwright's isolated Firefox binary via direct Marionette TCP + BiDi
// (no full Firefox installation, no geckodriver, and zero contact with Zen).

import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { launchIsolatedFirefox, waitUntil } from "./lib/firefox-harness.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(process.argv[2] || ".");
const constants = require(path.join(root, "constants.js"));
const screenshotDir = process.env.CAPTURE_SCREENSHOTS ? path.resolve(process.env.CAPTURE_SCREENSHOTS) : null;
const darkTheme = process.env.DARK_THEME === "1";

const requests = [];
const FIXTURE_PAGE = `<!doctype html><title>Provider fixture</title>
<div role="textbox" contenteditable="true" aria-label="Enter a prompt"></div>
<button aria-label="Send message" disabled>Send</button>
<script>
const box = document.querySelector('[role=textbox]'), send = document.querySelector('button');
box.addEventListener('input', () => { send.disabled = !box.innerText.trim(); });
send.addEventListener('click', () => {
  fetch('/submit', {method: 'POST', body: box.innerText});
  box.textContent = ''; send.disabled = true;
  history.pushState({}, '', '/app/fixture-conversation');
});
</script>`;

const provider = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/status") {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => body += chunk);
    req.on("end", () => { console.log("Prompt page status:", body); res.end("ok"); });
    return;
  }
  if (req.method === "POST" && req.url === "/submit") {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      requests.push({ url: req.url, prompt: body.trim() });
      console.log("Provider fixture: sent prompt, video:", body.match(/v=([\w-]+)/)?.[1] || "(none)");
      res.end("ok");
    });
    return;
  }
  requests.push({ url: req.url, prompt: "" });
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(FIXTURE_PAGE);
});

const fixtureTemp = await mkdtemp(path.join(os.tmpdir(), "summarizer-addon-"));
let fx = null;

async function getSidebarDocState(fx) {
  return fx.evalSidebar(`
    const doc = content.document;
    const buttons = [...doc.querySelectorAll('.level-option')].map(btn => ({
      level: btn.dataset.level,
      label: btn.querySelector('.level-name')?.textContent?.trim(),
      summary: btn.querySelector('.level-summary')?.textContent?.trim(),
      isDefault: btn.classList.contains('is-default'),
      hasLastUsedTag: Boolean(btn.querySelector('.level-tag')),
      focused: doc.activeElement === btn
    }));
    return {
      href: doc.location?.href || '',
      selectorVisible: Boolean(doc.getElementById('selectorView') && !doc.getElementById('selectorView').hidden),
      messageVisible: Boolean(doc.getElementById('messageView') && !doc.getElementById('messageView').hidden),
      videoTitle: doc.getElementById('videoTitle')?.textContent?.trim() || '',
      videoUrl: doc.getElementById('videoUrl')?.textContent?.trim() || '',
      buttons
    };
  `);
}

async function clickSidebarLevel(fx, level) {
  const clicked = await fx.evalSidebar(`
    const doc = content.document;
    const btn = doc.querySelector('.level-option[data-level=' + ${JSON.stringify(level)} + ']');
    if (!btn) return false;
    btn.click();
    return true;
  `);
  assert.equal(clicked, true, `Expected sidebar level button "${level}" to exist`);
}

async function clickPageAction(fx) {
  await fx.setContext("chrome");
  const actionId = await waitUntil(() => fx.exec(`
    return [...document.querySelectorAll('#page-action-buttons > *')].find(e =>
      (e.getAttribute('aria-label') || e.getAttribute('tooltiptext') || '').includes('Summarize with Gemini') ||
      e.id.includes('5dad0765'))?.id;
  `), "extension address-bar action");
  const el = await fx.findElement("css selector", `[id="${actionId}"]`);
  await fx.clickElement(el);
}

try {
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${provider.address().port}`;
  const fixtureCopy = path.join(fixtureTemp, "addon");
  await cp(root, fixtureCopy, {
    recursive: true,
    filter: file => ![".git", ".github", "dist"].includes(path.basename(file))
  });

  // Replace only the Gemini origin with our loopback receiver.
  for (const file of ["background.js", "manifest.json"]) {
    const target = path.join(fixtureCopy, file);
    const source = await readFile(target, "utf8");
    await writeFile(
      target,
      source
        .replaceAll("https://gemini.google.com/*", "http://127.0.0.1/*")
        .replaceAll("https://gemini.google.com", origin)
    );
  }
  const bgPath = path.join(fixtureCopy, "background.js");
  await writeFile(
    bgPath,
    await readFile(bgPath, "utf8") +
      `\nbrowser.runtime.onMessage.addListener(m => { if (m.action === "summarizerStatus") fetch(${JSON.stringify(origin)} + "/status", {method: "POST", body: m.step}); });\n`
  );

  fx = await launchIsolatedFirefox({ darkTheme, width: 1180, height: 780 });
  console.log(`Doctor: Firefox ${fx.browserVersion} (${fx.source}), disposable profile, deny-by-default proxy, Windows cleanliness guard armed`);

  // Intercept YouTube URLs via WebDriver BiDi so tests are 100% deterministic and offline.
  fx.onBidiEvent(async m => {
    if (m.method !== "network.beforeRequestSent" || !m.params.isBlocked) return;
    const req = m.params.request;
    const parsed = new URL(req.url);
    let title = "Fixture - YouTube";
    let body = "";
    if (parsed.searchParams.get("v") === "AAAAAAAAAAA") {
      title = "How Modern Transformers Work - YouTube";
      body = "<h1>How Modern Transformers Work</h1>";
    } else if (parsed.searchParams.get("v") === "BBBBBBBBBBB") {
      title = "(2) Deep Dive Into Browser Engines - YouTube";
      body = "<h1>Deep Dive Into Browser Engines</h1>";
    } else if (parsed.searchParams.get("v") === "DDDDDDDDDDD") {
      title = "Cancelled Draft Video - YouTube";
      body = "<h1>Cancelled Draft Video</h1>";
    } else if (parsed.searchParams.get("v") === "EEEEEEEEEEE") {
      title = "Replacement Active Video - YouTube";
      body = "<h1>Replacement Active Video</h1>";
    } else {
      title = "Subscriptions - YouTube";
      body = `<ytd-rich-item-renderer>
        <a id="thumbnail" href="/watch?v=CCCCCCCCCCC" title="Fixture Thumbnail Video C">
          <span>Fixture Thumbnail Video C</span>
        </a>
        <h3><a id="video-title" href="/watch?v=CCCCCCCCCCC" title="Fixture Thumbnail Video C">Fixture Thumbnail Video C</a></h3>
      </ytd-rich-item-renderer>`;
    }
    await fx.bidi("network.provideResponse", {
      request: req.request,
      statusCode: 200,
      headers: [
        { name: "Content-Type", value: { type: "string", value: "text/html; charset=utf-8" } },
        { name: "Cache-Control", value: { type: "string", value: "no-store" } }
      ],
      body: { type: "string", value: `<!doctype html><title>${title}</title><body style="font-family:sans-serif;padding:32px">${body}</body>` }
    });
  });

  await fx.bidi("session.subscribe", { events: ["network.beforeRequestSent"] });
  await fx.bidi("network.addIntercept", {
    phases: ["beforeRequestSent"],
    urlPatterns: [{ type: "pattern", protocol: "https", hostname: "www.youtube.com" }]
  });

  const addon = await fx.installAddon(fixtureCopy);
  assert.equal(addon, "{5dad0765-f81a-42f5-9072-a66dca31efae}");

  await fx.setContext("chrome");
  await waitUntil(() => fx.exec(`return SidebarController.isOpen && SidebarController.currentID.includes('5dad0765')`), "installed sidebar");
  console.log("After install: summarizer sidebar is open");
  if (process.env.START_CLOSED) {
    await fx.exec(`SidebarController.hide()`);
  }

  // 1. Video A: page action opens 3-way selector, does NOT auto-send until Brief is clicked.
  await fx.setContext("content");
  await fx.navigate("https://www.youtube.com/watch?v=AAAAAAAAAAA&list=fixture");
  assert.equal(await fx.getTitle(), "How Modern Transformers Work - YouTube");
  await clickPageAction(fx);

  const stateA = await waitUntil(async () => {
    const s = await getSidebarDocState(fx);
    return s?.selectorVisible && s.videoUrl.includes("AAAAAAAAAAA") ? s : null;
  }, "sidebar 3-way selector for Video A");

  assert.equal(stateA.videoTitle, "How Modern Transformers Work");
  assert.deepEqual(stateA.buttons.map(b => b.level), ["brief", "standard", "deep"]);
  assert.equal(stateA.buttons.find(b => b.level === "standard").hasLastUsedTag, true, "Standard is initial default");
  await sleep(600);
  assert.equal(requests.filter(r => r.prompt).length, 0, "must NOT send prompt before user selects detail level");

  if (screenshotDir) {
    const themeSuffix = darkTheme ? "dark" : "light";
    await fx.setContext("chrome");
    // Size sidebar to a crisp realistic 340px width before capturing.
    await fx.exec(`document.getElementById('sidebar-box').style.width = '340px';`);
    await sleep(150);
    await fx.screenshot(path.join(screenshotDir, `firefox-sidebar-window-${themeSuffix}.png`));
    const sbBox = await fx.findElement("css selector", "#sidebar-box");
    await fx.screenshot(path.join(screenshotDir, `sidebar-selector-${themeSuffix}.png`), sbBox);
  }

  await clickSidebarLevel(fx, "brief");
  await waitUntil(() => requests.some(r => r.prompt.includes("watch?v=AAAAAAAAAAA")), "Brief prompt sent for A", 8000);
  const promptA = requests.find(r => r.prompt.includes("watch?v=AAAAAAAAAAA")).prompt;
  assert.equal(
    promptA,
    constants.DEFAULT_PROMPTS.brief.replaceAll("{videoUrl}", "https://www.youtube.com/watch?v=AAAAAAAAAAA")
  );
  console.log("PASS Video A: 3-way selector gated send and submitted Brief prompt");

  // 2. Video B: Brief is now remembered as "Last used"; user switches to Deep.
  await fx.setContext("content");
  await fx.navigate("https://www.youtube.com/watch?v=BBBBBBBBBBB&list=fixture");
  await clickPageAction(fx);

  const stateB = await waitUntil(async () => {
    const s = await getSidebarDocState(fx);
    return s?.selectorVisible && s.videoUrl.includes("BBBBBBBBBBB") ? s : null;
  }, "sidebar 3-way selector for Video B");

  assert.equal(stateB.videoTitle, "Deep Dive Into Browser Engines");
  assert.equal(stateB.buttons.find(b => b.level === "brief").hasLastUsedTag, true, "Brief remembered as Last used");
  await clickSidebarLevel(fx, "deep");
  await waitUntil(() => requests.some(r => r.prompt.includes("watch?v=BBBBBBBBBBB")), "Deep prompt sent for B", 8000);
  const promptB = requests.find(r => r.prompt.includes("watch?v=BBBBBBBBBBB")).prompt;
  assert.equal(
    promptB,
    constants.DEFAULT_PROMPTS.deep.replaceAll("{videoUrl}", "https://www.youtube.com/watch?v=BBBBBBBBBBB")
  );
  console.log("PASS Video B: remembered last-used level and submitted Deep prompt");

  // 3. Rapid replacement: open selector for D, switch to E before choosing -> only E sends.
  await fx.setContext("content");
  await fx.navigate("https://www.youtube.com/watch?v=DDDDDDDDDDD");
  await clickPageAction(fx);
  await waitUntil(async () => {
    const s = await getSidebarDocState(fx);
    return s?.selectorVisible && s.videoUrl.includes("DDDDDDDDDDD") ? s : null;
  }, "selector for Video D");

  await fx.setContext("content");
  await fx.navigate("https://www.youtube.com/watch?v=EEEEEEEEEEE");
  await clickPageAction(fx);
  await waitUntil(async () => {
    const s = await getSidebarDocState(fx);
    return s?.selectorVisible && s.videoUrl.includes("EEEEEEEEEEE") ? s : null;
  }, "selector replaced by Video E");

  await clickSidebarLevel(fx, "standard");
  await waitUntil(() => requests.some(r => r.prompt.includes("watch?v=EEEEEEEEEEE")), "Standard prompt sent for E", 8000);
  assert.equal(requests.some(r => r.prompt.includes("DDDDDDDDDDD")), false, "abandoned Video D must never send");
  console.log("PASS rapid replacement: abandoned Video D dropped, Video E submitted Standard prompt");

  // 4. Options UI: verify 3 tabs, {videoUrl} validation, and customizing Standard prompt.
  await fx.setContext("chrome");
  const optionsUrl = await fx.exec(`return WebExtensionPolicy.getByID('${addon}').getURL('options.html')`);
  await fx.setContext("content");
  await fx.navigate(optionsUrl);
  await waitUntil(() => fx.exec(`return document.querySelectorAll('#levelTabs [role="tab"]').length === 3 && document.querySelector('#promptTemplate')?.value.includes('{videoUrl}')`), "options loaded with 3 tabs");

  if (screenshotDir) {
    const themeSuffix = darkTheme ? "dark" : "light";
    await fx.screenshot(path.join(screenshotDir, `options-page-${themeSuffix}.png`));
  }

  // Test missing {videoUrl} rejection
  await fx.exec(`
    document.querySelector('#levelTabs [data-level="standard"]').click();
    const ta = document.querySelector('#promptTemplate');
    ta.value = 'Missing placeholder text';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#saveButton').click();
  `);
  await waitUntil(() => fx.exec(`return document.querySelector('#statusMessage')?.textContent.includes('{videoUrl}')`), "missing {videoUrl} validation message");

  // Save valid multiline custom prompt for Standard
  const customTemplate = "R\u00e9sum\u00e9:\n{videoUrl}\nAgain: {videoUrl}";
  await fx.exec(`
    const ta = document.querySelector('#promptTemplate');
    ta.value = arguments[0];
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#saveButton').click();
  `, [customTemplate]);
  await waitUntil(() => fx.exec(`return document.querySelector('#statusMessage')?.textContent.includes('Settings saved')`), "options saved");
  console.log("PASS Options UI: 3 tabs, {videoUrl} validation, and custom Standard prompt saved");

  // 5. Real right-click context menu on subscriptions listing + custom Standard prompt.
  await fx.navigate("https://www.youtube.com/feed/subscriptions");
  const anchor = await fx.findElement("css selector", "a#thumbnail span");
  await fx.performActions([{
    type: "pointer",
    id: "mouse",
    parameters: { pointerType: "mouse" },
    actions: [
      { type: "pointerMove", origin: { "element-6066-11e4-a52e-4f735466cecf": anchor }, x: 0, y: 0 },
      { type: "pointerDown", button: 2 },
      { type: "pointerUp", button: 2 }
    ]
  }]);
  await fx.setContext("chrome");
  const menuSelector = '#contentAreaContextMenu menuitem[label="Summarize with Gemini"]';
  await waitUntil(() => fx.exec(`return document.querySelector('${menuSelector}') && document.getElementById('contentAreaContextMenu').state === 'open'`), "native context menu");
  await fx.exec(`const item = document.querySelector('${menuSelector}'); item.parentElement.activateItem(item)`);

  const stateC = await waitUntil(async () => {
    const s = await getSidebarDocState(fx);
    return s?.selectorVisible && s.videoUrl.includes("CCCCCCCCCCC") ? s : null;
  }, "sidebar selector for context-menu Video C");

  assert.equal(stateC.videoTitle, "Fixture Thumbnail Video C", "context menu uses thumbnail title, not Subscriptions");
  assert.equal(stateC.buttons.find(b => b.level === "standard").summary, "Custom prompt");

  if (screenshotDir) {
    const themeSuffix = darkTheme ? "dark" : "light";
    await fx.setContext("chrome");
    await fx.exec(`document.getElementById('sidebar-box').style.width = '340px';`);
    await sleep(150);
    const sbBox = await fx.findElement("css selector", "#sidebar-box");
    await fx.screenshot(path.join(screenshotDir, `sidebar-panel-custom-${themeSuffix}.png`), sbBox);
  }

  await clickSidebarLevel(fx, "standard");
  const expectedCustom = customTemplate.replaceAll("{videoUrl}", "https://www.youtube.com/watch?v=CCCCCCCCCCC");
  await waitUntil(() => requests.some(r => r.prompt === expectedCustom.trim()), "right-click custom Standard prompt", 8000);
  console.log("PASS thumbnail context menu, isolated video title, and saved multiline custom prompt");

  // 6. Safety guards: exact count, no extra params, ordinary & replayed pages stay silent.
  assert.equal(requests.filter(r => r.prompt).length, 4, "exact prompt count: 4 confirmed selections");
  assert.ok(!requests.some(r => r.prompt.includes("list=fixture")), "only canonical video URL sent");
  assert.ok(!requests.some(r => /watch|videoUrl|youtube\.com/i.test(r.url)), "no video or prompt leaked in provider URL");

  await fx.setContext("content");
  await fx.navigate(`${origin}/app?ordinary=1`);
  await waitUntil(() => requests.some(r => r.url === "/app?ordinary=1"), "ordinary provider tab loaded");
  await sleep(1500);
  assert.equal(requests.filter(r => r.prompt).length, 4, "ordinary tab must not send a prompt");

  await fx.navigate(`${origin}/app?yt_summary=00000000-0000-4000-8000-000000000000`);
  await sleep(1500);
  assert.equal(requests.filter(r => r.prompt).length, 4, "unknown or replayed id must not send a prompt");
  console.log("PASS safety guards: ordinary and replayed provider pages sent no prompt");
} finally {
  provider.closeAllConnections?.();
  provider.close();
  if (fx) await fx.close();
  await rm(fixtureTemp, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
console.log("PASS Doctor cleanliness guard: zero Windows footprint");

