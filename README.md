# Browsermate

## Install Browsermate 0.1.42

### Chrome and Chromium

1. Download [Browsermate for Chrome](Browsermate-Chrome-0.1.42.zip) and extract it to a folder you plan to keep.
2. Open `chrome://extensions`, turn on **Developer mode**, then choose **Load unpacked** and select the extracted folder containing `manifest.json`.
3. On a website, click Browsermate in the toolbar or press **Alt+Shift+M** to open the side panel. This build requires Chrome 116 or a compatible Chromium browser.

### Firefox

1. Download [Browsermate for Firefox](Browsermate-Firefox-0.1.42.zip) and extract it.
2. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…**, then select the extracted `manifest.json`. Load it again after restarting Firefox.
3. On a website, open Browsermate from the Extensions menu or press **Alt+Shift+B**.

### Connect a model

Open **Settings → AI provider** and choose one of the following.

| Provider | Setup |
| --- | --- |
| **ChatGPT through Codex** | On Linux Firefox, install Codex CLI and Python 3. From the extracted Firefox folder, run `python3 -I native/chatgpt.py --install`. Reopen the sidebar, choose **Sign in with ChatGPT**, select a GPT model, and click **Use this model**. Model and Fast tier availability depend on your account and workspace. |
| **OpenRouter** | Sign in through OpenRouter and select a compatible free model. The model list filters for task and vision capabilities. |
| **Gemini** | Add a Google AI Studio API key and select a model or enter a compatible model ID. |

To keep OpenRouter and Gemini credentials between sessions on Linux, install the included keyring helper from the extracted extension folder with `python3 -I native/keyring.py --install`. It requires Python 3 and `secret-tool`. If the keyring is unavailable, the sidebar labels connections as session-only. Use **Disconnect** or **Sign out** to remove local access.

Browsermate is a browser sidebar that uses GPT through ChatGPT and Codex on Linux Firefox to answer questions about the current page and guide browser tasks. You can also connect OpenRouter or Gemini on either browser.

## Ask about a page

- Summarize articles, explain key ideas, find a detail, or ask a follow-up using fresh page context. The sidebar keeps recent exchanges visible for the session and lets you clear them.
- Use **Choose page** to work with another website tab in the same window. Use **Screenshot** for diagrams or other visual content when the model supports images.
- Press **Enter** to send and **Shift+Enter** for a new line. Use **Think** to request deeper reasoning on compatible models.

## Run browser tasks

- **Navigate and manage tabs.** Open a URL or search from a blank tab. Open, switch, duplicate, reload or close tabs using their names or numbers.
- **Interact with pages.** Click links and buttons, open menus, scroll, edit fields, choose dropdown options and toggle controls. Browsermate can use controls as soon as they are visible and enabled.
- **Run several steps in one request.** Give a sequence or a goal. The runner tracks each step and checks results against the current page, such as a retained field value, confirmation message or changed URL. It verifies an uncertain outcome before repeating an action.
- **Reply when details are missing.** Answer the sidebar’s clarification prompt to resume the unfinished step. A separate draft stays in the composer. Browsermate can add clearly labeled sample text to creative draft fields when asked. Enter credentials, verification codes and other sensitive details on the website.
- **Search and play videos.** Try “Open a new tab, search YouTube for red pandas and play one.” Browsermate checks visible titles, skips sponsored matches and verifies playback. It can also start or verify a compatible video already on the page.
- **Draft and send in WhatsApp Web.** Give the exact contact and message. Browsermate checks the chat and composer, preserves existing drafts, and asks for approval by default before sending. It checks for the outgoing message after the send.
- **Work with visible code.** On supported LeetCode pages, Browsermate can read the problem and starter code and propose an edit for review in an accessible Monaco editor. Run and Submit use the task approval rules.

## Use the voice assistant

1. Enable **Settings → Voice assistant**. Choose a microphone and use **Test microphone** for a three-second local sound check.
2. Pick **Ask about page** or **Do a task**, tap the microphone and speak. Pause briefly or tap again to finish. Use **Cancel** or **Escape** to discard the recording.
3. Clear commands can send after transcription. Uncertain or corrected wording stays editable in the composer so you can check it before sending. The usual task review rules apply.
4. Select **Play reply** to hear a response using a system voice. Use **Stop audio** or **Escape** to stop.

Speech recognition runs locally. Built-in Whisper supports offline transcription. On Linux, run `python3 -I native/install_voice.py` from the extracted folder to install the optional helper. It uses Moonshine Small Streaming for English partial transcripts and multilingual Whisper Base for other languages. Browsermate discards microphone audio after processing. The selected provider receives the submitted text and relevant page context.

## Privacy and action review

- **Tasks start with text and controls.** Browsermate checks visible labels, menus, dialogs, selected options and accessible open shadow roots. If four text retries fail to identify a target, **Share once** lets you approve a single screenshot for a compatible model. The prompt names the website and provider. Visible sensitive inputs block capture.
- **Action approval is separate from screenshot permission.** Browsermate asks before likely consequential actions by default. **Review every action** adds per-step oversight. **Auto-approve all task actions** is off by default and leaves screenshot consent separate.
- **You can pause or stop a task.** Stop takes effect for remaining steps. Completed actions stay visible in **Activity**. Keep the task’s tab active and complete sign-in or consent on the website.
- **Provider use is visible.** Requests can include your instruction, visible page context, task history and any approved image. OpenRouter stays on eligible free routes with no automatic paid fallback. If its model list cannot refresh, Browsermate labels the previous list. Internal browser pages and other protected pages are outside the task runner’s reach.

## Turbo mode, GPT integration and diagnostics

- **Turbo** handles clear navigation, search, playback and control actions locally. The selected model handles decisions that need page context. Browsermate can validate a small group of independent edits in a single pass, with approval checks still applied.
- **ChatGPT on Linux Firefox** uses a native helper to connect to the Codex app server. Each GPT request gets a fresh isolated thread. Turbo can reuse the connection for up to 60 idle seconds. Supported models can offer an optional Fast tier for task requests, which may use more plan allowance or credits.
- **Activity** shows the steps executed, model calls and timings, requested reasoning effort, Codex setup when available, browser waits, review time and retries. **Copy error details** makes supported provider errors easier to diagnose.
- The [0.1.42 benchmark report](Browsermate-0.1.42-benchmarks.md) includes separate results for controlled browser runs and live model requests.

## Screenshots

These captures show the 0.1.42 Chromium sidebar in a controlled local demo. The model replies used for the action and screenshot examples were scripted.

| Screenshot | What it shows |
| --- | --- |
| [Home screen](screenshots/01-home.png) | The idle sidebar and page question shortcuts |
| [Action review](screenshots/02-review-action.png) | A pending Submit action awaiting approval |
| [Verified result](screenshots/03-verified-result.png) | The completed action and observed button state |
| [One-time screenshot permission](screenshots/04-share-once.png) | The site and provider shown before image sharing |

See the [Chrome guide](browsermate-chrome/README.md) or [Firefox guide](browsermate-firefox/README.md) for platform-specific configuration. The [eight-page feature PDF](Browsermate-OpenAI-8pages.pdf) is also in this folder.


## Source and development

| Directory | Contents |
| --- | --- |
| [browsermate-chrome](browsermate-chrome/) | Chromium side panel, Manifest V3 worker, task runner and native helpers |
| [browsermate-firefox](browsermate-firefox/) | Firefox sidebar, task runner, Codex integration, native helpers and Firefox tests |
| [chrome-tests](chrome-tests/) | Chromium task, navigation and voice tests |

Load the corresponding source directory using the browser instructions above. The deterministic tests can run without provider credentials.

```sh
node --test browsermate-firefox/tests/*.test.cjs chrome-tests/commands.cjs chrome-tests/task-recovery.cjs chrome-tests/voice-flow.cjs
python3 -I browsermate-firefox/tests/chatgpt-host.py
```

The browser smoke tests require Playwright and a Chromium executable. The bundled voice assets include their upstream license notices in each extension's `voice/` directory.
