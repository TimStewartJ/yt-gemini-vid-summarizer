---
name: summarizer-verify
description: Verify the YouTube Gemini summarizer's Firefox sidebar, context menu and prompt delivery without accessing a Google account.
metadata:
  bridge-roles: verify
---

# Firefox sidebar smoke test

## Launch

Run from the checkout with Node 22+, release Firefox and Mozilla geckodriver on PATH. Set `FIREFOX` and `GECKODRIVER` to the actual executable paths if they are not on PATH. No npm dependencies or existing profile are needed.

```powershell
if (!$env:FIREFOX) { $env:FIREFOX = (Get-Command firefox -ErrorAction Stop).Source }
if (!$env:GECKODRIVER) { $env:GECKODRIVER = (Get-Command geckodriver -ErrorAction Stop).Source }
node .github\skills\summarizer-verify\smoke.mjs
```

The script launches its own headless Firefox and closes it after the run. `START_CLOSED=1` tests the same journey after closing the initial sidebar. An optional first argument points at an unpacked extension instead of the current directory.

## Doctor

Stop on a failing check. The runner verifies Firefox's reported profile lives directly inside the newly created temporary profile root, the non-loopback HTTPS proxy points at a closed loopback port, the extension has the expected add-on ID, and the extension's sidebar is open. It prints the actual browser version. Only its own loopback geckodriver, browser automation port and provider receiver are used.

## Drive

The script temporarily loads a copy of the add-on, replacing only the Gemini origin with the receiver. The receiver serves a stand-in prompt page: a prompt box and a Send button that posts the text back. Firefox BiDi supplies the YouTube pages; it cannot supply an extension sidebar document. The test drives the address-bar action twice without closing the sidebar, saves a multiline template in the options page, and chooses **Summarize with Gemini** in Firefox's real right-click menu. Finally it opens the provider in an ordinary tab and with a reused request id, neither of which may send anything. See the [feature map](features/README.md); update it when changing a journey.

## Evidence

Capture stdout and the native exit status. A pass has two distinct address-bar video IDs, the exact saved template for the third video, one sent prompt per click and nothing sent from the ordinary or replayed pages. The receiver records what the page actually sent, not just what the UI announced. The fixture cannot track changes to Gemini's real page (prompt box and Send button); after any Gemini UI change, also click the icon on a public video in a real browser and confirm a Gemini reply. That live check sends a prompt to Google, so get permission first.

## Cleanup

The runner's `finally` block ends its WebDriver session, stops its driver and loopback receiver, and removes only its disposable profile and fixture copy. Redirect output outside that folder to retain it. Do not stop a browser or driver by process name.
