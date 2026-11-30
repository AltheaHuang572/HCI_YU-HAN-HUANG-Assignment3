#!/usr/bin/env python3
"""
HCI Assignment 3 - Task 1.2  PVT-B data analysis
Usage:
    python analyze_pvtb.py pvtb.data.2026-xxxx.txt

PsyToolkit pvtb output columns (one row per trial):
    1 trial number
    2 outcome   1=correct, 2=too early (before stimulus), 3=too late,
                0=too early between 1 and 100 ms
    3 random delay / ISI (ms)
    4 total time so far (ms)
    5 RT from start of trial (unused, always 0 here)
    6 RT from stimulus onset (ms; 0 if pressed too early)   <- main RT column
    7 running mean RT
    8 trials so far
    9 cumulative lapses (omissions)
   10 cumulative commissions (pressed before stimulus)

Classification (as required by the assignment):
    false start : pressed before stimulus (outcome 2) or RT < 100 ms (outcome 0)
    lapse       : RT >= 500 ms, or outcome 3 (too late / no response)
    valid       : 100 ms <= RT < 500 ms

7 PVT scores (lecture slides "PVT Scores"):
    1 1/RT            : mean 1/RT (1/s) over all valid responses (RT >= 100 ms, lapses included)
    2 1/RT500         : mean 1/RT excluding lapses (RT < 500 ms)
    3 1/RT variability: range between the 10th and 90th percentile of 1/RT (1/s)
    4 False RT        : false response rate = false starts / stimuli shown x 100 (%)
    5 Lapses          : number and proportion of responses with RT >= 500 ms
    6 Fastest 10%     : mean 1/RT of the fastest 10% of RTs (1/s)
    7 Slowest 10%     : mean 1/RT of the slowest 10% of RTs (1/s)
Mean / median RT (ms) are also reported as extra descriptive statistics.

Outputs (written next to the input file):
    <name>_summary.csv   summary table
    <name>_summary.md    the same table in Markdown (paste into the report)
    <name>_rt_plot.png   RT over the session + RT distribution
"""
import sys
import csv
import math
import statistics
from pathlib import Path

FALSE_START_MS = 100
LAPSE_MS = 500


def load(path):
    trials = []
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            parts = line.split()
            if len(parts) < 6:
                continue
            v = [int(float(x)) for x in parts]
            trials.append({
                "trial": v[0], "outcome": v[1], "isi": v[2],
                "time_ms": v[3], "rt": v[5],
                "cum_lapse": v[8] if len(v) > 8 else None,
                "cum_commission": v[9] if len(v) > 9 else None,
            })
    if not trials:
        sys.exit(f"No data rows found in {path}")
    return trials


def classify(t):
    if t["outcome"] in (0, 2) or (t["outcome"] == 1 and t["rt"] < FALSE_START_MS):
        return "false_start"
    if t["outcome"] == 3 or t["rt"] >= LAPSE_MS:
        return "lapse"
    return "valid"


def percentile(sorted_vals, q):
    """Linear-interpolation percentile (same as numpy.percentile default)."""
    if not sorted_vals:
        return math.nan
    pos = (len(sorted_vals) - 1) * q / 100.0
    lo, hi = math.floor(pos), math.ceil(pos)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)


def compute_metrics(trials):
    for t in trials:
        t["type"] = classify(t)
    # RT sample = every genuine response to a stimulus (RT >= 100 ms), lapses included
    rts = sorted(t["rt"] for t in trials if t["type"] in ("valid", "lapse") and t["rt"] > 0)
    n = len(rts)
    k = max(1, round(n * 0.10))
    recip = lambda xs: [1000.0 / x for x in xs]          # 1/RT in 1/s
    speeds = sorted(recip(rts))                           # ascending speed
    speeds_nolapse = recip([r for r in rts if r < LAPSE_MS])

    counts = {
        "total": len(trials),
        "stimuli": sum(t["outcome"] != 2 for t in trials),   # stimulus actually shown
        "valid": sum(t["type"] == "valid" for t in trials),
        "false_start": sum(t["type"] == "false_start" for t in trials),
        "fs_before": sum(t["outcome"] == 2 for t in trials),
        "fs_fast": sum(t["type"] == "false_start" and t["outcome"] != 2 for t in trials),
        "lapse": sum(t["type"] == "lapse" for t in trials),
    }
    counts["error"] = counts["false_start"] + counts["lapse"]

    nan = math.nan
    metrics = {
        # 1. Mean 1/RT over all valid responses (lapses included)
        "mean_speed": statistics.mean(speeds) if n else nan,
        # 2. Mean 1/RT excluding lapses
        "mean_speed_nolapse": statistics.mean(speeds_nolapse) if speeds_nolapse else nan,
        # 3. 10th-90th percentile range of 1/RT
        "speed_p10": percentile(speeds, 10),
        "speed_p90": percentile(speeds, 90),
        # 4. False responses / valid stimuli (%)
        "false_rate": 100.0 * counts["false_start"] / counts["stimuli"] if counts["stimuli"] else nan,
        # 5. Lapses (count and proportion of responses)
        "lapses": counts["lapse"],
        "lapse_pct": 100.0 * counts["lapse"] / counts["stimuli"] if counts["stimuli"] else nan,
        # 6. Mean 1/RT of the fastest 10% (= highest speeds)
        "fastest10_speed": statistics.mean(speeds[-k:]) if n else nan,
        # 7. Mean 1/RT of the slowest 10% (= lowest speeds)
        "slowest10_speed": statistics.mean(speeds[:k]) if n else nan,
        # extra descriptive stats (not part of the 7)
        "mean_rt": statistics.mean(rts) if n else nan,
        "median_rt": statistics.median(rts) if n else nan,
        "n_rt": n, "k10": k,
    }
    metrics["speed_range"] = metrics["speed_p90"] - metrics["speed_p10"]
    return counts, metrics


def rows_for_table(c, m):
    return [
        ("Basic", "Total trials", c["total"], "trials",
         f"all rows ({c['stimuli']} stimuli shown + {c['fs_before']} pre-stimulus presses)"),
        ("Basic", "Valid trials", c["valid"], "trials", f"{FALSE_START_MS} ms <= RT < {LAPSE_MS} ms"),
        ("Basic", "Error trials", c["error"], "trials", "false starts + lapses"),
        ("Basic", "  - False starts", c["false_start"], "trials",
         f"before stimulus: {c['fs_before']}; RT < {FALSE_START_MS} ms: {c['fs_fast']}"),
        ("Basic", "  - Lapses", c["lapse"], "trials", f"RT >= {LAPSE_MS} ms or no response"),
        ("PVT", "1. 1/RT", f"{m['mean_speed']:.3f}", "1/s",
         f"mean of 1000/RT over all {m['n_rt']} valid responses (lapses included)"),
        ("PVT", "2. 1/RT500", f"{m['mean_speed_nolapse']:.3f}", "1/s",
         f"mean 1/RT excluding lapses (only RT < {LAPSE_MS} ms)"),
        ("PVT", "3. 1/RT variability", f"{m['speed_range']:.3f}", "1/s",
         f"P90 - P10 of 1/RT ({m['speed_p90']:.3f} - {m['speed_p10']:.3f})"),
        ("PVT", "4. False RT", f"{m['false_rate']:.2f}", "%",
         f"{c['false_start']} false starts / {c['stimuli']} stimuli"),
        ("PVT", "5. Lapses", f"{m['lapses']} ({m['lapse_pct']:.2f}%)", "count",
         f"RT >= {LAPSE_MS} ms; % of {c['stimuli']} stimuli"),
        ("PVT", "6. Fastest 10%", f"{m['fastest10_speed']:.3f}", "1/s",
         f"mean 1000/RT of the {m['k10']} fastest RTs"),
        ("PVT", "7. Slowest 10%", f"{m['slowest10_speed']:.3f}", "1/s",
         f"mean 1000/RT of the {m['k10']} slowest RTs"),
        ("Extra", "Mean RT", f"{m['mean_rt']:.1f}", "ms", "descriptive only"),
        ("Extra", "Median RT", f"{m['median_rt']:.1f}", "ms", "descriptive only"),
    ]


def sanity_check(trials, c):
    """Compare with PsyToolkit's own cumulative counters (columns 9, 10)."""
    last = trials[-1]
    notes = []
    if last["cum_commission"] is not None and last["cum_commission"] != c["fs_before"]:
        notes.append(f"PsyToolkit commissions = {last['cum_commission']}, "
                     f"pre-stimulus presses counted here = {c['fs_before']}")
    if last["cum_lapse"] is not None and last["cum_lapse"] != c["lapse"]:
        notes.append(f"PsyToolkit lapses = {last['cum_lapse']}, lapses counted here = {c['lapse']}")
    if trials[0]["trial"] != 1:
        notes.append(f"The file starts at trial {trials[0]['trial']}, not 1")
    return notes


def plot(trials, m, out_png, title):
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("(matplotlib is not installed, skipping the plot: pip install matplotlib)")
        return
    BLUE, ORANGE, RED = "#257de0", "#f2a600", "#d03b3b"
    INK, MUTED, GRID = "#1f1f1f", "#6b6b6b", "#e6e6e6"
    plt.rcParams.update({"font.size": 10, "axes.edgecolor": MUTED, "axes.labelcolor": INK,
                         "xtick.color": MUTED, "ytick.color": MUTED})
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11, 3.8), gridspec_kw={"width_ratios": [2.4, 1]})

    def series(kind):
        return [(t["time_ms"] / 1000, t["rt"]) for t in trials if t["type"] == kind]

    v = series("valid")
    ax1.plot([x for x, _ in v], [y for _, y in v], color=BLUE, lw=1, alpha=.45, zorder=1)
    ax1.scatter([x for x, _ in v], [y for _, y in v], s=26, color=BLUE, edgecolor="white", lw=1, zorder=3, label="Valid")
    lp = series("lapse")
    if lp:
        ax1.scatter([x for x, _ in lp], [y for _, y in lp], s=34, color=ORANGE, edgecolor="white", lw=1,
                    marker="s", zorder=3, label=f"Lapse (>= {LAPSE_MS} ms)")
    fs = [t for t in trials if t["type"] == "false_start"]
    if fs:
        ax1.scatter([t["time_ms"] / 1000 for t in fs], [t["rt"] for t in fs], s=40, color=RED,
                    marker="x", lw=2, zorder=3, label="False start")
    ax1.axhline(LAPSE_MS, color=ORANGE, ls="--", lw=1)
    ax1.axhline(m["median_rt"], color=MUTED, ls=":", lw=1, label=f"Median {m['median_rt']:.0f} ms")
    ax1.text(1, LAPSE_MS + 8, f"lapse threshold {LAPSE_MS} ms", color=MUTED, fontsize=8)
    ax1.set_xlim(0, 182)
    ax1.set_ylim(0, max(560, max(t["rt"] for t in trials) + 40))
    ax1.set_xlabel("Time in session (s)")
    ax1.set_ylabel("Reaction time (ms)")
    ax1.set_title("RT across the 3-min session", loc="left", color=INK)
    ax1.legend(frameon=False, fontsize=8, loc="upper right", ncol=4, bbox_to_anchor=(1, 1.12))

    rts = [t["rt"] for t in trials if t["rt"] >= FALSE_START_MS]
    bins = range(100, max(rts) + 25, 20)
    ax2.hist(rts, bins=bins, color=BLUE, edgecolor="white", lw=1.5)
    ax2.axvline(m["median_rt"], color=MUTED, ls=":", lw=1)
    ax2.set_xlabel("Reaction time (ms)")
    ax2.set_ylabel("Count")
    ax2.set_title("RT distribution", loc="left", color=INK)

    for ax in (ax1, ax2):
        ax.grid(axis="y", color=GRID, lw=.8)
        ax.set_axisbelow(True)
        for s in ("top", "right"):
            ax.spines[s].set_visible(False)
    fig.suptitle(title, x=0.01, ha="left", fontsize=11, color=INK)
    fig.tight_layout()
    fig.savefig(out_png, dpi=200)
    print(f"Plot saved: {out_png}")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    path = Path(sys.argv[1])
    trials = load(path)
    counts, metrics = compute_metrics(trials)
    rows = rows_for_table(counts, metrics)

    # console output
    print(f"\nPVT-B summary for {path.name}\n" + "=" * 78)
    for _, name, val, unit, note in rows:
        print(f"{name:<32}{str(val):>10} {unit:<7} {note}")
    for n in sanity_check(trials, counts):
        print("Note:", n)

    stem = path.with_suffix("")
    with open(f"{stem}_summary.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Section", "Measure", "Value", "Unit", "Definition"])
        w.writerows(rows)
    with open(f"{stem}_summary.md", "w", encoding="utf-8") as f:
        f.write("| Measure | Value | Unit | Definition |\n|---|---:|---|---|\n")
        for _, name, val, unit, note in rows:
            f.write(f"| {name.strip()} | {val} | {unit} | {note} |\n")
    print(f"\nTable saved: {stem}_summary.csv, {stem}_summary.md")
    plot(trials, metrics, f"{stem}_rt_plot.png", f"PVT-B results - {path.name}")


if __name__ == "__main__":
    main()
