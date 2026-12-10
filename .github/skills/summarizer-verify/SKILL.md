---
name: summarizer-verify
description: Verify the YouTube Gemini summarizer's Firefox sidebar, 3-way detail selector, context menu and prompt delivery without a full Firefox installation, geckodriver, Zen, or a Google account.
metadata:
  bridge-roles: verify
---

# Zero-footprint Firefox extension verification

## Launch

Run from the checkout with Node 22+ and Playwright's isolated Firefox build (no full Firefox installation, no `geckodriver`, no npm dependencies in the repo, and zero contact with Zen):

```powershell
node .github\skills\summarizer-verify\run-all.mjs
```

This runs:
1. **Tier 1 (`node --test .github/tests/extension.test.mjs`)**: fast zero-browser unit and state-machine tests for prompts, URL/title utilities, storage overrides, legacy prompt recovery, and background request lifecycle.
2. **Tier 2 (`smoke.mjs`)**: real Firefox WebExtension E2E with the sidebar open.
3. **Tier 3 (`START_CLOSED=1 smoke.mjs`)**: the same E2E journey starting with the sidebar closed.

The harness auto-discovers Playwright's isolated Firefox (`%LOCALAPPDATA%\ms-playwright\firefox-*` on Windows, `~/.cache/ms-playwright/firefox-*` on Linux, `~/Library/Caches/ms-playwright/firefox-*` on macOS) and talks directly to Firefox's built-in Marionette TCP + WebDriver BiDi WebSocket. If Playwright's isolated Firefox is missing on a fresh machine, install only that non-registering test binary (never a system Firefox installer):

```powershell
npx --yes playwright@latest install firefox
```

Optional environment variables for `smoke.mjs`:
- `START_CLOSED=1`: close the sidebar after install before running the journeys.
- `DARK_THEME=1`: run Firefox in built-in Dark Theme to test dark-mode sidebar and options UI.
- `CAPTURE_SCREENSHOTS=<dir>`: save PNG screenshots of the Firefox sidebar selector and options page into `<dir>`.
- `FIREFOX=<path>`: override the isolated Firefox binary (any Zen executable is explicitly refused).

## Doctor

Stop on a failing check. Before running any test action, `lib/firefox-harness.mjs` verifies:
- The chosen binary is not Zen.
- Firefox's reported `ProfD` matches the freshly created disposable profile inside OS temp.
- The non-loopback HTTPS proxy points at the closed loopback port `127.0.0.1:1` (fail-closed offline).
- Anti-update and anti-registration preferences are set so Firefox never creates shortcuts, scheduled tasks, or user profiles.
- On Windows, the **Windows Cleanliness Guard** snapshots Start Menu `*Firefox*` shortcuts, `*Firefox*` Scheduled Tasks, `%APPDATA%\Mozilla\Firefox`, `%LOCALAPPDATA%\Mozilla\Firefox`, and `HKCU:\Software\Mozilla` before launch and after shutdown and fails if anything changed.

## Drive

`smoke.mjs` temporarily loads a fixture copy of the add-on (replacing only `https://gemini.google.com` with a local loopback receiver). Firefox BiDi intercepts `https://www.youtube.com` deterministically offline, and the harness reads and clicks inside the real out-of-process sidebar (`#webext-panels-browser`):
- Clicks the address-bar icon on Video A, verifies the 3-way selector (`Brief`, `Standard`, `Deep`) gates sending until clicked, chooses **Brief**, and verifies the exact Brief prompt is sent.
- Clicks the address-bar icon on Video B, verifies **Brief** is remembered as `Last used`, chooses **Deep**, and verifies the exact Deep prompt is sent.
- Opens the selector for Video D, immediately switches to Video E before choosing, chooses **Standard**, and confirms Video D never sends.
- Opens `options.html`, verifies all 3 tabs, tests missing `{videoUrl}` rejection, and saves a multiline custom **Standard** prompt.
- Right-clicks a YouTube listing thumbnail in Firefox's real context menu, chooses **Summarize with Gemini**, verifies the sidebar shows the thumbnail title (not the page title) and `Custom prompt` for Standard, and sends it.
- Opens an ordinary provider tab and a replayed `yt_summary` URL and confirms neither sends anything.

See the [feature map](features/README.md); update it when changing a journey.

## Evidence

Capture stdout and the native exit status. A pass prints all unit test results, every E2E journey pass, and `PASS Doctor cleanliness guard: zero Windows footprint`. The loopback fixture cannot track changes to Gemini's live web UI (prompt box and Send button); after any Gemini UI change, also verify a live reply in a real browser with permission first.

## Cleanup

`firefox-harness.mjs` quits Firefox cleanly from chrome context (`eAttemptQuit`), cleans up any child PIDs of its own `browserPid`, closes the loopback receiver, removes only its disposable temp profile and fixture copy, and asserts the Windows Cleanliness Guard. Never stop a browser by process name.
