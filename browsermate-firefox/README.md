# Browsermate for Firefox

Browsermate is a Firefox sidebar for questions and browser tasks on Windows and Linux. Choose ChatGPT through Codex, OpenRouter, or Gemini.

## Faster tasks and replies

In regular windows, **+**, **Ctrl+T** (**Command+T** on Mac) and the Browsermate command `Open a new tab` open [Google](https://www.google.com/). If the browser asks about the new tab page, accept the change to keep Google. Opening a link or asking for a specific website still takes you directly there. Opening a new tab makes no AI request.

Try `Open new tab and search for ilayaraja songs and play one`. Browsermate searches YouTube, checks visible titles for a match, skips sponsored results and verifies playback. A clear match needs no AI call. For ambiguous titles, Browsermate can ask the selected model to choose from the visible results or ask you for a title. Ads, sign-in, consent prompts and browser playback restrictions can delay playback or require your help.

When Browsermate asks for clarification, type just the missing detail under the question and click **Reply** or press **Enter**. Use **Shift+Enter** for a new line. For instance, reply `Kyoto` when asked for a city, or `the second one` to distinguish two matching links. Keep the original tab and page open. Browsermate rechecks the page and continues the unfinished step. A separate draft in the main composer stays intact. **Dismiss** ends the exchange.

Replies may be shared with your selected provider as part of this request. Keep passwords, payment details and verification codes on the website. Action reviews and screenshot permissions still use their own buttons. In **Ask about page**, a follow-up reply sends fresh text context without resending the original screenshot.

Open **Activity** for total time, browser waiting, retries, model latency and requested reasoning effort. Routine Gemini decisions request minimal thinking on supported Flash-Lite models and low thinking on Hydrogen. **Think** still applies to complex decisions. Model selection and billing settings stay unchanged.

## Screenshot-free tasks

**Do a task** starts with visible page text and controls. Browsermate reads labels, selected options, menus, dialogs and accessible open shadow roots. It verifies results with the current URL, retained edits, control states, confirmation text or video playback. Turbo keeps routine decisions local where possible.

If the compact description leaves out a target, Browsermate checks the full available observation first. It can scroll to a matching control, look through a scrollable panel and wait for updates. After **four unsuccessful text retries** for a missing target or visual detail, an image-capable model can get one screenshot only if you choose **Share once**. The prompt names the website and provider. Review the visible page for private information. **Auto-approve all task actions** never approves sharing.

**Don’t share** stops at the blocker and keeps completed steps in Activity. For a sequence of explicit commands, **Edit task** can restore just the remaining steps when the current step has not started. Check any partial work before continuing. Browsermate never saves or automatically resends the image. Verification and recovery of uncertain actions use text only. A visible sensitive input blocks capture. A text-only model stays selected and may need your help.

**Ask about page** still has its own **Screenshot** checkbox. It applies only to that mode.

## Turbo mode

**Settings → Turbo mode** is on by default. It handles clear typed and voice commands for navigation, searches, playback and simple controls locally, even with **Think** on. Uncertain speech still goes to the composer for review. You can switch it off between tasks. Your browser profile remembers the setting. Approval preferences stay separate.

Try these commands on a page with matching visible controls.

- `Open the More menu then click Details`
- `Show the More menu then take me to Details`
- `Get more options then inspect their details`
- `Open YouTube and search for red pandas`
- `Fill these fields using Blue Sky for Title, Plan a hike for Description`
- `Set City to Kyoto then choose English from Language then click Details`
- `Expand the Details section` or `Scroll to the bottom`
- `Search YouTube for red pandas` or `Look up red pandas on Bing`

Supported commands can run with zero model requests, even without a connected provider. Local searches still send the query to the chosen search site. An explicit request to open Google, YouTube, Bing or DuckDuckGo and search there goes straight to that service’s results. Standalone web searches default to Google. Browsermate listens for the requested control to become available and checks the result on the page. If it cannot verify a command locally, it can consult your connected model or ask for help.

For a list of up to 20 exact “value for label” pairs, Turbo checks every visible target before starting. It verifies the previous edits before each change and checks the whole list again at the end. Existing text, ambiguous labels, conditional instructions and sensitive fields are excluded from this shortcut. When you request a menu by name, Browsermate checks its expanded state and can act as soon as a matching control becomes available.

For mixed tasks, Browsermate can start with a clear navigation command before asking the model to inspect the result. A single plan can also guide several menu or tab changes when the labels match your request in order. Browsermate checks the actual control and its new state before continuing. A missing or ambiguous target stops the shortcut. The model still checks open-ended requests against the final page.

Open **Activity** after a task. **First action** measures time from task start until Browsermate asks the browser to act. **Between actions** shows the last 12 intervals between attempts, including page loading, AI requests and approval time. These timings describe attempts, so a blocked click can appear here. **Local decisions** counts decisions made without an AI request. Review the individual model request times, retry count and separate page, wait and review totals to see what slowed a task down. These measurements require no extra model requests.

A model can propose up to six independent edits, dropdown choices or named toggles at once. Browsermate checks the current document, each target and earlier results before continuing. Navigation, a changed form or a required approval invalidates queued actions. Submissions are excluded from groups. For routine decisions, Browsermate prioritizes relevant visible text, controls and recent results. If that leaves out needed context, it can request another decision with the full observation.

## Check local setup on Windows or Linux

After installing the helpers, open **Settings → Check local setup** below the provider options. Run this check in each browser. A successful Codex check means the browser could start the ChatGPT helper and get a response from Codex. The storage check saves, reads and removes a temporary entry for the current OS user. Both checks work before sign-in. They send no prompts or page content and leave existing logins unchanged.

If a check fails, make sure you ran setup from this browser’s folder. Check that `codex --version` works for ChatGPT, or unlock your credential store for Gemini and OpenRouter. Run the relevant installer again, reopen the sidebar and retry. After the checks pass, connect the provider separately to verify account access and model availability.

## Windows setup for all three providers

Install Python 3 for Windows and the Windows [Codex CLI](https://developers.openai.com/codex/cli/). Extract the ZIP, then double-click `setup-windows.cmd` beside `manifest.json`. The installer registers per-user native helpers and checks both independently. One check saves, reads and removes a temporary Credential Manager entry. The other starts Codex and checks its account connection without sending a prompt. Reopen the sidebar after setup.

For a single helper, open PowerShell in the extracted folder. Run `py -3 -I native/chatgpt.py --install` for ChatGPT or `py -3 -I native/keyring.py --install` to save Gemini and OpenRouter credentials. Gemini and OpenRouter can also connect for the current session. If setup cannot find Codex, check `codex --version` in Windows PowerShell and run the ChatGPT installer there. Repeat setup after moving Python or Codex.

## ChatGPT account

1. On Windows, run the setup above. On Linux, install [Codex CLI](https://developers.openai.com/codex/cli/) and Python 3, then run `python3 -I native/chatgpt.py --install` from the extracted Firefox folder. Reopen the sidebar and select **Refresh** to see the available models and speed options.
2. Load the extension using the Firefox instructions below. Go to **Settings → AI provider → ChatGPT**. Select **Sign in with ChatGPT** and finish the OpenAI sign-in flow in the new tab.
3. Choose a GPT model and click **Use this model**. Return to the website you want to use. Choose **Ask about page** or **Do a task**. Models marked **Vision** accept screenshots. **Refresh** checks the connection and model list.
4. **Sign out** disconnects the ChatGPT session used by Browsermate. Switching providers preserves that session.

For GPT‑6.3 Astra, choose **Fast mode for tasks** before clicking **Use this model** if you want the [Codex Fast tier](https://learn.chatgpt.com/docs/agent-configuration/speed). This switch appears only when Codex advertises Fast for the selected model. It starts off because it can consume more plan usage or credits. It applies to **Do a task** and its retries for that model during the current extension session. Signing out, reloading the extension or restarting Firefox resets it. **Ask about page** keeps its usual speed.

[Codex access](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) depends on your ChatGPT account and workspace settings. Model availability can vary. Each request, task step and retry may consume included usage or eligible credits. Check **Settings → Usage** in ChatGPT and the [OpenAI rate card](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business). Browsermate does not purchase credits, set billing preferences or switch to API-key billing.

The helper runs the [Codex app server](https://developers.openai.com/codex/app-server/) through Firefox native messaging. It registers only for Browsermate's extension ID. A separate Codex profile stores the sign-in under `~/.local/share/browsermate/chatgpt` on Linux or `%LOCALAPPDATA%\Browsermate Firefox\ChatGPT` on Windows. Firefox profiles under the same OS user share this login. Use **Sign out** before removing the helper. Your normal Codex profile is separate.

Each GPT request uses a fresh ephemeral thread with no built-in or MCP tools. The helper checks the account before each request. With the updated helper, Turbo can reuse a successful status check’s connection for the first task and keep it available for up to 60 seconds of inactivity. **Codex setup** in Activity is the part of a request spent preparing the app server, checking the account and opening the thread before generation. Older helpers can still run tasks but may omit setup timings and start a separate connection after a status check. Each new task starts with its own prompt and empty task history. Stop, Pause, sign-out, switching providers or switching off Turbo closes the connection. With Turbo off, the task connection closes when the task ends. Turbo leaves the separate **Fast mode for tasks** setting unchanged. For routine task decisions, including playback and recovery, Browsermate requests the lowest effort the selected GPT model advertises among **none**, **minimal** and **low**. Coding pages retain their own reasoning settings. Browsermate sends the prompt, visible page context, task history and any enabled screenshot to OpenAI. It checks proposed actions before acting. ChatGPT shows the completed answer when ready. The helper needs a version of Codex that supports isolated dynamic tools. The local integration was tested with CLI 0.179.0.

## Remembering Gemini and OpenRouter connections

On Windows, the helper uses Windows Credential Manager. On Linux, the included helper uses Python 3 and the libsecret `secret-tool` utility. If the helper has not been installed for this Linux account, run `python3 -I native/keyring.py --install` once from this folder. It installs a per-user Firefox native messaging host under `~/.local/lib/browsermate/` and registers it in `~/.mozilla/native-messaging-hosts/`. The helper allows the Browsermate extension ID and handles only the two provider entries.

Connect each provider once in **Settings**. The picker shows which connections are saved. Switching providers and pausing preserve both. Leave the Gemini key field empty to reuse its saved key. Select a provider and click **Disconnect** to remove its local key. Disconnect before uninstalling if you want to remove saved credentials. Saved connections are shared by Browsermate installations under the same desktop account, including other Firefox profiles. Use separate OS accounts on shared machines.

If the desktop keyring is unavailable, Browsermate labels new logins as session-only. Unlock the keyring and reload Browsermate to recover saved credentials. Provider expiry or revocation still requires reconnecting. Disconnecting locally does not revoke a provider-issued key. You can [revoke an OpenRouter key](https://openrouter.ai/settings/keys) separately.

## Try it

1. Open Firefox and enter `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on…** and choose `manifest.json` from this folder.
3. Open an ordinary website. Click Browsermate in the Extensions menu, or press **Alt+Shift+B** to open the sidebar.
4. In Settings choose **ChatGPT** or **OpenRouter** for account sign-in or **Gemini** with your AI Studio API key. Choose a model before asking.
5. Choose **Ask about page** or **Do a task**, enter your instruction, and click the send arrow. **Enter** also starts it; **Shift+Enter** adds a new line.

This is an unsigned development extension. Firefox's temporary install lasts until restart; load it again afterward. Permanent installation in standard Firefox requires Mozilla signing, which has not been performed. No browser security preferences need to be disabled. See [Mozilla's temporary installation instructions](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/).

## What it does

- **Ask about page:** reads visible page text and controls and displays your selected provider’s answer. Enable **Include screenshot** for diagrams, pictures, canvas text or other visual questions.
- **Do a task:** reads the current page and checks the result of each action before continuing. Supported actions: click ordinary buttons/links, replace text in fields, select dropdown options, scroll, navigate to HTTP(S) URLs and go back.
- Shows a grayscale click marker, progress, activity log, AI call count and reported token usage. It controls page elements, not your physical OS mouse pointer.
- In **Do a task**, try `Open a new tab`, `Open example.org in a new tab`, or `Open a new tab and search for books`. Browsermate selects its new tab and continues there. Opening Google or an explicit web address works locally. More complex requests use the configured AI provider. You can also start a navigation task from a blank Firefox tab.
- Browsermate controls one tab at a time. You can request a tab switch in a command. Switching tabs yourself or pressing Stop cancels the task.
- By default, flags likely consequential actions (purchases, sending, deleting, form submissions and account changes) for confirmation, using both the model and local checks. Detection cannot cover every custom website. Enable **Review every action** to approve every click, edit and navigation. Passwords, payment details and verification codes must be entered manually.

For an ordinary visible video on the page, choose **Do a task** and type `Play this video`. When exactly one compatible video is visible, Browsermate can try playback directly without calling Gemini or sending page data. If Firefox blocks playback, click the player manually. Embedded iframe players and sites with custom playback controls are not guaranteed. **Review every action** keeps the regular review workflow instead of this shortcut.

For YouTube, try `Play a video about Python lists on YouTube` in **Do a task** mode. Browsermate searches YouTube in the current tab, checks the visible results for a matching title, opens it, and checks whether playback starts. Clear matches can play locally. Keep consent, sign-in and browser permissions under your control. If **Review every action** is enabled, Browsermate uses the regular review workflow instead.

## Speed and quota

Text-only mode is the default and fastest. The prompt stays at the bottom while answers scroll above it. The first response chunk displays immediately; later updates are batched briefly to reduce sidebar redraws. Browsermate cannot control Gemini's network or model latency. It sends a compact description of the visible page, without taking periodic screenshots. Questions can include a screenshot when selected. Tasks require separate one-time approval after four unsuccessful text retries.

There are **no background AI calls or background screenshots**. Ask mode uses one AI request per message. Each goal in task mode gets its own bounded set of decisions and checks, described under Multi-step tasks. Stop aborts the local request. The provider may still count a request already received. Paid fallback is disabled.

The default model is `gemini-4-hydrogen` with low thinking effort. **Think** requests high effort for complex decisions and may take longer. Settings allow a Gemini model ID supporting images, thinking levels and structured output. [Google documents Hydrogen's capabilities](https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen) and its [free tier](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen). Availability and quotas depend on your API project. These docs were checked December 17, 2026.

Use a project **without billing** if you want free-only access. The extension cannot determine your project's billing tier; a paid project's key can incur normal API charges. No exact speed or unlimited free quota is promised.

## Data and permissions

- Reads only the active task tab when explicitly requested. Firefox requires broad website access (`<all_urls>`) for reliable screenshot capture across navigation; the app itself restricts reading and actions to HTTP(S) webpages. It has no always-running content scripts and no capture timer.
- Sends the instruction, visible page text/control descriptions, recent action results, and optional screenshot to OpenAI through Codex, Google, or OpenRouter and its selected model provider. No Browsermate relay server is used. Google's free tier may use content to improve its products; see [Google's terms](https://aistudio.google.com/docs/terms).
- Provider keys are held in the background process and saved in Windows Credential Manager or the Linux keyring when available. Firefox preferences contain provider and model choices and pause state. Keys are excluded from sidebar state, logs and URLs.
- Chat history keeps up to 20 completed exchanges in memory. It survives closing and reopening the sidebar, but not restarting Firefox or reloading the extension. Saved chats are not sent as context to Gemini. Use **Clear history** at the top of the thread to remove them; screenshots are not retained. Browser/OS memory management may use swap.
- **Pause** in the sidebar header stops any active task, blocks new tasks and page capture, and leaves the add-on installed. A request already sent may still consume quota. **Resume** turns it back on.
- Password and payment inputs are not read or filled. Screenshots are omitted when a known sensitive input is visible. This is not general-purpose redaction: other information visible on the page may still be sent.
- AI responses cannot run arbitrary JavaScript. Actions are limited to an allowlist and current element references. Targets are checked again before clicks and edits. Page content is supplied as untrusted data.

## Limits

This first version handles ordinary HTML controls in the main page. Firefox internal pages, the add-on store, browser toolbar/address bar, operating-system dialogs, general file downloads and uploads, CAPTCHA, canvas-only controls, closed shadow roots and controls inside iframes are not automated. Some sites reject synthetic clicks or input events; the extension should stop or request your help. Custom buttons that open a new tab are not followed automatically. It cannot guarantee correctness on every website.

The screenshot captures the visible page viewport. For questions about an image, check **Include screenshot** before asking. Always review the page result of a browser task.

## Development checks

```sh
node --test tests/core.test.cjs
```

There are no npm dependencies. Unit tests use mock API responses and do not consume credits. A separate isolated Firefox integration test exercised installation, screenshot capture, text input, clicking, result verification, action approval/refusal and stopping on tab changes on a local fixture with a mock model. The separate 0.1.42 benchmark report includes a small live Gemini timing sample using synthetic page content.

## OpenRouter account sign-in

In Settings choose **OpenRouter**, sign in on OpenRouter’s own page, and pick a model. Gemini remains available with your existing API-key workflow. OpenRouter uses its own balance, not the allowance in ChatGPT, Claude or Gemini subscriptions. Only free OpenRouter models with active providers and compatible capabilities are listed; paid models are disabled. Browsermate suggests a $1 key limit and no expiry on the consent screen. Review both before authorizing. Your prompt and page context are sent to OpenRouter and its selected model provider when you run a request. The desktop keyring can restore the key after restarting Firefox. Screenshots require an image-capable model; browser task mode requires a model labeled Tasks.

## Copy an error report (0.1.11)

If OpenRouter fails, open **Last error details → Copy error details** and paste the report when requesting help. The report identifies the failing stage (sign-in code exchange, model list, or AI request), selected model, HTTP status, provider error code/message, limit source, request ID and retry/reset headers when supplied. Streaming errors are captured too. The last report survives closing the sidebar but is kept only in memory for this Firefox session. If clipboard permission is unavailable, the report is selected so you can press Ctrl+C.

Browsermate omits request bodies, screenshots and arbitrary response fields, masks known credentials and supplied request text, and displays the report as plain text. Review provider messages before sharing. No report is automatically uploaded.

The previous “This OpenRouter model is rate-limited” message was Browsermate’s generic label for HTTP 429 during inference. It did not identify the exact cause and did not mean sign-in had failed. OpenRouter or an upstream model provider may impose the limit. The old response body was discarded, so reproduce the error once with this version to collect its explanation. Automatic task retries use the selected model and provider. Browsermate never switches providers or models on its own. A new key does not necessarily remove an account or provider rate limit. Follow any Retry-After or reset information in the report; billing failures (402) and authentication failures (401) now have distinct guidance.

## Page selection and model settings (0.1.12)

Browsermate now resolves the current tab from the sidebar’s own Firefox window each time you submit. The background checks that the tab still matches before reading it. If a request arrives without a window ID, it uses the current window rather than the first active tab across all windows.

The **Page** label above the prompt shows the selected website’s hostname. Use **Choose page → Use this page** to select another website tab in the same Firefox window. This activates that tab; it does not silently control a background tab or a tab in another window. No screenshots or AI requests are made by the picker. Firefox internal pages, Reader View, extension pages and local files remain unsupported; their error reports now include the page scheme and tab/window IDs without the page URL.

**Use this model** now closes Settings and focuses the prompt after a successful selection. Invalid selections keep Settings open and show an error.

## Screenshot options

In **Ask about page**, turn on **Screenshot** for the visible tab. With **Think** off, Browsermate tries to shrink large screenshots locally to a 1440-pixel long edge. Enable **Think** for full resolution when reading fine print.

* **OpenRouter** lists compatible vision models first and names image models with no active free provider. Selecting [Free Router](https://openrouter.ai/openrouter/free) lets OpenRouter pick a compatible free model per request. The provider can change and may include Gemma. The extension never switches a specific selection to Free Router. Provider availability and latency vary.
* **Google Gemini** offers 3.5 and 3.1 Flash-Lite presets with minimal thinking by default. Select a preset, enter a Google API key, and click **Save & test connection**. Use an unbilled project for [free-tier access](https://aistudio.google.com/docs/pricing). Quotas apply.

## Model availability

New installations default to OpenRouter. You can also use Gemini or [connect your ChatGPT account through the Firefox helper](#chatgpt-account).

The OpenRouter picker checks the current model catalog and each direct free model's provider metadata, with at most four metadata requests in parallel. It excludes models without active free providers. Questions need text output; tasks additionally require JSON mode or structured output; screenshots require image input. Switching mode or the screenshot option updates the picker. These checks send no prompts, page content or screenshots and do not make inference calls. The picker requests fresh data after sign-in, on reopening the sidebar or settings, and about every five minutes while settings are visible and idle. **Refresh list** checks immediately. If a refresh fails, the last list from this session is labeled as previous. If checks time out, verified results can still appear.

Requests are restricted to eligible free providers and capped at their advertised output limit. There are no automatic model switches or paid fallbacks. After an upstream shared-pool 429, missing-route 404, provider 502 or unavailable 503, the affected model is hidden for at least five minutes (longer when Retry-After requests it). The diagnostic records `model_hidden_until`. Reopen Settings to choose another model. Account authentication, credit errors and account-wide quota errors are reported separately and do not mark a particular model unavailable. Cooldowns are held in memory for this Firefox session.

Provider metadata is an availability signal, not a successful inference test. A listed model may still hit a free quota, provider outage, account restriction or rate limit. No model is advertised as guaranteed to work. See [OpenRouter's endpoint metadata API](https://openrouter.ai/docs/api/api-reference/endpoints/list-all-endpoints-for-a-model).

To apply this update, reload Browsermate from `about:debugging#/runtime/this-firefox`, reopen the sidebar and check for version **0.1.49**. Run setup from the updated Firefox folder to refresh the native helpers.

## Conversation and coding tasks (0.1.16)

Messages appear in chronological order. The composer clears after a request is accepted and preserves a newer draft. Scroll up to pause following a streaming answer. Previous turns remain visible for this session and are not automatically shared with the model.

Open a LeetCode problem in Firefox, select **Do a task** and choose a task-capable model. For example, ask “Solve this problem in the selected language, run the examples and explain the result.” Keep the problem, starter code and test results visible. The model sees visible code and the editor language when available. The extension can replace code when a single visible Monaco editor exposes its API. Review the complete replacement before approving. By default, Run and Submit controls require separate approvals when identified. On unsupported editors, the assistant is instructed to return a solution in chat. Check all generated code and results.

The 63 automated tests include simulated editor updates, stale edit rejection and invalid JSON actions. Live LeetCode integration and model inference have not been verified.

## Combine image downloads, messages and tab commands

Reload the extension and accept the new **Downloads** permission if prompted. **Do a task** can run several explicit instructions in order. Separate them with “then” or use a numbered list. Use double quotes around message text, especially if it contains another command.

- `Download the first two images then close this tab`
- `Switch to tab 2 then download the largest image`
- `Download the image labeled "Blue lake" then WhatsApp Alex: "Saved it" then close the original tab`

The last example sends a text through WhatsApp Web. It does not attach a file. For a command like `Text Alex: "Saved it"`, Browsermate asks whether to use WhatsApp Web first. Browsermate has no phone SMS access. Sign in on WhatsApp Web yourself. If two contacts share a name, choose the intended conversation on the site before continuing.

**Download images** selects loaded, visible images in the main page in document order. You can choose by number, label or largest pixel area. Browsermate can save up to ten at a time and gives each file a unique name. Open the original first if you want the full resolution of a thumbnail. Hidden images, protected pages, SVG files and some sites that restrict access are unsupported.

The Downloads permission lets Browsermate start downloads and check their status. It checks only IDs returned for the requested files. The tab and website permissions cover switching tabs and interacting with WhatsApp Web. Browsermate asks before each download, send and close by default. Stop prevents the remaining steps. A file already downloading can finish in the browser. If a step fails, check **Activity** for completed steps before repeating anything.

## Tab commands and WhatsApp Web

In **Do a task**, try “Open a new tab”, “Close this tab”, “Close tab 3”, “Switch to the YouTube tab”, “Next tab”, “Duplicate this tab” or “Reload this page”. Tab numbers start at 1 in the current window. Closing a tab requires approval by default. Closing the last tab opens Google to keep the window available. To continue on another tab, try “Switch to tab 2 then click Details”.

For WhatsApp Web, use one exact contact name and a message. For example, type **WhatsApp Jane Doe: I’ll be there at 6!** or **Text Jane Doe on WhatsApp saying "On my way!"**. Browsermate opens WhatsApp Web or selects its tab in the current window. Sign in on the website if needed. Browsermate looks for a matching chat, checks the header, preserves existing drafts and verifies the text in the composer. By default it shows the recipient and draft for approval. Auto-approve skips this prompt. Declining leaves the unsent draft available for review.

Browsermate checks for a new matching outgoing message with a sent indicator. If the result is unclear, check the chat before attempting another send. Login prompts, duplicate names or changes in the WhatsApp Web interface can require manual help.

These standalone commands run locally without a model request. Turbo can also handle simple web commands locally when a single visible control matches and the result can be verified.

## Task approvals

**Settings → Auto-approve all task actions** is off by default. Turn it on between tasks to skip Browsermate approval prompts for all supported actions, including purchases, submissions, edits and deletions. The setting applies across providers and persists in this browser profile. Turn it off to restore normal approvals and the per-task review checkbox. Website and browser permissions still apply.

## Acting while a page loads (0.1.33)

**Do a task** can use visible, enabled controls while images and other resources are loading. Browsermate checks that the page and target are still current before acting. If the required control or result is missing, it can wait and check again. **Ask about page** still waits for the page to finish loading.

## Starting from a new tab (0.1.32)

Select **Do a task** on a blank or new tab and give a destination or search, such as “Open example.org”. Browsermate skips screenshots and page scripts on the blank tab. **Ask about page** still needs an open website.

If the tab briefly goes blank during navigation, Browsermate waits for the website and retries the page check up to seven times. If an action might have gone through, it checks the result without repeating the action. Keep the same tab active.

## Faster tasks and completion checks

Browsermate checks when the page settles after an action and sends a shorter description for the next decision. OpenRouter requests prioritize lower latency among eligible free providers for the selected model when **Think** is off. Site loading and provider response times still affect speed.

With **Think** off, Browsermate can use up to 20 numbered or bulleted goals directly, one per line. It also recognizes simple sequences such as “Click More then click Details”. These skip the planning request. For an explicit typed command such as “Open https://example.org”, Browsermate can navigate locally and check the destination URL. Approval settings still apply.

Try `Type "Kyoto" into City then select "English" from Language` using the exact field and option labels. Browsermate checks that the fields kept the requested values. It can also verify a scroll, a changed toggle or a link that reaches its exact destination. It asks the model for help when a local check is inconclusive.

Simple commands such as `Fill City with Kyoto` and `Open the Details link` can run locally. For a typed form request with several supplied values, one model reply can propose up to six independent text edits. Browsermate checks each target, applies your approval settings, and checks the previous edits before proceeding. A changed form stops the remaining edits. The final model check is read-only.

### When details are missing

In Turbo mode, try `Fill the form with Title "Blue Sky" and invent the rest`. Browsermate keeps the supplied title, labels fictional entries in its answer and leaves existing content alone. Review the draft and submit it yourself. If there are several matching fields or the form needs private details or a decision, Browsermate asks for help.

With **Think** off, try typing `Fill in the title and description` on an empty draft form. If you leave out the content, Browsermate can enter a fictional community garden example in recognized creative fields such as a project title, description, summary or notes. It labels the samples, leaves existing values alone and stops before submission. Some sites save edits automatically. Use **Review every action** to inspect text before it goes on the page.

For specific work, include the values you want. Browsermate asks for help when it needs real personal information, a login, a verification code, a permission or a decision it cannot make. Enter private details directly on the website. Check the page and give a new instruction for the remaining work.

For other tasks, a plan or an intermediate result can include one suggested click, field edit or selection. Browsermate checks the result and reads the page again. It discards the suggestion if the page or controls changed, the target is ambiguous or the action needs special confirmation. This shortcut stays off during retries, uncertain outcomes and tasks that use **Think** or a one-time image. When a task used AI, **Activity** shows the total time waiting for model requests, including retries.

## Multi-step tasks

In **Do a task**, describe the whole request. For complex sequences the model can plan up to 20 goals. Each decision receives the original request, the current goal, previous results and a fresh page observation. **Activity** shows progress. You can stop at any time.

Browsermate checks the model’s cited evidence against the page and reads it again before accepting completion. After an action, it looks for a new result such as a changed control, a retained edit or a confirmation message. If the outcome stays unclear, Browsermate shows where it stopped. Pages with no observable feedback may need manual review.

Each goal starts with eight decisions, or 16 on a coding page. Browsermate allows four extra decisions and can extend further in groups of four while the page shows progress, up to 24 decisions per goal plus verification. Later goals get their own budget. When two identical attempts leave the page unchanged, Browsermate asks the model to find another route.

If a click or edit might already have worked, Browsermate checks the page up to seven times without repeating that action. It can resume unfinished work once the page shows the result. If the outcome remains unclear, check the page before starting another task. Activity shows each check.

Each failed step can get up to seven retries. Browsermate reads the page again before retrying and shows the error and retry number below your prompt. Activity keeps the recent errors. Additional model requests can consume more provider quota. Retries do not resend screenshots. Browsermate stops for denied approvals, invalid credentials, blocked pages, exhausted quotas and website prompts that require manual input. Long provider cooldowns still require waiting. **Ask about page** uses one request per message.

## Voice assistant (0.1.30)

Enable **Settings → Voice assistant** to show the microphone beside Send. Turning it off hides the microphone. Select **Ask about page** or **Do a task**, then tap the microphone and allow access. Speak one request. Pause for about three quarters of a second or tap the microphone again to finish. Use **Cancel** or Escape to discard it. The microphone switches off when you finish or cancel. Speed and accuracy depend on your device, language and background noise.

**Clear voice requests send automatically.** Review the draft and press Enter or Send if the words were uncertain, a correction changed the wording, the recording reached 30 seconds, there was already a draft, or the page or mode changed. The input clears after Browsermate accepts the request. If sending fails, the text stays available. The normal task approval rules still apply.

**Play reply** starts speech only when clicked. Choose **Stop audio** or press Escape to interrupt it. You can hide the button in Voice assistant settings. System voices and their network usage depend on your browser and OS.

### Faster local recognition on Linux

For English speech, choose **Settings → Voice assistant → Recognition language → English**. With the helper installed, [Moonshine Small Streaming](https://github.com/moonshine-ai/moonshine) processes audio while you speak. The listening bar can show a partial sentence. Only the final result enters the text box. If the last recognition pass changes the words or there is no earlier reading to compare, review the text before sending.

**Auto-detect** uses Whisper Tiny on the start of the request to choose the language. For speech in another language, the helper runs [multilingual Whisper Base](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base-q5_1.bin) after recording. Select your language explicitly if automatic detection is incorrect, especially for short requests.

**One-time setup on another Linux computer** — Extract the ZIP, then run `python3 -I native/install_voice.py` from the extracted directory. Use Python 3 with uv or venv and pip. The installer downloads Python packages and models, checks the model files, and stores about 340 MB in `~/.local/lib/browsermate-voice`. One installation works for Browsermate in Firefox, Google Chrome and Chromium under this Linux account. Reopen the sidebar after setup. The helper runs only during a voice request. It uses no transcription service, API key or account credits.

If the helper is missing, unavailable or fails, Browsermate uses its built-in Whisper Tiny recognizer. It can check unclear English with Whisper Base English. This fallback is slower and works offline with the same recording. To remove the helper, delete the `org.browsermate.voice.json` files in `~/.mozilla/native-messaging-hosts`, `~/.config/google-chrome/NativeMessagingHosts` and `~/.config/chromium/NativeMessagingHosts`, then remove `~/.local/lib/browsermate-voice`. Chrome and Chromium use your configured XDG config directory if set.

### Reviewing voice input

Local corrections turn phrases such as “open a new tap” into “open a new tab” and leave quoted text alone. When an unedited voice request needs AI, the selected model uses the sentence and visible page to interpret likely speech errors in the same request. Edit the draft to use your exact wording.

Use **Settings → Voice assistant → Microphone** to choose your input. **Test microphone** records three seconds and plays them back locally without sending a command. After granting access, reopen the input list if needed. If you hear silence, static or desktop audio, select another microphone and repeat the test.

Microphone audio is processed in memory and discarded. Only submitted text and the usual page context go to your chosen AI provider. Voice settings persist locally across providers. No separate transcription account is required.

The voice folder includes the [Whisper Tiny multilingual model](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-tiny-q5_1.bin) and [Whisper Base English](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base.en-q5_1.bin) (Q5_1), [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and the single-threaded [@fugood/node-whisper-wasm](https://www.npmjs.com/package/@fugood/node-whisper-wasm) 1.2.0-rc.3 runtime. MIT licenses are included in that folder.
