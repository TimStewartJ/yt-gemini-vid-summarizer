// Zero-dependency direct Marionette TCP + WebDriver BiDi harness for testing
// Firefox WebExtensions using Playwright's isolated Firefox binary (no full
// Firefox installation, no geckodriver binary, and zero contact with Zen).

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

function assertNotZen(binaryPath) {
  const base = path.basename(binaryPath).toLowerCase();
  assert.ok(!base.includes("zen"), `Refusing to launch Zen binary: ${binaryPath}`);
}

function findPlaywrightFirefox() {
  const candidates = [];
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, "ms-playwright"));
  }
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    candidates.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (process.platform === "darwin") {
    candidates.push(path.join(os.homedir(), "Library", "Caches", "ms-playwright"));
  } else {
    candidates.push(path.join(os.homedir(), ".cache", "ms-playwright"));
  }

  for (const root of candidates) {
    if (!root || !existsSync(root)) continue;
    const dirs = readdirSync(root)
      .filter(name => /^firefox-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const dir of dirs) {
      const rel = process.platform === "win32"
        ? path.join("firefox", "firefox.exe")
        : process.platform === "darwin"
          ? path.join("firefox", "Nightly.app", "Contents", "MacOS", "firefox")
          : path.join("firefox", "firefox");
      const full = path.join(root, dir, rel);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

export function resolveIsolatedFirefox() {
  if (process.env.FIREFOX) {
    const resolved = path.resolve(process.env.FIREFOX);
    assert.ok(existsSync(resolved), `FIREFOX binary not found: ${resolved}`);
    assertNotZen(resolved);
    return { binary: resolved, source: "FIREFOX env" };
  }

  const pw = findPlaywrightFirefox();
  if (pw) {
    assertNotZen(pw);
    return { binary: pw, source: "Playwright isolated Firefox" };
  }

  if (process.platform === "linux" && process.env.CI) {
    try {
      const sys = execFileSync("which", ["firefox"], { encoding: "utf8" }).trim();
      if (sys && existsSync(sys)) {
        assertNotZen(sys);
        return { binary: sys, source: "CI Linux Firefox" };
      }
    } catch {
      // Fall through to error message below.
    }
  }

  throw new Error(
    "No isolated Playwright Firefox binary found. Install only Playwright's isolated test build (no system installer or shortcuts):\n" +
    "  npx --yes playwright@latest install firefox"
  );
}

export function captureWindowsFootprint() {
  if (process.platform !== "win32") return null;
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", `
    @{
      tasks = @(Get-ScheduledTask -TaskName "*Firefox*" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty TaskName | Sort-Object)
      shortcuts = @(Get-ChildItem "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs" -Recurse -Filter "*Firefox*" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName | Sort-Object)
      roaming = @(Get-ChildItem "$env:APPDATA\\Mozilla\\Firefox" -Recurse -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName | Sort-Object)
      local = @(Get-ChildItem "$env:LOCALAPPDATA\\Mozilla\\Firefox" -Recurse -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName | Sort-Object)
      hkcu = @(Get-ChildItem "HKCU:\\Software\\Mozilla" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name | Sort-Object)
    } | ConvertTo-Json -Compress -Depth 4
  `], { encoding: "utf8" }).trim();
}

async function freePort() {
  const srv = net.createServer();
  await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();
  await new Promise(resolve => srv.close(resolve));
  return port;
}

class MarionetteClient {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.hello = new Promise((resolve, reject) => {
      this._resolveHello = resolve;
      this._rejectHello = reject;
    });
    socket.on("error", err => {
      this._rejectHello(err);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    });
    socket.on("close", () => {
      for (const p of this.pending.values()) p.reject(new Error("Marionette socket closed"));
      this.pending.clear();
    });
    socket.on("data", chunk => {
      this.buf = Buffer.concat([this.buf, chunk]);
      while (true) {
        const colon = this.buf.indexOf(58);
        if (colon === -1) break;
        const len = Number(this.buf.subarray(0, colon).toString("ascii"));
        if (!Number.isFinite(len) || this.buf.length < colon + 1 + len) break;
        const raw = this.buf.subarray(colon + 1, colon + 1 + len).toString("utf8");
        this.buf = this.buf.subarray(colon + 1 + len);
        const msg = JSON.parse(raw);
        if (!Array.isArray(msg)) {
          this._resolveHello(msg);
        } else if (msg[0] === 1) {
          const [, id, err, result] = msg;
          const req = this.pending.get(id);
          if (req) {
            this.pending.delete(id);
            if (err) req.reject(new Error(`${err.error}: ${err.message}`));
            else req.resolve(result);
          }
        }
      }
    });
  }

  send(command, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify([0, id, command, params]);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${Buffer.byteLength(payload, "utf8")}:${payload}`);
    });
  }

  close() {
    this.socket.destroy();
  }
}

export async function waitUntil(probe, label, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out: ${label}`);
}

export async function launchIsolatedFirefox({
  darkTheme = false,
  width = 1200,
  height = 820,
  verifyCleanliness = true
} = {}) {
  const { binary, source } = resolveIsolatedFirefox();
  const footprintBefore = verifyCleanliness ? captureWindowsFootprint() : null;
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "summarizer-fx-"));
  const profileDir = path.join(tempRoot, "profile");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(profileDir);

  const marionettePort = await freePort();
  const bidiPort = await freePort();

  // Fail-closed proxy + hard anti-registration / anti-update prefs so headless
  // runs can never contact the internet or register Windows OS artifacts.
  await writeFile(path.join(profileDir, "user.js"), `
user_pref("marionette.port", ${marionettePort});
user_pref("remote.active-protocols", 1);
user_pref("network.proxy.type", 1);
user_pref("network.proxy.http", "127.0.0.1");
user_pref("network.proxy.http_port", 1);
user_pref("network.proxy.ssl", "127.0.0.1");
user_pref("network.proxy.ssl_port", 1);
user_pref("network.proxy.no_proxies_on", "127.0.0.1");
user_pref("network.trr.mode", 5);
user_pref("network.proxy.failover_direct", false);
user_pref("app.update.enabled", false);
user_pref("app.update.auto", false);
user_pref("app.update.disabledForTesting", true);
user_pref("app.update.background.enabled", false);
user_pref("app.update.background.scheduling.enabled", false);
user_pref("app.update.service.enabled", false);
user_pref("default-browser-agent.enabled", false);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.shell.didSkipDefaultBrowserCheckOnFirstRun", true);
user_pref("toolkit.telemetry.enabled", false);
user_pref("datareporting.healthreport.uploadEnabled", false);
user_pref("ui.systemUsesDarkTheme", ${darkTheme ? 1 : 0});
user_pref("browser.theme.toolbar-theme", ${darkTheme ? 0 : 1});
user_pref("browser.theme.content-theme", ${darkTheme ? 0 : 1});
user_pref("layout.css.prefers-color-scheme.content-override", ${darkTheme ? 0 : 1});
`);

  const proc = spawn(binary, [
    "-headless",
    "-no-remote",
    "-profile", profileDir,
    "-marionette",
    "-remote-allow-system-access",
    "--remote-debugging-port", String(bidiPort)
  ], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      MOZ_NO_REMOTE: "1",
      MOZ_DISABLE_LAUNCHER_PROCESS: "1",
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1"
    }
  });

  let client = null;
  let ws = null;
  let browserPid = null;
  let bidiId = 0;
  const bidiCalls = new Map();
  const bidiHandlers = new Set();

  function isPidAlive(pid) {
    if (!pid || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  async function cleanup(checkFootprint) {
    try { ws?.close(); } catch { /* ignore */ }
    if (client) {
      await Promise.race([
        (async () => {
          await client.send("Marionette:SetContext", { value: "chrome" }).catch(() => {});
          await client.send("Marionette:Quit", { flags: ["eAttemptQuit"] }).catch(() => {});
        })(),
        new Promise(resolve => { const t = setTimeout(resolve, 3500); t.unref(); })
      ]);
      client.close();
      client = null;
    }

    const pids = [...new Set([browserPid, proc.pid].filter(Boolean))];
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && pids.some(isPidAlive)) {
      await sleep(100);
    }
    for (const pid of pids) {
      if (!isPidAlive(pid)) continue;
      try {
        if (process.platform === "win32") {
          execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
        } else {
          process.kill(pid, "SIGKILL");
        }
      } catch { /* already exited */ }
    }
    if (process.platform === "win32" && browserPid) {
      try {
        execFileSync("powershell.exe", ["-NoProfile", "-Command",
          `Get-CimInstance Win32_Process -Filter "ParentProcessId=${browserPid}" -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
        ], { stdio: "ignore" });
      } catch { /* ignore */ }
    }

    await rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    if (checkFootprint && footprintBefore !== null) {
      const footprintAfter = captureWindowsFootprint();
      assert.equal(
        footprintAfter,
        footprintBefore,
        "Windows Firefox footprint changed during isolated test run!"
      );
    }
  }

  try {
    const socket = await waitUntil(async () => {
      if (proc.exitCode !== null) {
        throw new Error(`Firefox exited early with code ${proc.exitCode}`);
      }
      try {
        return await new Promise((resolve, reject) => {
          const s = net.createConnection(marionettePort, "127.0.0.1");
          s.once("connect", () => resolve(s));
          s.once("error", reject);
        });
      } catch {
        return null;
      }
    }, "Marionette TCP connection", 20000);

    client = new MarionetteClient(socket);
    await client.hello;

    const session = await client.send("WebDriver:NewSession", {
      pageLoadStrategy: "eager",
      webSocketUrl: true
    });
    const browserVersion = session.capabilities.browserVersion;
    const wsUrl = session.capabilities.webSocketUrl;
    assert.ok(wsUrl, "Expected WebDriver BiDi webSocketUrl from isolated Firefox");

    // Doctor: verify we attached strictly to OUR disposable profile (never Zen or another instance).
    await client.send("Marionette:SetContext", { value: "chrome" });
    browserPid = (await client.send("WebDriver:ExecuteScript", {
      script: 'return Services.appinfo.processID;',
      args: []
    })).value;
    const reportedProfile = (await client.send("WebDriver:ExecuteScript", {
      script: 'return Services.dirsvc.get("ProfD", Ci.nsIFile).path;',
      args: []
    })).value;
    assert.equal(
      await realpath(reportedProfile),
      await realpath(profileDir),
      "Doctor check failed: Marionette attached to unexpected profile directory"
    );
    const proxyHost = (await client.send("WebDriver:ExecuteScript", {
      script: 'return Services.prefs.getStringPref("network.proxy.ssl") + ":" + Services.prefs.getIntPref("network.proxy.ssl_port");',
      args: []
    })).value;
    assert.equal(proxyHost, "127.0.0.1:1", "Doctor check failed: deny-by-default proxy not active");

    await client.send("WebDriver:SetWindowRect", { width, height });

    if (darkTheme) {
      await client.send("WebDriver:ExecuteAsyncScript", {
        script: `
          const done = arguments[arguments.length - 1];
          (async () => {
            try {
              const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
              const theme = await AddonManager.getAddonByID("firefox-compact-dark@mozilla.org");
              if (theme) await theme.enable();
            } catch (e) { /* keep pref-based dark mode */ }
            done(true);
          })();
        `,
        args: []
      });
    }

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.id && bidiCalls.has(msg.id)) {
        const call = bidiCalls.get(msg.id);
        bidiCalls.delete(msg.id);
        if (msg.type === "error") call.reject(new Error(`${msg.error}: ${msg.message}`));
        else call.resolve(msg.result);
      } else {
        for (const fn of bidiHandlers) fn(msg);
      }
    };

    const bidi = (method, params) => new Promise((resolve, reject) => {
      const id = ++bidiId;
      bidiCalls.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

    return {
      binary,
      source,
      browserVersion,
      profileDir,
      tempRoot,
      setContext: value => client.send("Marionette:SetContext", { value }),
      exec: async (script, args = []) => (await client.send("WebDriver:ExecuteScript", { script, args })).value,
      execAsync: async (script, args = []) => (await client.send("WebDriver:ExecuteAsyncScript", { script, args })).value,
      navigate: url => client.send("WebDriver:Navigate", { url }),
      getTitle: async () => (await client.send("WebDriver:GetTitle", {})).value,
      findElement: async (using, value) => {
        const res = await client.send("WebDriver:FindElement", { using, value });
        return Object.values(res.value)[0];
      },
      clickElement: id => client.send("WebDriver:ElementClick", { id }),
      performActions: actions => client.send("WebDriver:PerformActions", { actions }),
      installAddon: async addonPath => (await client.send("Addon:Install", { path: addonPath, temporary: true })).value,
      setWindowSize: (w, h) => client.send("WebDriver:SetWindowRect", { width: w, height: h }),
      screenshot: async (filePath, elementId = null) => {
        const params = elementId ? { id: elementId } : {};
        const res = await client.send("WebDriver:TakeScreenshot", params);
        await writeFile(filePath, Buffer.from(res.value, "base64"));
      },
      evalSidebar: async frameBody => {
        await client.send("Marionette:SetContext", { value: "chrome" });
        const res = await client.send("WebDriver:ExecuteAsyncScript", {
          script: `
            const [body, done] = arguments;
            const inner = document.getElementById('sidebar')?.contentDocument?.getElementById('webext-panels-browser');
            if (!inner) return done(null);
            const mm = inner.messageManager;
            const tag = 'summarizer-sidebar-' + Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
              mm.removeMessageListener(tag, onMsg);
              done(null);
            }, 3000);
            const onMsg = msg => {
              clearTimeout(timer);
              mm.removeMessageListener(tag, onMsg);
              done(msg.data);
            };
            mm.addMessageListener(tag, onMsg);
            const script = 'try { const __res = (() => {' + body + '})(); sendAsyncMessage(' + JSON.stringify(tag) + ', __res); } catch (e) { sendAsyncMessage(' + JSON.stringify(tag) + ', { __error: String(e) }); }';
            mm.loadFrameScript('data:text/javascript,' + encodeURIComponent(script), false);
          `,
          args: [frameBody]
        });
        if (res.value && res.value.__error) {
          throw new Error(`Sidebar eval error: ${res.value.__error}`);
        }
        return res.value;
      },
      bidi,
      onBidiEvent: fn => bidiHandlers.add(fn),
      close: () => cleanup(true)
    };
  } catch (err) {
    await cleanup(false);
    throw err;
  }
}
