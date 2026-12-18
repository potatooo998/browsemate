# Browsermate for Firefox

A lightweight Linux-friendly Firefox extension with a sidebar for asking about webpages and carrying out browser tasks. Plain JavaScript, HTML and CSS; no local AI model or subscription to this app. Gemini and OpenRouter run entirely in the extension; ChatGPT sign-in uses a small local Node.js helper.

## Try it

1. Open Firefox and enter `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on…** and choose `manifest.json` from this folder (or the supplied `browsermate-firefox.zip`).
3. Open an ordinary website. Click Browsermate in the Extensions menu, or press **Alt+Shift+B** to open the sidebar.
4. In Settings choose **OpenRouter** for account sign-in, **ChatGPT · my plan** after installing the helper (below), or **Gemini** with your AI Studio API key. Choose a model before asking.
5. Choose **Ask about page** or **Do a task**, enter your instruction, and click the green button. **Enter** also starts it; **Shift+Enter** adds a new line.

This is an unsigned development extension. Firefox's temporary install lasts until restart; load it again afterward. Permanent installation in standard Firefox requires Mozilla signing, which has not been performed. No browser security preferences need to be disabled. See [Mozilla's temporary installation instructions](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/).

## What it does

- **Ask about page:** reads visible page text and controls and streams your selected provider’s answer. Enable **Include screenshot** for diagrams, pictures, canvas text or other visual questions.
- **Do a task:** reads the current page, chooses one action, performs it, then checks the resulting page. Supported actions: click ordinary buttons/links, replace text in fields, select dropdown options, scroll, navigate to HTTP(S) URLs and go back.
- Shows a green click marker, progress, activity log, AI call count and reported token usage. It controls page elements, not your physical OS mouse pointer.
- Tasks are limited to **8 AI decisions** and one tab. A tab switch or Stop cancels the task. It never follows you to a different active tab.
- Flags likely consequential actions (purchases, sending, deleting, form submissions and account changes) for confirmation, using both the model and local checks. Detection cannot cover every custom website. Enable **Review every action** to approve every click, edit and navigation. Passwords, payment details and verification codes must be entered manually.

For an ordinary visible video on the page, choose **Do a task** and type `Play this video`. When exactly one compatible video is visible, Browsermate can try playback directly without calling Gemini or sending page data. If Firefox blocks playback, click the player manually. Embedded iframe players and sites with custom playback controls are not guaranteed. **Review every action** keeps the regular review workflow instead of this shortcut.

For YouTube, try `Play a video about Python lists on YouTube` in **Do a task** mode. Browsermate searches YouTube in the current tab, checks the visible results for a matching title, opens it, and checks whether playback starts. This shortcut does not call Gemini. It does not handle consent, sign-in, ads, or browser autoplay restrictions for you. If **Review every action** is enabled, Browsermate uses the regular review workflow instead.

## Speed and quota

Text-only mode is the default and fastest. The prompt stays at the bottom while answers scroll above it. The first response chunk displays immediately; later updates are batched briefly to reduce sidebar redraws. Browsermate cannot control Gemini's network or model latency. It sends a compact description of the visible page, without taking periodic screenshots. If selected, a screenshot is captured only when a question or action step needs it. This replaces the earlier desktop screenshot design: the browser can read page text directly.

There are **no background AI calls or background screenshots**. Ask mode uses one AI request. Task mode can use up to eight, depending on the number of steps. Stop aborts the local request; Google may still count a request already received. Errors never trigger automatic retries or paid-model fallback.

The default model is `gemini-4-hydrogen` with low thinking effort. **Think deeper** uses high effort and usually takes longer. Settings allow a Gemini model ID supporting images, thinking levels and structured output. [Google documents Hydrogen's capabilities](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen) and its [free tier](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen). Availability and quotas depend on your API project. These docs were checked December 17, 2026.

Use a project **without billing** if you want free-only access. The extension cannot determine your project's billing tier; a paid project's key can incur normal API charges. No exact speed or unlimited free quota is promised.

## Data and permissions

- Reads only the active task tab when explicitly requested. Firefox requires broad website access (`<all_urls>`) for reliable screenshot capture across navigation; the app itself restricts reading and actions to HTTP(S) webpages. It has no always-running content scripts and no capture timer.
- Sends the instruction, visible page text/control descriptions, recent action results, and optional screenshot to the selected provider: Google, OpenRouter and its selected model provider, or OpenAI via the local helper, over HTTPS. No Browsermate relay server is used. Google's free tier may use content to improve its products; see [Google's terms](https://aistudio.google.com/docs/terms).
- API key is held in the extension background process, never exposed to webpage scripts, saved to extension storage or placed in request URLs. The chosen model and Pause/Resume preference are saved.
- Chat history keeps up to 20 completed exchanges in memory. It survives closing and reopening the sidebar, but not restarting Firefox or reloading the extension. Saved chats are not sent as context to Gemini. Use **Chat history → Clear history** to remove them; screenshots are not retained. Browser/OS memory management may use swap.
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

In Settings choose **OpenRouter**, sign in on OpenRouter’s own page, and pick a model. Gemini remains available with your existing API-key workflow. OpenRouter uses its own balance, not the allowance in ChatGPT, Claude or Gemini subscriptions. Paid models are hidden by default and require enabling them and explicitly selecting a model. Browsermate suggests a small key limit and expiry on the consent screen. Your prompt and page context are sent to OpenRouter and its selected model provider when you run a request. The authorization key stays in memory, not in preferences or chat history. Sign in again after a browser restart; disconnect locally and revoke the generated key from OpenRouter if desired. Screenshots require an image-capable model; browser task mode requires a model labeled Tasks.

## Use your own ChatGPT plan on Linux

From the extension source folder, run `bash native/install-chatgpt-helper.sh` (Node 20+ and xdg-open required; no sudo). This registers Browsermate’s helper for this Linux user. Reload the Firefox add-on. Under Settings, choose **ChatGPT · my plan**, click **Continue with ChatGPT**, approve Firefox’s helper permission, and complete the official OpenAI sign-in yourself. Pick a model from your account. **Think deeper** asks for higher reasoning effort; availability and usage depend on the model and plan. This integration supports page questions, optional JPEG screenshots and structured browser actions, subject to the selected model’s capabilities. Actions use the same local validation and confirmation rules as the other providers. OpenAI plan credentials stay in the local helper’s memory; only non-secret registration metadata is saved locally, and the browser never receives the token. Sign in again after restarting Firefox or when the session expires. No API key or provider fallback is used.


## Google account credits

Browsermate is not part of Google’s [eligible-agent Ultra sign-in pilot](https://blog.google/innovation-and-ai/technology/developers-tools/google-ai-ultra-eligible-coding-agents/), so signing in to the Gemini website does not connect this extension to your subscription allowance. Eligible Pro/Ultra subscribers can instead [claim Google Cloud credits in AI Studio](https://blog.google/innovation-and-ai/technology/developers-tools/google-cloud-credits-gdp-ai-studio/) and use a key from the linked project. This requires Google’s billing setup and can incur charges beyond promotional credits; review it on Google’s page.

## Sign-in troubleshooting (0.1.10)

- Reload Browsermate in `about:debugging#/runtime/this-firefox` after updating these files. Check that the sidebar shows version 0.1.10.
- OpenRouter: the Firefox OAuth options and callback handling have been corrected. Finish login in the window it opens. **Cancel connection** or **Pause** releases a pending attempt immediately; close its old login window before retrying. Attempts expire after four minutes. No code from a canceled attempt is exchanged.
- ChatGPT: reinstall the updated helper, then reload the extension. **Check connection** tests reachability without using credits. **Refresh account models** retries model loading without making you sign in again. If the session ended, sign in again. Use **Start fresh sign-in** only when changing account or recovering an invalid registration.
- [OpenAI’s official sign-in guide](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) governs account eligibility and consent. [OpenRouter’s OAuth flow](https://openrouter.ai/docs/guides/overview/auth/oauth) issues a scoped account key using your own balance. Access tokens and keys stay in memory; no account passwords are handled by Browsermate.
- Automated tests use synthetic OAuth callbacks and mocked model responses. A successful live sign-in and inference still require your own consent and an eligible account; those cannot be certified by the mock tests.

Verification for 0.1.10: 38 automated checks passed; real Firefox completed a local simulated OAuth redirect, loaded the model picker, and canceled a pending attempt without exchanging its code. The browser-action smoke test passed. The installed helper reached OpenAI sign-in and JWKS (HTTP 200) and the API endpoint (expected unauthenticated HTTP 401). No personal account sign-in or paid inference was performed during verification.


## Copy an error report (0.1.11)

If OpenRouter fails, open **Last error details → Copy error details** and paste the report when requesting help. The report identifies the failing stage (sign-in code exchange, model list, or AI request), selected model, HTTP status, provider error code/message, limit source, request ID and retry/reset headers when supplied. Streaming errors are captured too. The last report survives closing the sidebar but is kept only in memory for this Firefox session. If clipboard permission is unavailable, the report is selected so you can press Ctrl+C.

Browsermate omits request bodies, screenshots and arbitrary response fields, masks known credentials and supplied request text, and displays the report as plain text. Review provider messages before sharing. No report is automatically uploaded.

The previous “This OpenRouter model is rate-limited” message was Browsermate’s generic label for HTTP 429 during inference. It did not identify the exact cause and did not mean sign-in had failed. OpenRouter or an upstream model provider may impose the limit. The old response body was discarded, so reproduce the error once with this version to collect its explanation. “No fallback” describes Browsermate’s settings: automatic retries and alternate-provider/model requests remain disabled. A new key does not necessarily remove an account or provider rate limit. Follow any Retry-After or reset information in the report; billing failures (402) and authentication failures (401) now have distinct guidance.

Verification: 43 automated tests passed, including HTTP 429 diagnostics, secret redaction, authentication/credit/routing failures, network errors, sign-in errors and mid-stream errors. An isolated Firefox test verified a simulated 429 reaches the visible report, copy and manual-copy fallback work, and the report survives reloading the sidebar. No live inference or user credits were used.
