// Enters and sends the summary prompt in the Gemini page this add-on opened.
//
// Gemini's signed-in interface ignores the X-Firefox-Gemini prompt header that
// Firefox's built-in chatbot uses, so the prompt is entered in the page instead.
// Only a page opened by the add-on has the one-time yt_summary id, and the
// background script hands out each prompt once, so other Gemini pages and
// reloads are never touched.
(() => {
  if (window.top !== window) return;
  const id = new URLSearchParams(location.search).get("yt_summary");
  if (!id) return;

  const status = step => browser.runtime.sendMessage({action: "summarizerStatus", step}).catch(() => {});
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const shown = el => !!el && el.isConnected && el.getClientRects().length > 0;
  const EDITORS = [
    'rich-textarea [contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    "textarea"
  ].join(",");
  const findEditor = () => [...document.querySelectorAll(EDITORS)].find(shown);
  const textOf = el => (el instanceof HTMLTextAreaElement ? el.value : el.innerText || "").trim();
  const describe = button => [
    button.getAttribute("aria-label"), button.getAttribute("title"),
    button.getAttribute("data-test-id"), button.getAttribute("mattooltip")
  ].filter(Boolean).join(" ");
  const findSend = () => [...document.querySelectorAll("button")].find(button =>
    shown(button) && !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
    /\bsend\b|submit/i.test(describe(button)));
  const conversationStarted = () =>
    /^\/app\/[\w-]+/.test(location.pathname) || !!document.querySelector("user-query");

  async function waitFor(find, ms) {
    const deadline = Date.now() + ms;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) return null;
      await sleep(150);
    }
  }

  // Returns how the prompt went in, or "" if it could not be entered.
  function enter(editor, prompt) {
    editor.focus();
    if (editor instanceof HTMLTextAreaElement) {
      editor.value = prompt;
      editor.dispatchEvent(new Event("input", {bubbles: true}));
      return textOf(editor) ? "textarea" : "";
    }
    // The sidebar may not have keyboard focus, so put the selection in the box explicitly.
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand("insertText", false, prompt);
    if (textOf(editor)) return "insertText";
    // Rich editors take pasted text through their own paste handler.
    const data = new DataTransfer();
    data.setData("text/plain", prompt);
    editor.dispatchEvent(new ClipboardEvent("paste", {clipboardData: data, bubbles: true, cancelable: true}));
    if (textOf(editor)) return "paste";
    // Last resort: write the text and announce it; editors watch their DOM for changes.
    editor.textContent = prompt;
    editor.dispatchEvent(new InputEvent("input", {bubbles: true, inputType: "insertText", data: prompt}));
    return textOf(editor) ? "direct" : "";
  }

  async function run() {
    const check = await browser.runtime.sendMessage({action: "checkPendingPrompt", id});
    if (!check || !check.valid) return;
    const editor = await waitFor(findEditor, 30000);
    if (!editor) return status("prompt box not found");
    if (conversationStarted()) return status("conversation already started");
    const reply = await browser.runtime.sendMessage({action: "claimPrompt", id});
    if (!reply || !reply.prompt) return;
    const how = enter(editor, reply.prompt);
    if (!how) return status("prompt could not be entered");
    const send = await waitFor(findSend, 10000);
    if (send) {
      send.click();
    } else {
      editor.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true}));
    }
    const sent = await waitFor(() => conversationStarted() || !textOf(editor), 10000);
    status(`${sent ? "sent" : "send did not start a conversation"} (entered by ${how}, ${send ? "Send button" : "Enter key"})`);
  }

  run().catch(error => status("error: " + error.message));
})();
