# Browsermate for Firefox

A lightweight Linux-friendly Firefox extension with a sidebar for asking about webpages and carrying out browser tasks. Plain JavaScript, HTML and CSS; no local AI model or subscription to this app. OpenRouter and Gemini run entirely in the extension. A small Linux keyring helper remembers provider credentials across restarts. Without it, both logins work for the current session.

## Remembering connections (0.1.17)

On Linux, the included helper uses Python 3 and the libsecret `secret-tool` utility. If the helper has not been installed for this Linux account, run `python3 -I native/keyring.py --install` once from this folder. It installs a per-user Firefox native messaging host under `~/.local/lib/browsermate/` and registers it in `~/.mozilla/native-messaging-hosts/`. The helper allows the Browsermate extension ID and handles only the two provider entries.

Connect each provider once in **Settings**. The picker shows which connections are saved. Switching providers and pausing preserve both. Leave the Gemini key field empty to reuse its saved key. Select a provider and click **Disconnect** to remove its local key. Disconnect before uninstalling if you want to remove saved credentials. Linux keyring entries are shared by Browsermate installations under the same desktop account, including other Firefox profiles. Use separate OS accounts on shared machines.

If the desktop keyring is unavailable, Browsermate labels new logins as session-only. Unlock the keyring and reload Browsermate to recover saved credentials. Provider expiry or revocation still requires reconnecting. Disconnecting locally does not revoke a provider-issued key. You can [revoke an OpenRouter key](https://openrouter.ai/settings/keys) separately.

## Try it

1. Open Firefox and enter `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on…** and choose `manifest.json` from this folder.
3. Open an ordinary website. Click Browsermate in the Extensions menu, or press **Alt+Shift+B** to open the sidebar.
4. In Settings choose **OpenRouter** for account sign-in or **Gemini** with your AI Studio API key. Choose a model before asking.
5. Choose **Ask about page** or **Do a task**, enter your instruction, and click the send arrow. **Enter** also starts it; **Shift+Enter** adds a new line.

This is an unsigned development extension. Firefox's temporary install lasts until restart; load it again afterward. Permanent installation in standard Firefox requires Mozilla signing, which has not been performed. No browser security preferences need to be disabled. See [Mozilla's temporary installation instructions](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/).

## What it does

- **Ask about page:** reads visible page text and controls and streams your selected provider’s answer. Enable **Include screenshot** for diagrams, pictures, canvas text or other visual questions.
- **Do a task:** reads the current page, chooses one action, performs it, then checks the resulting page. Supported actions: click ordinary buttons/links, replace text in fields, select dropdown options, scroll, navigate to HTTP(S) URLs and go back.
- Shows a grayscale click marker, progress, activity log, AI call count and reported token usage. It controls page elements, not your physical OS mouse pointer.
- Tasks are limited to **8 AI decisions** and one tab. A tab switch or Stop cancels the task. It never follows you to a different active tab.
- Flags likely consequential actions (purchases, sending, deleting, form submissions and account changes) for confirmation, using both the model and local checks. Detection cannot cover every custom website. Enable **Review every action** to approve every click, edit and navigation. Passwords, payment details and verification codes must be entered manually.

For an ordinary visible video on the page, choose **Do a task** and type `Play this video`. When exactly one compatible video is visible, Browsermate can try playback directly without calling Gemini or sending page data. If Firefox blocks playback, click the player manually. Embedded iframe players and sites with custom playback controls are not guaranteed. **Review every action** keeps the regular review workflow instead of this shortcut.

For YouTube, try `Play a video about Python lists on YouTube` in **Do a task** mode. Browsermate searches YouTube in the current tab, checks the visible results for a matching title, opens it, and checks whether playback starts. This shortcut does not call Gemini. It does not handle consent, sign-in, ads, or browser autoplay restrictions for you. If **Review every action** is enabled, Browsermate uses the regular review workflow instead.

## Speed and quota

Text-only mode is the default and fastest. The prompt stays at the bottom while answers scroll above it. The first response chunk displays immediately; later updates are batched briefly to reduce sidebar redraws. Browsermate cannot control Gemini's network or model latency. It sends a compact description of the visible page, without taking periodic screenshots. If selected, a screenshot is captured only when a question or action step needs it. This replaces the earlier desktop screenshot design: the browser can read page text directly.

There are **no background AI calls or background screenshots**. Ask mode uses one AI request. Simple tasks normally use up to eight decisions, or 16 on LeetCode. Planned tasks can use up to 25 decisions plus retries. Stop aborts the local request; Google may still count a request already received. A failed task step can be retried up to seven times. Paid fallback is disabled.

The default model is `gemini-4-hydrogen` with low thinking effort. **Think deeper** uses high effort and usually takes longer. Settings allow a Gemini model ID supporting images, thinking levels and structured output. [Google documents Hydrogen's capabilities](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen) and its [free tier](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen). Availability and quotas depend on your API project. These docs were checked December 17, 2026.

Use a project **without billing** if you want free-only access. The extension cannot determine your project's billing tier; a paid project's key can incur normal API charges. No exact speed or unlimited free quota is promised.

## Data and permissions

- Reads only the active task tab when explicitly requested. Firefox requires broad website access (`<all_urls>`) for reliable screenshot capture across navigation; the app itself restricts reading and actions to HTTP(S) webpages. It has no always-running content scripts and no capture timer.
- Sends the instruction, visible page text/control descriptions, recent action results, and optional screenshot to the selected provider: Google or OpenRouter and its selected model provider, over HTTPS. No Browsermate relay server is used. Google's free tier may use content to improve its products; see [Google's terms](https://aistudio.google.com/docs/terms).
- Provider keys are held in the background process and saved in the Linux desktop keyring when available. Firefox preferences contain provider and model choices and pause state. Keys are excluded from sidebar state, logs and URLs.
- Chat history keeps up to 20 completed exchanges in memory. It survives closing and reopening the sidebar, but not restarting Firefox or reloading the extension. Saved chats are not sent as context to Gemini. Use **Clear history** at the top of the thread to remove them; screenshots are not retained. Browser/OS memory management may use swap.
- **Pause** in the sidebar header stops any active task, blocks new tasks and page capture, and leaves the add-on installed. A request already sent may still consume quota. **Resume** turns it back on.
- Password and payment inputs are not read or filled. Screenshots are omitted when a known sensitive input is visible. This is not general-purpose redaction: other information visible on the page may still be sent.
- AI responses cannot run arbitrary JavaScript. Actions are limited to an allowlist and current element references. Targets are checked again before clicks and edits. Page content is supplied as untrusted data.

## Limits

This first version handles ordinary HTML controls in the main page. Firefox internal pages, the add-on store, browser toolbar/address bar, operating-system dialogs, downloads/file uploads, CAPTCHA, canvas-only controls, closed shadow roots and controls inside iframes are not automated. Some sites reject synthetic clicks or input events; the extension should stop or request your help. Custom buttons that open a new tab are not followed automatically. It cannot guarantee correctness on every website.

The screenshot includes the visible page viewport, not the entire Linux monitor. For questions about an image, check **Include screenshot** before asking. Always review the page result of a browser task.

## Development checks

```sh
node --test tests/core.test.cjs
```

There are no npm dependencies. Unit tests use mock API responses and do not consume credits. A separate isolated Firefox integration test exercised installation, screenshot capture, text input, clicking, result verification, action approval/refusal and stopping on tab changes on a local fixture with a mock model. Live Gemini quality and latency require a real API key and were not measured.

## OpenRouter account sign-in

In Settings choose **OpenRouter**, sign in on OpenRouter’s own page, and pick a model. Gemini remains available with your existing API-key workflow. OpenRouter uses its own balance, not the allowance in ChatGPT, Claude or Gemini subscriptions. Only free OpenRouter models with active providers and compatible capabilities are listed; paid models are disabled. Browsermate suggests a $1 key limit and no expiry on the consent screen. Review both before authorizing. Your prompt and page context are sent to OpenRouter and its selected model provider when you run a request. The desktop keyring can restore the key after restarting Firefox. Screenshots require an image-capable model; browser task mode requires a model labeled Tasks.

## Copy an error report (0.1.11)

If OpenRouter fails, open **Last error details → Copy error details** and paste the report when requesting help. The report identifies the failing stage (sign-in code exchange, model list, or AI request), selected model, HTTP status, provider error code/message, limit source, request ID and retry/reset headers when supplied. Streaming errors are captured too. The last report survives closing the sidebar but is kept only in memory for this Firefox session. If clipboard permission is unavailable, the report is selected so you can press Ctrl+C.

Browsermate omits request bodies, screenshots and arbitrary response fields, masks known credentials and supplied request text, and displays the report as plain text. Review provider messages before sharing. No report is automatically uploaded.

The previous “This OpenRouter model is rate-limited” message was Browsermate’s generic label for HTTP 429 during inference. It did not identify the exact cause and did not mean sign-in had failed. OpenRouter or an upstream model provider may impose the limit. The old response body was discarded, so reproduce the error once with this version to collect its explanation. “No fallback” describes Browsermate’s settings: automatic retries and alternate-provider/model requests remain disabled. A new key does not necessarily remove an account or provider rate limit. Follow any Retry-After or reset information in the report; billing failures (402) and authentication failures (401) now have distinct guidance.

## Page selection and model settings (0.1.12)

Browsermate now resolves the current tab from the sidebar’s own Firefox window each time you submit. The background checks that the tab still matches before reading it. If a request arrives without a window ID, it uses the current window rather than the first active tab across all windows.

The **Page** label above the prompt shows the selected website’s hostname. Use **Choose page → Use this page** to select another website tab in the same Firefox window. This activates that tab; it does not silently control a background tab or a tab in another window. No screenshots or AI requests are made by the picker. Firefox internal pages, Reader View, extension pages and local files remain unsupported; their error reports now include the page scheme and tab/window IDs without the page URL.

**Use this model** now closes Settings and focuses the prompt after a successful selection. Invalid selections keep Settings open and show an error.

## Screenshot options (0.1.15)

Turn on **Screenshot** for the visible tab. With **Think** off, Browsermate tries to shrink large screenshots locally to a 1440-pixel long edge. Enable **Think** for full resolution when reading fine print.

* **OpenRouter** lists compatible vision models first and names image models with no active free provider. Selecting [Free Router](https://openrouter.ai/openrouter/free) lets OpenRouter pick a compatible free model per request. The provider can change and may include Gemma. The extension never switches a specific selection to Free Router. Provider availability and latency vary.
* **Google Gemini** offers 3.5 and 3.1 Flash-Lite presets with minimal thinking by default. Select a preset, enter a Google API key, and click **Save & test connection**. Use an unbilled project for [free-tier access](https://aistudio.google.com/docs/pricing). Quotas apply.

## Model availability

The direct ChatGPT provider and native helper source have been removed. New installations default to OpenRouter; existing Gemini selections still work.

The OpenRouter picker checks the current model catalog and each direct free model's provider metadata, with at most four metadata requests in parallel. It excludes models without active free providers. Questions need text output; tasks additionally require JSON mode or structured output; screenshots require image input. Switching mode or the screenshot option updates the picker. These checks send no prompts, page content or screenshots and do not make inference calls. The picker requests fresh data after sign-in, on reopening the sidebar or settings, and about every five minutes while settings are visible and idle. **Refresh list** checks immediately. If a refresh fails, the last list from this session is labeled as previous. If checks time out, verified results can still appear.

Requests are restricted to eligible free providers and capped at their advertised output limit. There are no automatic model switches or paid fallbacks. After an upstream shared-pool 429, missing-route 404, provider 502 or unavailable 503, the affected model is hidden for at least five minutes (longer when Retry-After requests it). The diagnostic records `model_hidden_until`. Reopen Settings to choose another model. Account authentication, credit errors and account-wide quota errors are reported separately and do not mark a particular model unavailable. Cooldowns are held in memory for this Firefox session.

Provider metadata is an availability signal, not a successful inference test. A listed model may still hit a free quota, provider outage, account restriction or rate limit. No model is advertised as guaranteed to work. See [OpenRouter's endpoint metadata API](https://openrouter.ai/docs/api/api-reference/endpoints/list-all-endpoints-for-a-model).

To apply this update, reload Browsermate from `about:debugging#/runtime/this-firefox`, reopen the sidebar and check for version **0.1.21**. Logins from older memory-only versions need to be saved once in this release.

## Conversation and coding tasks (0.1.16)

Messages appear in chronological order. The composer clears after a request is accepted and preserves a newer draft. Scroll up to pause following a streaming answer. Previous turns remain visible for this session and are not automatically shared with the model.

Open a LeetCode problem in Firefox, select **Do a task** and choose a task-capable model. For example, ask “Solve this problem in the selected language, run the examples and explain the result.” Keep the problem, starter code and test results visible. The model sees visible code and the editor language when available. The extension can replace code when a single visible Monaco editor exposes its API. Review the complete replacement before approving. Run and Submit controls require separate approvals when identified. On unsupported editors, the assistant is instructed to return a solution in chat. Check all generated code and results.

The 60 automated tests include simulated editor updates, stale edit rejection and invalid JSON actions. Live LeetCode integration and model inference have not been verified.

## Multi-step tasks (0.1.21)

In **Do a task**, describe the whole goal. Explicit sequences such as “find the documentation, then summarize the installation steps” request a plan first. For other requests the model can propose a plan when needed. Browsermate groups the work into two to six goals, sends one goal at a time with the original request, completed results and a fresh page observation, and records progress under **Activity**. The model checks the page and signals when each goal is complete. You can stop at any time.

Each subtask gets up to seven retries after the initial request. Browsermate reads the page again before retrying and shows the error and retry number below your prompt. Activity keeps the recent errors. This can send another screenshot if enabled and consume more provider quota. Browsermate does not retry denied approvals, invalid credentials, blocked requests or actions whose effects are uncertain. Long provider cooldowns still require waiting. **Ask about page** keeps its single-request behavior.
