# Browsermate for Chrome and Chromium

1. Extract the ZIP to a folder you plan to keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.
4. Open a normal website and click the Browsermate toolbar icon or press **Alt+Shift+M**. Change the shortcut at `chrome://extensions/shortcuts`. Chrome 142 and later can toggle the side panel with this shortcut. In earlier versions, close the panel with its close button.
5. In **Settings → AI provider**, choose **ChatGPT**, **OpenRouter** or **Google Gemini**. Connect the service and select a compatible model.

This build uses the Chromium side panel and Manifest V3. It supports Chrome 116 and newer and Chromium builds with the same extension APIs. Chrome and Firefox use separate installations. Keep the Firefox build for Firefox.

If the OpenRouter window stalls, choose **Cancel connection** and close the window. Choose **Sign in with a code**, authorize Browsermate in the new OpenRouter tab, then paste the one-time code into the field in Browsermate Settings and click **Connect**. Complete this within four minutes. Select a free model and click **Use this model**.

## Check local setup on Windows or Linux

After installing the helpers, open **Settings → Check local setup** below the provider options. Run this check in each browser. A successful Codex check means the browser could start the ChatGPT helper and get a response from Codex. The storage check saves, reads and removes a temporary entry for the current OS user. Both checks work before sign-in. They send no prompts or page content and leave existing logins unchanged.

If a check fails, make sure you ran setup from this browser’s folder. Check that `codex --version` works for ChatGPT, or unlock your credential store for Gemini and OpenRouter. Run the relevant installer again, reopen the sidebar and retry. After the checks pass, connect the provider separately to verify account access and model availability.

## Windows setup for all three providers

Install Python 3 for Windows and the Windows [Codex CLI](https://developers.openai.com/codex/cli/). Extract the ZIP, then double-click `setup-windows.cmd` beside `manifest.json`. The installer registers per-user native helpers and checks both independently. One check saves, reads and removes a temporary Credential Manager entry. The other starts Codex and checks its account connection without sending a prompt. Reopen the sidebar after setup.

For a single helper, open PowerShell in the extracted folder. Run `py -3 -I native/chatgpt.py --install` for ChatGPT or `py -3 -I native/keyring.py --install` to save Gemini and OpenRouter credentials. Gemini and OpenRouter can also connect for the current session. If setup cannot find Codex, check `codex --version` in Windows PowerShell and run the ChatGPT installer there. Repeat setup after moving Python or Codex.

## Connect your ChatGPT account

Chrome 0.1.49 supports ChatGPT through the local Codex CLI. If you already load the source folder, click **Reload** on Browsermate in `chrome://extensions` and reopen the panel.

1. Install [Codex CLI](https://developers.openai.com/codex/cli/) and Python 3. Open a terminal in the extracted Chrome folder. Check that `codex --version` works. On Windows, use the Windows versions of Python and Codex from PowerShell.
2. Run the one-time helper installer for your system. On **Windows** use the setup above. On **macOS or Linux** use `python3 -I native/chatgpt.py --install`. Repeat if you move Python or Codex. The helper registers for extension ID `dbdnlbjmcpokfgciinpmpbcikhmkmldk`.
3. Choose **Settings → AI provider → ChatGPT**. Click **Refresh** if the panel was open during setup. Click **Sign in with ChatGPT** and complete sign-in on the OpenAI page. Return to the website you want to use.
4. Select a GPT model and click **Use this model**. **Vision** marks models that accept screenshots. Use **Refresh** to check model availability, or **Sign out** to switch accounts.

The browser sends your request, page context and any approved image to OpenAI through Codex. Browsermate checks for ChatGPT authentication before each turn and rejects API-key sessions. Your account and workspace determine which models and [Codex usage](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) are available. Requests and retries may use allowance or eligible credits. **Fast mode for tasks** is optional on supported models and may use more. It applies to the saved model for this Chrome session until you sign out or turn it off.

The helper keeps its own Codex sign-in on disk. Chrome and Chromium profiles under one OS user share it. Firefox and your regular CLI have separate sign-ins. Sign out in Browsermate before removing the helper. The profile lives at `~/.local/share/browsermate-chrome/chatgpt` on Linux, `~/Library/Application Support/Browsermate Chrome/ChatGPT` on macOS or `%LOCALAPPDATA%\Browsermate Chrome\ChatGPT` on Windows.

## Faster tasks and replies

**Upgrading to 0.1.49 on Windows** — Close the panel, extract the new build into your existing extension folder and run `setup-windows.cmd` again. Click **Reload** in `chrome://extensions` and use **Settings → Check local setup**. Setup updates the installed helper without replacing your Codex sign-in.

Chrome restores the selected provider on demand. Standalone tab commands can run without starting a provider helper. With **Turbo** enabled, questions and tasks on the same GPT model can share a Codex process for up to 60 idle seconds. Each request checks the account and starts a fresh isolated thread. Windows now reads Codex replies as they arrive.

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

## Connections and privacy

For **Gemini and OpenRouter**, the helper uses Windows Credential Manager on Windows and the desktop keyring on Linux. The Chrome and Chromium helper has its own entries, separate from Firefox. Browsermate installations under the same OS account in Chrome and Chromium share these entries. On Linux, install the helper from this folder with `python3 -I native/keyring.py --install`. It uses Python 3 and /usr/bin/secret-tool and registers a native messaging host for the extension ID in the standard Chrome and Chromium user directories. Without an available keyring helper, these connections last for the browser session.

Choose **Disconnect** in the selected provider to remove its local credentials. Disconnect before uninstalling to remove saved logins. You can revoke issued keys at the provider. OpenRouter sign-in suggests a $1 limit and no expiry. Review the consent screen. For Google, use a project with billing disabled if you require free-only usage.

Messages, recent activity, diagnostic details and the model list use Chrome session storage so the worker can sleep between requests. The sidebar keeps up to 20 completed exchanges. Previous chats are not automatically included with new prompts. Use **Clear history** to remove them. Keyring credentials are retrieved on demand. If the helper cannot save a new key, the browser uses memory-only session storage and indicates session-only access.

## Using the sidebar

**Ask about page** reads visible page content. **Screenshot** adds the current viewport when allowed. **Think** requests more reasoning on compatible models. The provider receives your instruction, page context and any included screenshot. Review sensitive content before sharing. **Enter** sends and **Shift+Enter** adds a line.

**Do a task** checks a page after each action. Select **Review every action before it runs** for additional oversight. Keep the target tab active. Switching tabs stops a running task. Stop does not undo completed actions or charges for requests already sent. **Choose page** selects another website in the same window. Chrome internal pages and other protected pages cannot be automated.

OpenRouter lists compatible free options. Free Router may choose a different provider for each request. The model picker filters for task and screenshot capabilities. Availability, quotas and response times vary. Gemini supports custom model IDs and the existing Flash-Lite presets.

On a LeetCode problem, keep the statement and starter visible. Browsermate can update a single accessible Monaco editor after review by default. Always inspect generated code and test results. The editor may be inaccessible on some layouts. Browsermate also supports the existing video and YouTube commands. Third-party sites can change their interfaces or block automated interactions.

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

Enable **Settings → Voice assistant** to show the microphone beside Send. Turning it off hides the microphone and stops any recording or playback. Select **Ask about page** or **Do a task**, then tap the microphone and allow access. Speak one request. Pause for about three quarters of a second or tap the microphone again to finish. Use **Cancel** or Escape to discard it. The microphone switches off when you finish or cancel. Speed and accuracy depend on your device, language and background noise.

**Send after a pause** is on by default. Turn it off to edit every transcript before sending. Quiet recordings are amplified locally. Existing drafts, recovered or uncertain results, changes of mode or page and recordings reaching 30 seconds require manual review. Transcription can make mistakes. Check your task approval settings before enabling automatic sending. **Speak replies** uses browser speech synthesis and can be muted in Settings. Use **Stop audio** or Escape to interrupt. System voices and their network usage depend on your browser and OS.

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
