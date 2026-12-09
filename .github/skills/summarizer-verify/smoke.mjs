// Node 22+, Firefox and geckodriver. Public sites are replaced with fixtures.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = path.resolve(process.argv[2] || ".");
const driver = process.env.GECKODRIVER;
const firefox = process.env.FIREFOX;
assert(driver && firefox, "Set GECKODRIVER and FIREFOX to absolute executable paths.");
const temp = await mkdtemp(path.join(os.tmpdir(), "summarizer-smoke-"));
const profiles = path.join(temp, "profiles");
await mkdir(profiles);
async function freePort() {
  const reservation = net.createServer();
  await new Promise(r => reservation.listen(0, "127.0.0.1", r));
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));
  return port;
}
const port = await freePort();
const proc = spawn(driver, ["--port", String(port), "--host", "127.0.0.1",
  "--websocket-port", String(await freePort()), "--allow-system-access", "--profile-root", profiles], {windowsHide: true, stdio: "ignore"});
let session = "", ws;
const check = async (probe, label, timeout = 10000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out: ${label}`);
};
async function wd(method, route, body, global = false) {
  const url = `http://127.0.0.1:${port}${global || !session ? "" : `/session/${session}`}${route}`;
  const response = await fetch(url, {method, headers: {"Content-Type": "application/json"},
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(65000)});
  const {value} = await response.json();
  if (!response.ok) throw new Error(`${route}: ${value?.message}`);
  return value;
}
const chrome = script => wd("POST", "/execute/sync", {script, args: []});
const context = context => wd("POST", "/moz/context", {context});
const requests = [];
// Stand-in for Gemini's prompt page: a prompt box and a Send button that is
// disabled until text is entered. Sending POSTs the text and starts a
// conversation route, as Gemini does.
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
      requests.push({url: req.url, prompt: body.trim()});
      console.log("Provider fixture: sent prompt, video:", body.match(/v=([\w-]+)/)?.[1] || "(none)");
      res.end("ok");
    });
    return;
  }
  requests.push({url: req.url, prompt: ""});
  res.writeHead(200, {"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
  res.end(FIXTURE_PAGE);
});
try {
  await new Promise(r => provider.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${provider.address().port}`;
  const fixtureCopy = path.join(temp, "addon");
  await cp(root, fixtureCopy, {recursive:true, filter: file => ![".git",".github","dist"].includes(path.basename(file))});
  // Firefox BiDi handles tabs but not extension sidebars. Point just the
  // provider origin at a loopback receiver; leave the browser and logic intact.
  for (const file of ["background.js","sidebar.js","manifest.json"]) {
    const target = path.join(fixtureCopy, file);
    const source = await readFile(target, "utf8");
    await writeFile(target, source.replaceAll("https://gemini.google.com/*", "http://127.0.0.1/*").replaceAll("https://gemini.google.com", origin)
      .replaceAll("*://gemini.google.com","http://127.0.0.1").replaceAll('"gemini.google.com"', '"127.0.0.1"'));
  }
  // Relay the prompt page's status messages to the receiver's log.
  const background = path.join(fixtureCopy, "background.js");
  await writeFile(background, await readFile(background, "utf8") +
    `\nbrowser.runtime.onMessage.addListener(m => { if (m.action === "summarizerStatus") fetch(${JSON.stringify(origin)} + "/status", {method: "POST", body: m.step}); });\n`);
  await check(() => wd("GET", "/status").catch(() => false), "owned geckodriver");
  const created = await wd("POST", "/session", {capabilities: {alwaysMatch: {
    browserName: "firefox", webSocketUrl: true, pageLoadStrategy: "eager",
    // Fail closed: requests which aren't fulfilled by a fixture cannot reach the internet.
    proxy: {proxyType: "manual", httpProxy: "127.0.0.1:1", sslProxy: "127.0.0.1:1", noProxy:["127.0.0.1"]},
    "moz:firefoxOptions": {binary: firefox, args: ["-headless"], prefs: {
      "network.trr.mode": 5, "network.proxy.failover_direct": false,
      "browser.shell.checkDefaultBrowser": false
    }}
  }}});
  session = created.sessionId;
  const caps = created.capabilities;
  assert.equal(path.dirname(await realpath(caps["moz:profile"])), await realpath(profiles));
  assert.equal(caps.proxy.sslProxy, "127.0.0.1:1");
  console.log(`Doctor: Firefox ${caps.browserVersion}, disposable profile, deny-by-default proxy`);
  ws = new WebSocket(caps.webSocketUrl);
  await new Promise((ok, no) => {ws.onopen = ok; ws.onerror = no;});
  let id = 0;
  const calls = new Map();
  const bidi = (method, params) => new Promise((ok, no) => {
    calls.set(++id, {ok, no});
    ws.send(JSON.stringify({id, method, params}));
  });
  ws.onmessage = async ({data}) => {
    const m = JSON.parse(data);
    if (m.id) {
      const call = calls.get(m.id); calls.delete(m.id);
      if (m.type === "error") call.no(new Error(`${m.error}: ${m.message}`));
      else call.ok(m.result);
    } else if (m.method === "network.beforeRequestSent" && m.params.isBlocked) {
      const r = m.params.request;
      const text = '<a href="/watch?v=CCCCCCCCCCC"><span>Fixture video C</span></a>';
      await bidi("network.provideResponse", {request: r.request, statusCode: 200,
        headers: [{name:"Content-Type",value:{type:"string",value:"text/html; charset=utf-8"}},
          {name:"Cache-Control",value:{type:"string",value:"no-store"}}],
        body: {type:"string", value:`<!doctype html><title>Fixture</title>${text}`}});
    }
  };
  await bidi("session.subscribe", {events:["network.beforeRequestSent"]});
  await bidi("network.addIntercept", {phases:["beforeRequestSent"], urlPatterns:
    [{type:"pattern", protocol:"https", hostname:"www.youtube.com"}]});
  const addon = await wd("POST", "/moz/addon/install", {path: fixtureCopy, temporary: true});
  assert.equal(addon, "{5dad0765-f81a-42f5-9072-a66dca31efae}");
  await context("chrome");
  await check(() => chrome(`return SidebarController.isOpen && SidebarController.currentID.includes('5dad0765')`), "installed sidebar");
  console.log("After install: summarizer sidebar is open");
  if (process.env.START_CLOSED) await chrome(`SidebarController.hide()`);
  for (const video of ["AAAAAAAAAAA", "BBBBBBBBBBB"]) {
    await context("content");
    await wd("POST", "/url", {url:`https://www.youtube.com/watch?v=${video}&list=fixture`});
    assert.equal(await wd("GET", "/title"), "Fixture");
    await context("chrome");
    const actionId = await check(() => chrome(`return [...document.querySelectorAll('#page-action-buttons > *')].find(e =>
      (e.getAttribute('aria-label') || e.getAttribute('tooltiptext') || '').includes('Summarize with Gemini') ||
      e.id.includes('5dad0765'))?.id`), "extension address-bar action");
    const el = await wd("POST","/element",{using:"css selector",value:`[id="${actionId}"]`});
    await wd("POST",`/element/${Object.values(el)[0]}/click`,{});
    await check(() => requests.some(r => r.prompt.includes(`watch?v=${video}`)), `prompt for ${video}`, 8000).catch(async error => {
      console.log("Provider requests:", JSON.stringify(requests));
      console.log("Browser errors:", JSON.stringify(await chrome(`return Services.console.getMessageArray().map(m => String(m.message))
        .filter(m => /gemini-submit|sidebar\\.js|background\\.js|content script|moz-extension/i.test(m)).slice(-8)`)));
      throw error;
    });
    console.log("PASS page action:", video);
  }

  // Change the template through the same options UI people use.
  const options = await chrome(`return WebExtensionPolicy.getByID('${addon}').getURL('options.html')`);
  const template = "R\u00e9sum\u00e9:\n{videoUrl}\nAgain: {videoUrl}";
  await context("content");
  await wd("POST", "/url", {url:options});
  await check(() => chrome("return document.querySelector('#promptTemplate')?.value.includes('{videoUrl}')"), "options loaded");
  await wd("POST","/execute/sync",{script:`document.querySelector('#promptTemplate').value = arguments[0];
    document.querySelector('#saveButton').click()`,args:[template]});
  await check(() => chrome(`return document.querySelector('#statusMessage').textContent.includes('saved successfully')`), "options saved");

  // Right-click the link on a listing, not a watch page: no current video fallback.
  await wd("POST","/url",{url:"https://www.youtube.com/feed/subscriptions"});
  const anchor = await wd("POST","/element",{using:"css selector",value:"a span"});
  await wd("POST","/actions",{actions:[{type:"pointer",id:"mouse",parameters:{pointerType:"mouse"},actions:[
    {type:"pointerMove",origin:anchor,x:0,y:0},{type:"pointerDown",button:2},{type:"pointerUp",button:2}
  ]}]});
  await context("chrome");
  const menuSelector = '#contentAreaContextMenu menuitem[label="Summarize with Gemini"]';
  await check(() => chrome(`return document.querySelector('${menuSelector}') && document.getElementById('contentAreaContextMenu').state === 'open'`), "native context menu");
  await chrome(`const item = document.querySelector('${menuSelector}'); item.parentElement.activateItem(item)`);
  const expected = template.replaceAll("{videoUrl}", "https://www.youtube.com/watch?v=CCCCCCCCCCC");
  await check(() => requests.some(r => r.prompt === expected.trim()), "right-click prompt with saved template");
  console.log("PASS thumbnail context menu and saved multiline template");
  assert.equal(requests.filter(r => r.prompt).length, 3, "one prompt per click");
  assert(!requests.some(r => r.prompt.includes("list=fixture")), "only the canonical video URL is sent");
  assert(!requests.some(r => /watch|videoUrl|youtube\.com/i.test(r.url)), "no video or prompt in provider URL");
  await context("content");
  await wd("POST","/url",{url:`${origin}/app?ordinary=1`});
  await check(() => requests.some(r => r.url === "/app?ordinary=1"), "ordinary provider tab loaded");
  await sleep(3000);
  assert.equal(requests.filter(r => r.prompt).length, 3, "ordinary tab must not send a prompt");
  await wd("POST","/url",{url:`${origin}/app?yt_summary=00000000-0000-4000-8000-000000000000`});
  await sleep(3000);
  assert.equal(requests.filter(r => r.prompt).length, 3, "an unknown or reused id must not send a prompt");
  console.log("PASS ordinary and replayed provider pages sent no prompt");
} finally {
  ws?.close();
  if (session) await wd("DELETE", "").catch(console.error);
  proc.kill();
  provider.close();
  await rm(temp, {recursive:true, force:true, maxRetries:3, retryDelay:200});
}
