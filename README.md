# HCI Assignment 3 — Vigilance & the Psychomotor Vigilance Test (PVT)

Human-Computer Interaction, Autumn 2026

| | |
|---|---|
| **Task 2 live demo** | https://altheahuang572.github.io/HCI_YU-HAN-HUANG-Assignment3/ |
| **Task 2 source** | `index.html`, `style.css`, `app.js` |
| **Task 1 analysis** | `task1/analyze_pvtb.py` |

---

## Task 1 — PVT-B data analysis

Analyses the PsyToolkit Brief PVT (pvtb) data file and reports trial counts plus the 7 PVT scores from the lecture: 1/RT, 1/RT500, 1/RT variability, False RT, Lapses, Fastest 10%, Slowest 10%.

```bash
cd task1
pip install -r requirements.txt
python analyze_pvtb.py pvtb.data.2026-STUDENTID.txt
```

Outputs, written next to the data file:
- `*_summary.csv`
- `*_summary.md` (Markdown table for the report)
- `*_rt_plot.png`

`sample_pvt_test.txt` is a practice run you can use to test the script.

---

## Task 2 — Focus Sprout: Ambient Micro-PVT for Study Sessions

### How to run
1. Open the **Live demo** link above, or download the repo and double-click `index.html` (Chrome / Edge recommended; no install or server needed).
2. Press F11 for full screen, choose the settings, and click 「開始專注」.
3. When the plant in the bottom-right corner wilts (turns brown and droops, and the card background turns amber), press **Space** right away, or click the plant.
4. At the end (3 minutes by default) the report screen appears with the 7 PVT metrics, the trial counts, an RT-over-time chart, and buttons to download the CSV / JSON.

### Files
| File | Contents |
|---|---|
| `index.html` | Layout for the three screens (setup, session, results) and the plant SVG |
| `style.css` | Styles |
| `app.js` | PVT logic: random ISI, timing, false-start / lapse classification, fatigue detection, metric calculation, chart, export |

### Core PVT mechanics
- **Random ISI**: drawn from a uniform distribution. Presets are 1–4 s (PVT-B), 1–3 s, and 2–10 s; a custom range is also available.
- **Stimulus onset timing**: the wilted image is swapped in inside `requestAnimationFrame`, and `performance.now()` is recorded in the next frame as the onset, which is roughly when the image actually reaches the screen.
- **Response timing**: `event.timeStamp` of the keydown / pointerdown event, which uses the same high-resolution clock as `performance.now()`. Held-key auto-repeats are ignored.
- **False start**: a press before the stimulus appears (logged as `premature`, ISI restarts), or RT < 100 ms (logged as `false_start`).
- **Lapse**: RT ≥ 500 ms (adjustable), or no response within 10 s (logged as `timeout`).
- **Tab switching**: the session pauses automatically and the interrupted trial is discarded, because browsers throttle timers in hidden tabs and timing would become unreliable.
- **No predictive cues**: the plant grows only right after a response and never changes during the ISI. The stimulus always appears at the same position and size.

### Fatigue detection and break suggestions
- Baseline = median of the first 5 valid RTs.
- After each trial, the last 6 stimulus trials are checked. If **lapses ≥ 2** or **window median RT > baseline × 1.25**, a 「zZ」 appears next to the plant and a non-blocking banner at the top suggests a break (at most once per 60 s).
- The 「精神值」 bar maps the window median from 250 ms (100) to 500 ms (0), minus 15 per lapse.

### The 7 PVT metrics (from the lecture slides "PVT Scores")
RT sample = all responses with RT ≥ 100 ms (lapses included; timeouts and false starts excluded). 1/RT = 1000/RT, in 1/s.
1. **1/RT**: mean reciprocal RT over all valid responses
2. **1/RT500**: mean 1/RT excluding lapses, counts only RT < 500 ms
3. **1/RT variability**: range between the 10th and 90th percentile of 1/RT, performance variability; smaller is more stable
4. **False RT (%)**: false starts ÷ stimuli presented × 100
5. **Lapses**: number and proportion of responses with RT ≥ 500 ms (no-response timeouts count as lapses)
6. **Fastest 10%**: mean 1/RT of the fastest 10%, best-case speed
7. **Slowest 10%**: mean 1/RT of the slowest 10%, near-lapse responses; lower means more fatigue

The results screen also lists mean and median RT (ms) for reference.

### CSV columns
`participant, trial, time_s, isi_ms, rt_ms, type, input_method`
`type` ∈ `valid | lapse | timeout | false_start | premature`. For `premature`, `rt_ms` is negative (how early the press came relative to the scheduled onset).

### Known limitations
- Display refresh adds about ±1 frame of error (≈16.7 ms at 60 Hz).
- Keyboard and USB polling add another 1–8 ms. Web Audio playback adds roughly 10–40 ms of latency, so RTs with the sound cue enabled come out slightly high.
- Space only registers while this page has focus. For other work, use a second window or monitor and keep this page in the foreground.

---

### Design Rationale (draft, ~240 words)

Traditional PVTs are deliberately monotonous: users stare at an empty screen waiting for a counter, which quickly feels like a chore. **Focus Sprout** re-frames the PVT as an *ambient study companion*. While students read or work, a small potted plant sits in the screen's corner; at unpredictable moments (uniform random ISI, 1–4 s in the brief version) it suddenly wilts, and the user "waters" it by pressing the spacebar. Fast responses make the plant grow leaves and eventually bloom, giving a light sense of care and progress instead of a sterile number. When a sliding window detects rising RTs or repeated lapses, the plant shows a sleepy "zZ" and gently suggests a break, turning vigilance measurement into actionable, context-aware feedback.

Measurement validity is preserved by keeping the stimulus at a **fixed location and size**, responding with a **single, stationary key** (so Fitts's-Law movement time is effectively zero and RT reflects alertness, not pointing skill), and timestamping onset and input with the browser's high-resolution clock. The plant never changes during the ISI, so the game layer adds no predictive cues; pre-stimulus presses are logged as false starts.

The design draws on **peripheral attention and calm technology**: the widget stays at the edge of attention and moves to the center only when needed. The wilt is a high-contrast change in both colour and shape, which makes it salient in peripheral vision while keeping **cognitive load** low during the primary study task. An optional sound cue adds a **multimodal** channel.
