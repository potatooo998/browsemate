# Browsermate 0.1.42 benchmark report

27 December 2026 · Linux · Chrome extension in Chromium and Firefox extension in Firefox

**All 54 local browser runs finished with zero AI calls and zero retries.** The search-and-play command selected the matching result and confirmed playback in all 12 runs. Separate live tests used six normal-tier requests each for GPT and Gemini. One updated GPT response missed the expected action and one baseline Gemini request failed.

## Search and playback

> Open new tab and search for ilayaraja songs and play one

Browsermate now recognizes this as one instruction. It creates the tab directly at YouTube results, checks visible titles and opens a matching watch URL. The earlier runner could split off a general web search and send the remaining work to the model.

The table shows median elapsed milliseconds with the observed range in parentheses. Each browser ran each input three times. The two visible-video rows combine typed and voice inputs.

| Task | Runs per browser | Chromium | Firefox |
|---|---:|---:|---:|
| Search and play, typed | 3 | 350 (350–495) | 641 (584–677) |
| Search and play, clear voice transcript | 3 | 360 (358–386) | 625 (579–856) |
| Start a paused visible video | 6 | 22.5 (18–35) | 32 (26–200) |
| Verify a video already playing | 6 | 18 (14–37) | 58 (24–311) |
| Open a new tab at Google | 3 | 152 (124–171) | 133 (105–142) |
| Open a new tab and search for books | 3 | 176 (164–183) | 234 (232–269) |
| Open More, then select Details | 3 | 212 (205–217) | 232 (217–280) |

**First action** measures the start of browser dispatch. The slowest first action for the Google tab, web search and two-step menu was 50 ms in Chromium and 98 ms in Firefox. All met the 200 ms start target. The menu enabled Details after 130 ms. Median time recorded as **Waiting** for the typed search-and-play command was 104 ms and 234 ms, respectively.

### What the browser test covered

- Isolated headless profiles used temporary extension copies with Google and YouTube origins mapped to a loopback server. The test driver started each task in the background and checked completion every 4 ms. Turbo was on. Think was on for every case except the plain new tab.
- The results page exposed a sponsored match, an unrelated video and “Ilaiyaraaja Golden Hits” after 120 ms. The player appeared after another 110 ms on the watch page. The driver checked the selected URL and independently confirmed that a muted, silent WebM was playing and had enough data. An unrelated image was still loading on every run.
- Voice runs started at delivery of a clear transcript. Separate tests checked the voice submission and review paths. Microphone capture, speech accuracy, public YouTube loading, ads and autoplay restrictions were outside these measurements. The 2–5 second live playback target and Skydive parity remain unverified.
- A separate simulated-provider test restricted ambiguous selection to one decision over visible result IDs. It rejected invented IDs and navigation URLs.

## Live provider sample

The comparison used Browsermate 0.1.41 and 0.1.42 task requests with **Think** enabled. Each model received three baseline and three updated requests using synthetic page content with 60 unrelated buttons, one target and 90 filler lines. The first request in each pair alternated between versions. Every request counted toward the six-call cap, including the HTTP error. No screenshots, personal browsing content, model switches or Fast tier were used.

| Synthetic request | GPT baseline, high | GPT updated, low | Gemini baseline, high | Gemini updated, minimal |
|---|---:|---:|---:|---:|
| Start playback of the tutorial video | 4,725 ms | 2,100 ms | HTTP 503 | 2,402 ms |
| Find the accessibility settings | 3,684 ms | 1,730 ms | 3,969 ms | 3,190 ms |
| Locate captions for this video | 6,206 ms | 2,295 ms¹ | 2,323 ms | 1,369 ms |

¹ The check required a click on the target control, or a native play action for the playback case. The updated GPT captions response missed that check. Only the pass/fail result was recorded. These are single decisions, so they cannot establish end-to-end task accuracy.

**GPT-6.2 Sol** had a median request time of 4,725 ms before and 2,100 ms after, down 56%. The strict action check passed 3/3 before and 2/3 after. The baseline started a separate Codex connection per task. The updated run reused a connection opened by an earlier status check outside the timed section. Median setup time dropped from 2,020 ms to 15 ms. Each request still used an isolated thread. Connection setup, shorter prompts, reasoning effort and network variability all affect the result.

**Gemini 3.5 Flash-Lite** had two complete timing pairs. Their mean fell from 3,146 ms to 2,280 ms. The other baseline request returned HTTP 503 and was left unretried. The strict action check passed for both successful baseline responses and all three updated responses. Hydrogen's low thinking setting was checked offline only.

The updated synthetic requests were about one-third smaller. Serialized GPT requests fell from 9,673–9,967 bytes to 6,342–6,672 bytes and Gemini requests from 9,970–10,264 bytes to 6,619–6,949 bytes. The final build reproduced the measured request sizes and effort settings offline.

### Why routine calls used high effort

In 0.1.41, Think disabled the Turbo path before the runner classified the task. The deep reasoning flag reached ordinary model decisions, including playback. The earlier high-effort log sequence is consistent with this behavior, though the logs do not identify the task. Version 0.1.42 classifies each decision, keeps local commands available with Think enabled and requests the lowest supported routine effort. Activity shows requested effort, individual model times, Codex setup when available, page reads, browser actions, waiting, review, retries and total task time.

## Release verification

- 354 JavaScript tests and 17 Python helper tests passed. JavaScript syntax and whitespace checks passed.
- The Chromium sidebar smoke test verified two consecutive replies, Enter to reply, a preserved draft, stale reply rejection, action review, screenshot approval after four retries and session recovery. Tests against both task runners also covered Ask follow-ups without image reuse, duplicate controls, completed-step preservation and refusal to use replies as approval.
- Both ZIP files passed CRC checks. Every member matched the current source byte for byte, including the root manifest at version 0.1.42. The file lists matched the corresponding 0.1.40 release layouts.

| Archive | Files | SHA-256 |
|---|---:|---|
| Browsermate-Chrome-0.1.42.zip | 34 | `fb5e5b9868b71215bcd4eed67d0627531750f87d6f4eb8d13b0b03abdaf867f1` |
| Browsermate-Firefox-0.1.42.zip | 33 | `b66271c18061253c2244b9eaf24d443f00ea577fbb4e5905c7e62ec711e5cc47` |
