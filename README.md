# YouTube Video Summarizer with Gemini

<p align="center">
  <a href="https://addons.mozilla.org/en-US/firefox/addon/gemini-yt-video-summarizer/">
    <img src="https://img.shields.io/badge/Get_the_Firefox_Add--on-FF7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white" alt="Get the Firefox Add-on">
  </a>
  <a href="https://github.com/TimStewartJ/yt-gemini-vid-summarizer/actions/workflows/package-extension.yml">
    <img src="https://github.com/TimStewartJ/yt-gemini-vid-summarizer/actions/workflows/package-extension.yml/badge.svg" alt="Package Firefox Extension status">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-green.svg" alt="MIT License">
  </a>
</p>

<p align="center">
  <a href="https://addons.mozilla.org/en-US/firefox/addon/gemini-yt-video-summarizer/"><strong>Install from Firefox Add-ons</strong></a>
</p>

<p align="center">
  <a href="https://timstewartj.com/assets/images/thumbnails/YtExtensionHero.webm">
    <img src=".github/readme/hero-preview.png" width="900" alt="Demo preview showing a YouTube video and Gemini open in Firefox's sidebar">
  </a>
  <br>
  <sub>Click the preview to watch the short demo.</sub>
</p>

A focused Firefox add-on that opens Gemini in the sidebar with a YouTube video URL already added to your summary prompt. It is meant for quickly getting the gist of a video while keeping your browser flow intact.

## What it does

- Opens a clean 3-way **Level of Detail** selector (**Brief**, **Standard**, **Deep**) in Firefox's sidebar before sending to Gemini.
- Works from both the address-bar icon on YouTube video pages and right-clicking thumbnails or links anywhere on YouTube.
- Ships three grounded default prompts tailored to each detail level, all customizable independently in Options.
- Leaves YouTube alone: it does not mark videos as watched, click YouTube controls, or change your recommendations.

## Install

Install the listed version from Mozilla Add-ons:

[![Get the Firefox Add-on](https://img.shields.io/badge/Get_the_Firefox_Add--on-FF7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/en-US/firefox/addon/gemini-yt-video-summarizer/)

## How to use it

### From a YouTube video page

1. Open a YouTube video in Firefox.
2. Click the extension icon in the address bar.
3. Pick **Brief**, **Standard**, or **Deep** in the sidebar to open Gemini and send that level's prompt.

### From a YouTube thumbnail

1. Right-click a YouTube video thumbnail or link.
2. Choose **Summarize with Gemini**.
3. Pick a detail level in the sidebar to open Gemini and summarize that video.

### Customize the prompts

1. Click **Customize prompts** at the bottom of the sidebar (or open `about:addons` → **YouTube Video Summarizer with Gemini** → **Options**).
2. Switch between the **Brief**, **Standard**, and **Deep** tabs.
3. Edit any prompt template using `{videoUrl}` where the YouTube URL should be inserted, then click **Save changes**.

## Privacy

- The extension does not require data collection.
- It only handles YouTube video URLs needed for the summary workflow.
- It does not mark videos as watched.
- It does not modify your YouTube watch history or recommendations.

## Permissions

The extension requests these Firefox permissions:

- `activeTab` and `tabs`: detect the current YouTube page and open the sidebar workflow.
- `contextMenus`: add the right-click thumbnail action.
- `notifications`: confirm actions and show helpful status messages.
- `storage`: save your custom prompt template.
- `https://gemini.google.com/*`: enter and send the prepared prompt in the Gemini page the add-on opens in the sidebar. Each click's prompt can be used once; other Gemini tabs are left alone.

## Development

### Load locally

1. Clone the repository:

   ```bash
   git clone https://github.com/TimStewartJ/yt-gemini-vid-summarizer.git
   cd yt-gemini-vid-summarizer
   ```

2. Open Firefox and go to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...**.
4. Select `manifest.json` from this repository.

### Validate the extension

Run the full zero-footprint test suite (unit tests + isolated Playwright Firefox E2E with sidebar open and closed, requiring no full Firefox installation, no `geckodriver`, and no contact with your personal browser):

```bash
node .github/skills/summarizer-verify/run-all.mjs
```

See the [Firefox sidebar verification guide](.github/skills/summarizer-verify/SKILL.md) for options such as dark-mode runs and UI screenshot capture. Checking a live generated summary requires access to Gemini.

The repository does not require a package install for normal development. Use `web-ext` to lint and package the Firefox add-on:

```bash
npx --yes web-ext@latest lint --source-dir=. --ignore-files=README.md,LICENSE,.github/
npx --yes web-ext@latest build --source-dir=. --artifacts-dir=./dist --ignore-files=README.md,LICENSE,.github/ --overwrite-dest
```

### Project structure

- `manifest.json`: Firefox WebExtension manifest and permissions.
- `constants.js`: detail level definitions, three built-in prompts, and storage helpers.
- `background.js`: page action, context menu, two-phase sidebar selection state machine, and single-use Gemini prompt handoff.
- `content.js`: YouTube page integration for thumbnail/right-click URL and title detection.
- `content-scripts/url-utils.js`: YouTube video URL parsing and title cleanup helpers.
- `content-scripts/gemini-submit.js`: claims and submits the one-time prompt in the Gemini sidebar page.
- `sidebar.html` and `sidebar.js`: 3-way Level of Detail selector sidebar UI.
- `options.html` and `options.js`: 3-tab prompt customization settings.

## Release workflow

Publishing to [addons.mozilla.org](https://addons.mozilla.org/) is handled by GitHub Actions and documented in [`.github/RELEASE_WORKFLOW.md`](.github/RELEASE_WORKFLOW.md).

At a high level:

1. Run the **Prepare Release** workflow with a `patch`, `minor`, or `major` bump.
2. Review and merge the generated release PR.
3. Create and push the annotated `vX.Y.Z` tag from the merged `main` commit.
4. The tag-triggered package workflow validates the tag and submits the listed version to AMO with `web-ext sign`.

AMO may still run validation or review before the version is public.

## Known limitations

- Firefox-only. Other browsers require a separate port.
- Requires access to Gemini in Firefox.
- Gemini availability and responses are handled by Google.
- YouTube and Gemini page changes can affect extension behavior.

## Contributing

Issues and pull requests are welcome. Please test changes in Firefox against regular YouTube video pages and thumbnail-heavy pages such as Home, Search, and channel pages.

## License

MIT. See [LICENSE](LICENSE).
