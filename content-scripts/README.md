# Content Scripts

This directory contains the YouTube helper module and the Gemini prompt script.

## `url-utils.js`

**Purpose**: Core YouTube URL and video ID handling utilities.

**Key functions**:

- `watchUrl(url)` - Returns the canonical watch URL for a YouTube video, or `null` for a non-video link. Shared by the background and content scripts.
- `findVideoUrlFromElement(element)` - Finds the clicked video link or the video in its enclosing YouTube card. Does not scan unrelated cards.

**Dependencies**: None

**Global namespace**: `window.URLUtils`

## `gemini-submit.js`

Runs on `gemini.google.com`, but acts only on the page the add-on opened in the sidebar (marked by a one-time `yt_summary` id). It claims that click's prompt from the background script, enters it in Gemini's prompt box and clicks Send. Each prompt can be claimed once, so reloads and other Gemini tabs are untouched. Gemini's signed-in interface ignores Firefox's `X-Firefox-Gemini` prompt header, which is why the prompt is entered in the page.

## Loading order

YouTube pages load, in this order:

1. `content-scripts/url-utils.js`
2. `content.js`

Gemini pages load `content-scripts/gemini-submit.js` at `document_start`.

## Scope

The extension only detects YouTube video URLs and sends the summary prompt the user asked for. It does not automate YouTube UI actions or mark videos as watched.
