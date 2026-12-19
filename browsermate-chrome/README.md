# Browsermate for Chrome and Chromium

1. Extract the ZIP to a folder you plan to keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.
4. Open a normal website and click the Browsermate toolbar icon or press **Alt+Shift+M**. Change the shortcut at `chrome://extensions/shortcuts`. Chrome 142 and later can toggle the side panel with this shortcut. In earlier versions, close the panel with its close button.
5. In Settings choose **OpenRouter** or **Google Gemini**. Connect each service once in Chrome and select a compatible model.

This build uses the Chromium side panel and Manifest V3. It supports Chrome 116 and newer and Chromium builds with the same extension APIs. Chrome and Firefox use separate installations. Keep the Firefox build for Firefox.

## Connections and privacy

Browsermate uses the Linux desktop keyring when the accompanying helper is installed. The Chrome and Chromium helper has its own entries, separate from Firefox. Browsermate installations under the same Linux account in Chrome and Chromium share these entries. If needed, install the helper from this folder with `python3 -I native/keyring.py --install`. It uses Python 3 and /usr/bin/secret-tool and registers a native messaging host for the extension ID in the standard Chrome and Chromium user directories. Without an available helper, connections last for the browser session. The extension does not copy Firefox logins.

Choose **Disconnect** in the selected provider to remove its local credentials. Disconnect before uninstalling to remove saved logins. You can revoke issued keys at the provider. OpenRouter sign-in suggests a $1 limit and no expiry. Review the consent screen. For Google, use a project with billing disabled if you require free-only usage.

Messages, recent activity, diagnostic details and the model list use Chrome session storage so the worker can sleep between requests. The sidebar keeps up to 20 completed exchanges. Previous chats are not automatically included with new prompts. Use **Clear history** to remove them. Keyring credentials are retrieved on demand. If the helper cannot save a new key, the browser uses memory-only session storage and indicates session-only access.

## Using the sidebar

**Ask about page** reads visible page content. **Screenshot** adds the current viewport when allowed. **Think** requests more reasoning on compatible models. The provider receives your instruction, page context and any included screenshot. Review sensitive content before sharing. **Enter** sends and **Shift+Enter** adds a line.

**Do a task** checks a page after each action. Select **Review every action before it runs** for additional oversight. Keep the target tab active. Switching tabs stops a running task. Stop does not undo completed actions or charges for requests already sent. **Choose page** selects another website in the same window. Chrome internal pages and other protected pages cannot be automated.

OpenRouter lists compatible free options. Free Router may choose a different provider for each request. The model picker filters for task and screenshot capabilities. Availability, quotas and response times vary. Gemini supports custom model IDs and the existing Flash-Lite presets.

On a LeetCode problem, keep the statement and starter visible. Browsermate can update a single accessible Monaco editor after review. Always inspect generated code and test results. The editor may be inaccessible on some layouts. Browsermate also supports the existing video and YouTube commands. Third-party sites can change their interfaces or block automated interactions.

## Multi-step tasks (0.1.21)

In **Do a task**, describe the whole goal. Explicit sequences such as “find the documentation, then summarize the installation steps” request a plan first. For other requests the model can propose a plan when needed. Browsermate groups the work into two to six goals, sends one goal at a time with the original request, completed results and a fresh page observation, and records progress under **Activity**. The model checks the page and signals when each goal is complete. You can stop at any time.

Each subtask gets up to seven retries after the initial request. Browsermate reads the page again before retrying and shows the error and retry number below your prompt. Activity keeps the recent errors. This can send another screenshot if enabled and consume more provider quota. Browsermate does not retry denied approvals, invalid credentials, blocked requests or actions whose effects are uncertain. Long provider cooldowns still require waiting. **Ask about page** keeps its single-request behavior.
