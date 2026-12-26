# Browsermate 0.1.39 Turbo benchmarks

On the ten tasks below, Turbo used **5 model requests per pass**, down from **12** in 0.1.38. Three prompts accounted for the entire reduction. Their supplied field values, dropdown choices and named menu actions could all be checked locally. The two prompts that required interpretation still used the same number of model calls.

**The model replies were simulated.** These tests measure the browser extension and the impact of avoiding requests at three assumed service delays. Live GPT latency, real website response times, account usage and performance relative to Skydive remain unmeasured.

## Total time per 30 completed tasks

Each row includes three runs of each task. “Ready to click” is the median delay between a control becoming available and the website receiving its click, pooled across the delayed-button and CSS-reveal fixtures.

| Browser | Simulated reply | 0.1.38 | 0.1.39 | Time saved | Calls | Ready to click in 0.1.39 |
|---|---:|---:|---:|---:|---:|---:|
| Firefox | 100 ms | 8.935 s | 6.441 s | 27.9% | 36 → 15 | 12.5 ms |
| Firefox | 1,000 ms | 39.803 s | 19.120 s | 52.0% | 36 → 15 | 11.5 ms |
| Firefox | 3,000 ms | 111.869 s | 49.050 s | 56.2% | 36 → 15 | 13.0 ms |
| Chrome | 100 ms | 6.080 s | 4.024 s | 33.8% | 36 → 15 | 8.4 ms |
| Chrome | 1,000 ms | 38.503 s | 17.581 s | 54.3% | 36 → 15 | 7.5 ms |
| Chrome | 3,000 ms | 110.533 s | 47.682 s | 56.9% | 36 → 15 | 8.1 ms |

## Median task time with a one-second reply

All values are in milliseconds. Each arrow goes from 0.1.38 to 0.1.39. The call counts are per run and matched in both browsers at all three delays.

| Task | Calls | Firefox | Chrome |
|---|---:|---:|---:|
| Three supplied field values | 2 → 0 | 2093 → 102 | 2055 → 50 |
| Fictional draft | 0 → 0 | 88 → 83 | 46 → 50 |
| Ten dropdowns | 3 → 0 | 3247 → 230 | 3134 → 129 |
| Delayed button | 0 → 0 | 194 → 201 | 193 → 193 |
| Three unquoted commands | 0 → 0 | 122 → 117 | 67 → 75 |
| Three quoted commands | 0 → 0 | 120 → 114 | 62 → 68 |
| Inspect menu contents | 3 → 3 | 3097 → 3107 | 3061 → 3065 |
| Locate a menu | 2 → 2 | 2066 → 2079 | 2033 → 2036 |
| Open named menu, click Details | 2 → 0 | 2087 → 80 | 2056 → 60 |
| Click More, then CSS-revealed Details | 0 → 0 | 147 → 152 | 125 → 126 |

## Reading the results

The two tasks that still needed AI took about as long as before. For those tasks, the combined length of the instructions and serialized page requests fell by 9.4% in Firefox and 9.4% in Chrome. This measures characters, excluding schema and transport overhead. The simulator used a fixed delay regardless of prompt length.

Small differences on tasks that already ran locally may reflect browser scheduling. Each condition has three samples. The aggregate percentages depend on this mix of commands. A workflow that needs GPT at every step will see less benefit.

## Method and checks

- Both starting source trees matched the 0.1.38 archives byte for byte. Temporary copies of the extensions ran local HTML fixtures in fresh headless Firefox and Chromium profiles. A local test hook recorded results. Each completed run had to finish with the expected field values, click sequence or button response. The fictional draft had to leave Submit untouched.
- Firefox used the ChatGPT adapter with a simulated GPT-6.3 Astra native port. Chrome used the Gemini adapter with a simulated fetch response. Both used Turbo with typed commands, Think and Screenshot off, and no priority tier. Each provider returned structured decisions through the normal extension validation path.
- The browser clock measured task start through completion. The delayed control was enabled after about 170 ms. The CSS fixture revealed the second button about 90 ms after the first click. The separate ready-to-click measurement started at enablement or reveal.
- The test mix comprised 10 tasks × 3 repetitions × 3 delays × 2 browsers × 2 versions, for 360 successful task runs. No live provider requests were made.
- Separate offline tests verified the native helper’s status connection reuse, account checks, per-decision thread isolation and setup timings. The Chromium smoke test also exercised a CSS-only menu with an unrelated progress bar, delayed loading, approvals, retries and worker restart.

## Commands and samples

The tables list the three elapsed times in milliseconds. Task numbers refer to these commands.

1. `Fill these fields using Design for Title, Review the draft for Description, Bring pencils for Notes`
2. `Fill the form`
3. `Configure these filters using Option 1 for Filter 1, Option 2 for Filter 2, Option 3 for Filter 3, Option 4 for Filter 4, Option 5 for Filter 5, Option 6 for Filter 6, Option 7 for Filter 7, Option 8 for Filter 8, Option 9 for Filter 9, Option 10 for Filter 10`
4. `Click Details`
5. `Set City to Kyoto then choose English from Language then click Details`
6. `Type "Kyoto" into City then select "English" from Language then click Details`
7. `Get more options then inspect their details`
8. `Locate the extra options menu`
9. `Open the More menu then click Details`
10. `Click More then click Details`

### Firefox

| Task | 100 ms old | 100 ms new | 1 s old | 1 s new | 3 s old | 3 s new |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 1099, 450, 312 | 731, 331, 384 | 2095, 2093, 2083 | 106, 102, 91 | 6103, 6111, 6128 | 97, 92, 87 |
| 2 | 321, 114, 102 | 110, 107, 112 | 88, 82, 98 | 79, 83, 101 | 107, 92, 87 | 96, 96, 101 |
| 3 | 582, 518, 510 | 229, 227, 221 | 3247, 3219, 3279 | 218, 231, 230 | 9230, 9204, 9233 | 298, 206, 253 |
| 4 | 200, 203, 203 | 201, 201, 202 | 192, 195, 194 | 235, 201, 201 | 196, 202, 199 | 193, 209, 210 |
| 5 | 165, 134, 142 | 110, 103, 117 | 107, 145, 122 | 115, 117, 120 | 121, 126, 112 | 118, 121, 153 |
| 6 | 204, 117, 110 | 114, 112, 112 | 108, 120, 124 | 110, 116, 114 | 125, 128, 108 | 121, 142, 117 |
| 7 | 428, 404, 394 | 393, 413, 405 | 3097, 3093, 3106 | 3107, 3096, 3108 | 9099, 9103, 9099 | 9165, 9110, 9115 |
| 8 | 260, 254, 293 | 261, 266, 255 | 2066, 2065, 2075 | 2079, 2395, 2061 | 6079, 6077, 6065 | 6074, 6089, 6076 |
| 9 | 313, 300, 307 | 84, 85, 75 | 2099, 2087, 2084 | 80, 79, 86 | 6088, 6102, 6094 | 89, 82, 87 |
| 10 | 164, 176, 156 | 154, 165, 161 | 147, 144, 149 | 150, 152, 157 | 153, 151, 147 | 153, 150, 150 |

### Chrome

| Task | 100 ms old | 100 ms new | 1 s old | 1 s new | 3 s old | 3 s new |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 282, 255, 256 | 78, 55, 51 | 2051, 2055, 2057 | 50, 51, 50 | 6059, 6059, 6071 | 51, 67, 50 |
| 2 | 52, 45, 41 | 57, 54, 47 | 50, 46, 45 | 50, 50, 52 | 50, 45, 41 | 51, 58, 50 |
| 3 | 429, 423, 443 | 138, 131, 129 | 3131, 3134, 3135 | 129, 127, 148 | 9143, 9128, 9139 | 127, 144, 172 |
| 4 | 192, 178, 189 | 193, 188, 187 | 193, 193, 193 | 189, 193, 193 | 193, 190, 193 | 187, 189, 193 |
| 5 | 63, 62, 66 | 74, 66, 68 | 62, 81, 67 | 76, 75, 72 | 67, 62, 62 | 71, 74, 86 |
| 6 | 62, 62, 63 | 60, 71, 67 | 66, 62, 62 | 71, 68, 68 | 61, 66, 57 | 88, 127, 75 |
| 7 | 363, 362, 358 | 366, 357, 367 | 3061, 3064, 3053 | 3065, 3058, 3068 | 9062, 9063, 9062 | 9057, 9064, 9059 |
| 8 | 235, 231, 236 | 234, 234, 234 | 2031, 2036, 2033 | 2045, 2036, 2034 | 6032, 6033, 6035 | 6037, 6040, 6043 |
| 9 | 251, 251, 257 | 46, 50, 46 | 2056, 2055, 2056 | 50, 60, 71 | 6057, 6057, 6054 | 47, 46, 50 |
| 10 | 122, 125, 126 | 125, 125, 126 | 121, 125, 129 | 126, 130, 126 | 130, 131, 131 | 129, 125, 125 |
