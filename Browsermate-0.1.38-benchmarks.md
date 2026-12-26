# Browsermate 0.1.38 Turbo benchmarks

Each browser ran eight tasks five times per version. The table compares the total task time across all 40 runs and the median time from button enablement to click. The model adapters used **simulated 100 ms responses**. Live GPT latency, credit usage and comparisons with other products remain unmeasured.

| Browser | 0.1.37 | 0.1.38 | Time saved | Model calls | Button response |
|---|---:|---:|---:|---:|---:|
| Chrome | 19.252 s | 8.658 s | 55.0% | 135 → 50 | 144.4 → 9.2 ms |
| Firefox | 20.723 s | 10.653 s | 48.6% | 135 → 50 | 159 → 13 ms |

## Median time per task

Times are in milliseconds. Each arrow goes from 0.1.37 to 0.1.38. Model call counts per run were identical across the two browsers.

| Scenario | Model calls | Chrome | Firefox |
|---|---:|---:|---:|
| Fill three supplied values | 2 → 2 | 312 → 271 | 328 → 291 |
| Draft three fictional fields | 0 → 0 | 91 → 60 | 113 → 89 |
| Set ten dropdowns | 11 → 3 | 1406 → 460 | 1465 → 525 |
| Click a delayed button | 2 → 0 | 354 → 193 | 368 → 200 |
| Use three unquoted commands | 7 → 0 | 860 → 67 | 892 → 121 |
| Use three quoted commands | 0 → 0 | 135 → 64 | 164 → 119 |
| Open and inspect a menu | 3 → 3 | 417 → 371 | 439 → 405 |
| Locate one menu | 2 → 2 | 264 → 234 | 275 → 256 |

The largest gains came from eliminating seven calls for an unquoted form sequence and reducing the ten-dropdown task from eleven calls to three. Tasks that still required the same number of model decisions saw smaller gains.

## Method

- The 0.1.37 sources matched the prior release ZIPs byte for byte. Both versions used temporary headless browser profiles and the same local HTML fixtures, commands and scripted response logic. The benchmark used temporary extension copies with a local reporting hook.
- Chrome used the Gemini request adapter with a simulated fetch response. Firefox used the GPT-6.3 Astra adapter with a simulated native port and Fast disabled. Both adapters received a 100 ms delay per decision. The simulator returned groups only when the request schema allowed them.
- The clock ran from task start to completion. Each run required a finished status and the expected values, button click or event sequence. The delayed button was initially disabled and enabled about 170 ms after arming. The page measured the interval from enablement to its click handler separately.
- The unquoted sequence was `Set City to Kyoto then choose English from Language then click Details`. The ten dropdowns required Option 1 for Filter 1 through Option 10 for Filter 10. The fictional draft had to fill all three fields and leave the submit button untouched.

## Chrome samples

| Scenario | 0.1.37 times in ms | 0.1.38 times in ms |
|---|---|---|
| Fill three supplied values | 331, 312, 306, 315, 292 | 306, 267, 271, 281, 271 |
| Draft three fictional fields | 91, 113, 88, 91, 105 | 60, 74, 74, 59, 54 |
| Set ten dropdowns | 1395, 1403, 1410, 1413, 1406 | 460, 463, 460, 458, 468 |
| Click a delayed button | 354, 351, 355, 354, 355 | 196, 193, 189, 193, 193 |
| Use three unquoted commands | 878, 870, 860, 858, 859 | 65, 81, 67, 68, 58 |
| Use three quoted commands | 138, 138, 126, 135, 135 | 66, 67, 58, 58, 64 |
| Open and inspect a menu | 412, 409, 423, 431, 417 | 378, 371, 360, 365, 371 |
| Locate one menu | 267, 264, 266, 264, 262 | 233, 233, 237, 234, 234 |
| Button enablement to click only | 147.2, 140.1, 143.5, 148, 144.4 | 11.2, 9.2, 7.9, 8.5, 9.8 |

## Firefox samples

| Scenario | 0.1.37 times in ms | 0.1.38 times in ms |
|---|---|---|
| Fill three supplied values | 766, 390, 328, 318, 321 | 709, 460, 287, 291, 289 |
| Draft three fictional fields | 113, 114, 111, 112, 122 | 112, 82, 89, 93, 83 |
| Set ten dropdowns | 1465, 1448, 1406, 1467, 1490 | 525, 529, 505, 536, 520 |
| Click a delayed button | 381, 365, 369, 368, 368 | 235, 199, 200, 205, 200 |
| Use three unquoted commands | 878, 888, 894, 892, 892 | 127, 121, 112, 131, 116 |
| Use three quoted commands | 164, 188, 194, 164, 160 | 119, 118, 121, 123, 114 |
| Open and inspect a menu | 443, 454, 431, 431, 439 | 419, 405, 410, 386, 395 |
| Locate one menu | 275, 272, 277, 292, 273 | 264, 256, 253, 256, 258 |
| Button enablement to click only | 164, 153, 159, 160, 152 | 43, 11, 11, 14, 13 |
