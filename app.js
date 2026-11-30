/* =====================================================================
 * Focus Sprout — Ambient micro-PVT for study sessions
 * HCI Assignment 3, Task 2
 *
 * 核心 PVT 機制：
 *   - 隨機 ISI（均勻分布，可設定範圍）
 *   - 刺激出現時間：在 requestAnimationFrame 內改變畫面，
 *     於下一個 frame 記錄 performance.now() 作為 onset（約等於實際上屏時間）
 *   - 反應時間：KeyboardEvent / PointerEvent 的 event.timeStamp
 *     （與 performance.now() 同一時鐘，精度遠高於 Date.now()）
 *   - 搶按：ISI 期間按鍵（premature），或 RT < 100 ms
 *   - Lapse：RT ≥ lapse 門檻（預設 500 ms），或超過 timeout 沒有反應
 * ===================================================================== */

(() => {
  'use strict';

  // ---------------- 設定 ----------------
  const CFG = {
    durationSec: 180,
    isiMin: 1000,
    isiMax: 4000,
    lapseMs: 500,
    falseStartMs: 100,
    timeoutMs: 10000,    // 超過此時間未反應 → 記為 timeout（算 lapse）
    feedbackMs: 700,     // 顯示 RT 的時間（期間的按鍵不計）
    sound: false,
    windowN: 6,          // 疲勞偵測的滑動視窗（最近 N 個刺激試次）
    baselineN: 5,        // 以最初 N 個有效反應的中位數當基準
    slowRatio: 1.25,     // 視窗中位數 > 基準 × 1.25 → 疲勞
    lapseInWindow: 2,    // 視窗內 lapse ≥ 2 → 疲勞
    alertCooldownMs: 60000,
  };

  // ---------------- DOM ----------------
  const $ = (id) => document.getElementById(id);
  const screens = { setup: $('setup'), session: $('session'), results: $('results') };
  const el = {
    healthy: $('plantHealthy'), wilted: $('plantWilted'), flower: $('flower'),
    leaves: Array.from(document.querySelectorAll('#plantHealthy .leaf')),
    plantBtn: $('plantBtn'), widget: document.querySelector('.widget'), bubble: $('rtBubble'), zzz: $('zzz'),
    timeLeft: $('timeLeft'), meter: $('meterFill'),
    statWater: $('statWater'), statLapse: $('statLapse'), statFS: $('statFS'),
    toast: $('toast'), pause: $('pauseOverlay'),
  };

  // ---------------- 狀態 ----------------
  let S = null;

  function newState() {
    return {
      pid: 'P01',
      phase: 'running',      // running | paused | done
      trialState: 'idle',    // idle | isi | pending | stim | feedback
      sessionStart: 0,       // performance.now() at start
      pausedTotal: 0,
      pauseStartedAt: 0,
      isiStart: 0,
      isi: 0,
      onset: 0,
      timers: { isi: null, timeout: null, feedback: null, clock: null },
      trials: [],            // 每個事件一筆（刺激試次或 ISI 期間的搶按）
      alerts: [],            // 休息提醒 { t (秒), reason }
      lastAlertAt: -Infinity,
      baseline: null,
      goodStreak: 0,
      startedWall: new Date(),
    };
  }

  const now = () => performance.now();
  const elapsed = () => {
    const pausing = S.phase === 'paused' ? now() - S.pauseStartedAt : 0;
    return now() - S.sessionStart - S.pausedTotal - pausing;
  };
  const randIsi = () => Math.round(CFG.isiMin + Math.random() * (CFG.isiMax - CFG.isiMin));

  function show(name) {
    Object.values(screens).forEach((s) => s.classList.remove('active'));
    screens[name].classList.add('active');
  }

  // ---------------- 音效（Web Audio，預先建立以降低延遲） ----------------
  let audioCtx = null;
  function initAudio() {
    if (!CFG.sound) return;
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  }
  function chime() {
    if (!CFG.sound || !audioCtx) return;
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.exponentialRampToValueAtTime(660, t + 0.18);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  // ---------------- 盆栽外觀 ----------------
  function setWilted(on) {
    el.healthy.classList.toggle('hidden', on);
    el.wilted.classList.toggle('hidden', !on);
    el.widget.classList.toggle('thirsty', on);
  }
  function updateGrowth() {
    // 盆栽只在「反應之後」才長大，不會在 ISI 中變化，避免產生可預期的線索
    const good = S.trials.filter((t) => t.type === 'valid').length;
    const nLeaves = Math.min(el.leaves.length, 2 + Math.floor(good / 3));
    el.leaves.forEach((lf, i) => lf.classList.toggle('hidden', i >= nLeaves));
    el.flower.classList.toggle('hidden', S.goodStreak < 5);
  }
  function showBubble(text, cls) {
    el.bubble.textContent = text;
    el.bubble.className = 'rt-bubble' + (cls ? ' ' + cls : '');
  }
  function hideBubble() { el.bubble.classList.add('hidden'); }

  // ---------------- 試次流程 ----------------
  function startIsi() {
    if (S.phase !== 'running') return;
    if (elapsed() >= CFG.durationSec * 1000) { endSession(); return; }
    S.trialState = 'isi';
    S.isi = randIsi();
    S.isiStart = now();
    S.timers.isi = setTimeout(presentStimulus, S.isi);
  }

  function presentStimulus() {
    if (S.phase !== 'running' || S.trialState !== 'isi') return;
    requestAnimationFrame(() => {
      if (S.phase !== 'running' || S.trialState !== 'isi') return;
      setWilted(true);
      chime();
      S.trialState = 'pending';
      S.onset = now();               // 先記一個保底值
      requestAnimationFrame(() => {
        // 這個 callback 執行時，上一個 frame（含枯萎畫面）已經送出顯示
        if (S.trialState === 'pending') {
          S.onset = now();
          S.trialState = 'stim';
        }
      });
      S.timers.timeout = setTimeout(onTimeout, CFG.timeoutMs);
    });
  }

  function respond(ts, method) {
    if (!S || S.phase !== 'running') return;

    if (S.trialState === 'isi') {
      // 刺激尚未出現就按 → 搶按（premature），重新開始 ISI
      clearTimeout(S.timers.isi);
      const scheduledOnset = S.isiStart + S.isi;
      record({ isi: S.isi, rt: Math.round(ts - scheduledOnset), type: 'premature', method });
      S.goodStreak = 0;
      showBubble('太早了！', 'bad');
      S.trialState = 'feedback';
      S.timers.feedback = setTimeout(() => { hideBubble(); startIsi(); }, CFG.feedbackMs);
      return;
    }

    if (S.trialState === 'pending' || S.trialState === 'stim') {
      clearTimeout(S.timers.timeout);
      const rt = Math.round(ts - S.onset);
      let type = 'valid';
      if (rt < CFG.falseStartMs) type = 'false_start';
      else if (rt >= CFG.lapseMs) type = 'lapse';
      record({ isi: S.isi, rt, type, method });

      setWilted(false);
      if (type === 'valid') { S.goodStreak++; showBubble(`${rt} ms`); }
      else if (type === 'lapse') { S.goodStreak = 0; showBubble(`${rt} ms 有點慢`, 'slow'); }
      else { S.goodStreak = 0; showBubble('太快了（<100 ms）', 'bad'); }

      afterStimTrial();
      S.trialState = 'feedback';
      S.timers.feedback = setTimeout(() => { hideBubble(); startIsi(); }, CFG.feedbackMs);
    }
    // idle / feedback 期間的按鍵忽略
  }

  function onTimeout() {
    if (S.trialState !== 'stim' && S.trialState !== 'pending') return;
    record({ isi: S.isi, rt: null, type: 'timeout', method: 'none' });
    setWilted(false);
    S.goodStreak = 0;
    showBubble('沒有反應…', 'bad');
    afterStimTrial();
    S.trialState = 'feedback';
    S.timers.feedback = setTimeout(() => { hideBubble(); startIsi(); }, CFG.feedbackMs);
  }

  function record(t) {
    S.trials.push({
      trial: S.trials.length + 1,
      time_s: +(elapsed() / 1000).toFixed(3),
      ...t,
    });
    updateLiveStats();
  }

  // ---------------- 疲勞偵測 & 休息建議 ----------------
  const stimTrials = () => S.trials.filter((t) => t.type !== 'premature');
  const median = (a) => {
    if (!a.length) return NaN;
    const s = [...a].sort((x, y) => x - y);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  function afterStimTrial() {
    updateGrowth();
    const valid = S.trials.filter((t) => t.type === 'valid');
    if (S.baseline === null && valid.length >= CFG.baselineN) {
      S.baseline = median(valid.slice(0, CFG.baselineN).map((t) => t.rt));
    }

    const win = stimTrials().slice(-CFG.windowN);
    const lapsesWin = win.filter((t) => t.type === 'lapse' || t.type === 'timeout').length;
    const rtsWin = win.filter((t) => t.rt !== null && t.rt >= CFG.falseStartMs).map((t) => t.rt);
    const medWin = median(rtsWin);

    // 精神值：中位數 250 ms → 100，500 ms → 0，每個 lapse 再扣 15
    let score = isNaN(medWin) ? 100 : 100 - ((medWin - 250) / 250) * 100;
    score -= lapsesWin * 15;
    score = Math.max(0, Math.min(100, score));
    el.meter.style.width = score + '%';
    el.meter.style.background = score > 60 ? 'var(--green-l)' : score > 30 ? 'var(--amber)' : 'var(--red)';

    const slow = S.baseline !== null && win.length >= CFG.windowN && medWin > S.baseline * CFG.slowRatio;
    const lapsy = lapsesWin >= CFG.lapseInWindow;
    const tired = slow || lapsy;
    el.zzz.classList.toggle('hidden', !tired);

    if (tired && now() - S.lastAlertAt > CFG.alertCooldownMs) {
      S.lastAlertAt = now();
      const reason = lapsy
        ? `最近 ${win.length} 次中有 ${lapsesWin} 次恍神`
        : `反應比剛開始慢了 ${Math.round((medWin / S.baseline - 1) * 100)}%`;
      S.alerts.push({ t: +(elapsed() / 1000).toFixed(1), reason });
      showToast(`🌱 ${reason}，要不要起來喝口水、休息 5 分鐘？`);
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    el.toast.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = msg;
    const btn = document.createElement('button');
    btn.textContent = '我知道了';
    btn.addEventListener('click', () => el.toast.classList.add('hidden'));
    el.toast.append(span, btn);
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 8000);
  }

  function updateLiveStats() {
    const c = countTypes(S.trials);
    el.statWater.textContent = c.valid;
    el.statLapse.textContent = c.lapse + c.timeout;
    el.statFS.textContent = c.false_start + c.premature;
  }

  // ---------------- 計時器 ----------------
  function tickClock() {
    const left = Math.max(0, CFG.durationSec - elapsed() / 1000);
    const m = Math.floor(left / 60), s = Math.floor(left % 60);
    el.timeLeft.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    // 時間到時若正在等待 ISI，就直接結束；若刺激正在顯示，等這一回合結束
    if (left <= 0 && S.trialState === 'isi') { clearTimeout(S.timers.isi); endSession(); }
  }

  // ---------------- 暫停（切換分頁時 rAF 會停，計時不可靠） ----------------
  function onVisibility() {
    if (!S || S.phase === 'done') return;
    if (document.hidden && S.phase === 'running') {
      S.phase = 'paused';
      S.pauseStartedAt = now();
      clearTimeout(S.timers.isi); clearTimeout(S.timers.timeout); clearTimeout(S.timers.feedback);
      if (S.trialState === 'pending' || S.trialState === 'stim') {
        // 刺激顯示中被打斷 → 這一回合作廢，不計入
        setWilted(false);
      }
      hideBubble();
      S.trialState = 'idle';
      el.pause.classList.remove('hidden');
    } else if (!document.hidden && S.phase === 'paused') {
      S.pausedTotal += now() - S.pauseStartedAt;
      S.phase = 'running';
      el.pause.classList.add('hidden');
      setTimeout(startIsi, 800);
    }
  }

  // ---------------- 開始 / 結束 ----------------
  function readSetup() {
    CFG.durationSec = +$('duration').value;
    const preset = $('isiPreset').value;
    if (preset === 'custom') {
      CFG.isiMin = Math.max(200, +$('isiMin').value || 1000);
      CFG.isiMax = Math.max(CFG.isiMin + 100, +$('isiMax').value || 4000);
    } else {
      [CFG.isiMin, CFG.isiMax] = preset.split('-').map(Number);
    }
    CFG.lapseMs = Math.max(150, +$('lapseMs').value || 500);
    CFG.sound = $('sound').checked;
  }

  function startSession() {
    readSetup();
    S = newState();
    S.pid = $('pid').value.trim() || 'P01';
    initAudio();
    setWilted(false);
    hideBubble();
    el.toast.classList.add('hidden');
    el.zzz.classList.add('hidden');
    el.meter.style.width = '100%';
    el.meter.style.background = 'var(--green-l)';
    updateGrowth();
    updateLiveStats();
    show('session');
    S.sessionStart = now();
    tickClock();
    S.timers.clock = setInterval(tickClock, 250);
    // 開始後先等 1.5 秒讓使用者就位
    S.trialState = 'idle';
    setTimeout(startIsi, 1500);
  }

  function endSession() {
    if (!S || S.phase === 'done') return;
    S.phase = 'done';
    Object.values(S.timers).forEach((t) => { clearTimeout(t); clearInterval(t); });
    setWilted(false);
    renderResults();
    show('results');
  }

  // ---------------- 指標計算 ----------------
  function countTypes(trials) {
    const c = { valid: 0, lapse: 0, timeout: 0, false_start: 0, premature: 0 };
    trials.forEach((t) => { c[t.type]++; });
    return c;
  }

  /**
   * 7 項 PVT 指標（依上課投影片 "PVT Scores"）
   *  RT 樣本 = 所有 RT ≥ 100 ms 的反應（含 lapse，不含 timeout 與搶按）
   *  1 Mean 1/RT              2 Mean 1/RT（排除 lapse）
   *  3 1/RT 第 10–90 百分位距  4 False response rate（%）
   *  5 Lapses（次數與比例）    6 最快 10% 的 1/RT 平均   7 最慢 10% 的 1/RT 平均
   */
  function percentile(sorted, q) {
    if (!sorted.length) return NaN;
    const pos = (sorted.length - 1) * q / 100;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function computeMetrics(trials) {
    const c = countTypes(trials);
    const rts = trials.filter((t) => t.type === 'valid' || t.type === 'lapse').map((t) => t.rt);
    const sorted = [...rts].sort((a, b) => a - b);
    const n = sorted.length;
    const k = Math.max(1, Math.round(n * 0.1));
    const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
    const speeds = sorted.map((r) => 1000 / r).sort((a, b) => a - b);   // 1/RT，單位 1/s，由慢到快
    const speedsNoLapse = sorted.filter((r) => r < CFG.lapseMs).map((r) => 1000 / r);
    const stimuli = c.valid + c.lapse + c.timeout + c.false_start;      // 實際出現的刺激數
    const falseStarts = c.false_start + c.premature;
    const lapses = c.lapse + c.timeout;
    const p10 = percentile(speeds, 10), p90 = percentile(speeds, 90);

    return {
      counts: {
        stimuli, valid: c.valid, lapses, lapseRt: c.lapse, timeouts: c.timeout,
        falseStarts, premature: c.premature, fastFS: c.false_start,
        errors: lapses + falseStarts, total: trials.length,
      },
      meanSpeed: mean(speeds),
      meanSpeedNoLapse: mean(speedsNoLapse),
      speedP10: p10, speedP90: p90, speedRange: p90 - p10,
      falseRate: stimuli ? (100 * falseStarts) / stimuli : NaN,
      lapses, lapsePct: stimuli ? (100 * lapses) / stimuli : NaN,
      fastest10Speed: n ? mean(speeds.slice(-k)) : NaN,
      slowest10Speed: n ? mean(speeds.slice(0, k)) : NaN,
      meanRT: mean(sorted), medianRT: median(sorted),
      nRT: n, k10: k,
    };
  }

  // ---------------- 結果頁 ----------------
  const fmt = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '—');

  function renderResults() {
    const M = computeMetrics(S.trials);
    S.metrics = M;
    const durMin = (elapsed() / 60000).toFixed(1);
    $('resultMeta').textContent =
      `受試者 ${S.pid}｜${S.startedWall.toLocaleString('zh-TW')}｜實際時長 ${durMin} 分鐘｜ISI ${CFG.isiMin / 1000}–${CFG.isiMax / 1000} 秒｜Lapse 門檻 ${CFG.lapseMs} ms`;

    $('metricsTable').innerHTML = `
      <tr><th>#</th><th>指標</th><th style="text-align:right">數值</th><th>定義</th></tr>
      <tr><td>1</td><td>1/RT</td><td class="num">${fmt(M.meanSpeed, 2)} /s</td><td class="def">所有有效反應（含 lapse）的 1000/RT 平均</td></tr>
      <tr><td>2</td><td>1/RT500</td><td class="num">${fmt(M.meanSpeedNoLapse, 2)} /s</td><td class="def">排除 lapse 的 1/RT 平均（只計 RT &lt; ${CFG.lapseMs} ms）</td></tr>
      <tr><td>3</td><td>1/RT variability</td><td class="num">${fmt(M.speedRange, 2)} /s</td><td class="def">1/RT 第 10–90 百分位距：P90 ${fmt(M.speedP90, 2)} − P10 ${fmt(M.speedP10, 2)}，越小越穩定</td></tr>
      <tr><td>4</td><td>False RT</td><td class="num">${fmt(M.falseRate, 1)} %</td><td class="def">搶按 ${M.counts.falseStarts} 次 ÷ 刺激 ${M.counts.stimuli} 次</td></tr>
      <tr><td>5</td><td>Lapses</td><td class="num">${M.lapses}（${fmt(M.lapsePct, 1)}%）</td><td class="def">RT ≥ ${CFG.lapseMs} ms 或 ${CFG.timeoutMs / 1000} 秒內無反應</td></tr>
      <tr><td>6</td><td>Fastest 10%</td><td class="num">${fmt(M.fastest10Speed, 2)} /s</td><td class="def">最快 ${M.k10} 次反應的 1/RT 平均（最佳狀態）</td></tr>
      <tr><td>7</td><td>Slowest 10%</td><td class="num">${fmt(M.slowest10Speed, 2)} /s</td><td class="def">最慢 ${M.k10} 次反應的 1/RT 平均（越低越疲勞）</td></tr>
      <tr><td></td><td class="def">參考：平均 / 中位數 RT</td><td class="num">${fmt(M.meanRT)} / ${fmt(M.medianRT)} ms</td><td class="def">非 7 項指標，僅供參考</td></tr>`;

    const C = M.counts;
    $('countTable').innerHTML = `
      <tr><th>項目</th><th style="text-align:right">次數</th><th>說明</th></tr>
      <tr><td>總試次（事件數）</td><td class="num">${C.total}</td><td class="def">刺激試次 ${C.stimuli} + 刺激前搶按 ${C.premature}</td></tr>
      <tr><td>有效試次</td><td class="num">${C.valid}</td><td class="def">100 ms ≤ RT &lt; ${CFG.lapseMs} ms</td></tr>
      <tr><td>錯誤試次</td><td class="num">${C.errors}</td><td class="def">搶按 ${C.falseStarts}（刺激前 ${C.premature}、RT&lt;100 ms ${C.fastFS}）＋ lapse ${C.lapses}（慢反應 ${C.lapseRt}、無反應 ${C.timeouts}）</td></tr>
      <tr><td>休息提醒</td><td class="num">${S.alerts.length}</td><td class="def">${S.alerts.map((a) => `${a.t}s：${a.reason}`).join('；') || '未觸發'}</td></tr>`;

    // 建議：比較前後半段
    const rtTrials = S.trials.filter((t) => t.type === 'valid' || t.type === 'lapse');
    const half = Math.floor(rtTrials.length / 2);
    const m1 = median(rtTrials.slice(0, half).map((t) => t.rt));
    const m2 = median(rtTrials.slice(half).map((t) => t.rt));
    const rec = $('recommend');
    let msg, warn = false;
    if (M.nRT < 4) {
      msg = '資料太少，無法判斷。建議至少專注 3 分鐘以上。';
    } else {
      const change = ((m2 - m1) / m1) * 100;
      const trend = `後半段中位數 RT 為 ${fmt(m2)} ms，相較前半段 ${fmt(m1)} ms ${change >= 0 ? '慢了' : '快了'} ${fmt(Math.abs(change))}%。`;
      const reasons = [];
      if (change > 15) reasons.push('反應時間隨時間明顯變慢');
      if (M.lapses >= 3) reasons.push(`出現 ${M.lapses} 次恍神`);
      if (reasons.length) {
        warn = true;
        msg = `🌙 你的警覺度有下降的跡象（${reasons.join('、')}）。${trend} 建議現在休息 5–10 分鐘，起身走動或喝水後再繼續。`;
      } else {
        msg = `🌿 狀態不錯！${trend} 恍神 ${M.lapses} 次。可以繼續下一段專注。`;
      }
    }
    rec.textContent = msg;
    rec.classList.toggle('warn', warn);

    drawChart();
  }

  function drawChart() {
    const cv = $('rtChart');
    const dpr = window.devicePixelRatio || 1;
    const W = 880, H = 280;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);

    const pad = { l: 56, r: 20, t: 18, b: 36 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
    const T = Math.max(CFG.durationSec, ...S.trials.map((t) => t.time_s), 1);
    const rtVals = S.trials.filter((t) => t.rt !== null && t.rt > 0).map((t) => t.rt);
    // Y 軸上限固定在 700 或 1000 ms，超出的極端值畫在頂端並標示實際數值
    const yMax = Math.max(0, ...rtVals) > 700 ? 1000 : 700;
    const x = (s) => pad.l + (s / T) * pw;
    const y = (ms) => pad.t + ph - (Math.max(0, Math.min(ms, yMax)) / yMax) * ph;

    g.font = '12px system-ui, sans-serif';
    g.fillStyle = '#7b847d';
    g.strokeStyle = '#eee7d8';
    g.lineWidth = 1;
    for (let v = 0; v <= yMax; v += 100) {
      g.beginPath(); g.moveTo(pad.l, y(v)); g.lineTo(W - pad.r, y(v)); g.stroke();
      if (v % 200 === 0) g.fillText(v + ' ms', 6, y(v) + 4);
    }
    const step = T > 600 ? 120 : T > 240 ? 60 : 30;
    for (let s = 0; s <= T; s += step) {
      g.fillText(s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`, x(s) - 10, H - 12);
    }

    // lapse 門檻線
    g.strokeStyle = '#d9902f'; g.setLineDash([6, 5]);
    g.beginPath(); g.moveTo(pad.l, y(CFG.lapseMs)); g.lineTo(W - pad.r, y(CFG.lapseMs)); g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#d9902f'; g.fillText(`lapse ${CFG.lapseMs} ms`, W - pad.r - 92, y(CFG.lapseMs) - 6);

    // 休息提醒
    g.fillStyle = 'rgba(74,163,223,.7)';
    S.alerts.forEach((a) => g.fillRect(x(a.t) - 1.5, pad.t, 3, ph));

    // RT 折線（有效 + lapse）
    const pts = S.trials.filter((t) => t.type === 'valid' || t.type === 'lapse');
    g.strokeStyle = 'rgba(63,125,78,.45)'; g.lineWidth = 1.5;
    g.beginPath();
    pts.forEach((t, i) => (i ? g.lineTo(x(t.time_s), y(t.rt)) : g.moveTo(x(t.time_s), y(t.rt))));
    g.stroke();

    S.trials.forEach((t) => {
      let col, yy;
      if (t.type === 'valid') { col = '#3f7d4e'; yy = y(t.rt); }
      else if (t.type === 'lapse') { col = '#d9902f'; yy = y(t.rt); }
      else if (t.type === 'timeout') { col = '#d9902f'; yy = y(yMax); }
      else { col = '#c8553d'; yy = y(0) - 4; }  // 搶按畫在底部
      g.fillStyle = col;
      g.beginPath(); g.arc(x(t.time_s), yy, 4.5, 0, Math.PI * 2); g.fill();
      if (t.type === 'timeout') g.fillText('無反應', x(t.time_s) + 7, yy + 10);
      else if (t.rt !== null && t.rt > yMax) g.fillText(`↑${t.rt} ms`, x(t.time_s) + 7, yy + 10);
    });
  }

  // ---------------- 匯出 ----------------
  function download(name, text, mime) {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  const stamp = () => {
    const d = S.startedWall;
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  };

  function exportCsv() {
    const head = 'participant,trial,time_s,isi_ms,rt_ms,type,input_method';
    const rows = S.trials.map((t) =>
      [S.pid, t.trial, t.time_s, t.isi, t.rt ?? '', t.type, t.method].join(','));
    download(`focus-sprout_${S.pid}_${stamp()}.csv`, '﻿' + [head, ...rows].join('\n'), 'text/csv');
  }
  function exportJson() {
    const out = {
      participant: S.pid,
      started: S.startedWall.toISOString(),
      config: { ...CFG },
      metrics: S.metrics,
      alerts: S.alerts,
      trials: S.trials,
    };
    download(`focus-sprout_${S.pid}_${stamp()}.json`, JSON.stringify(out, null, 2), 'application/json');
  }

  // ---------------- 事件 ----------------
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space') return;
    if (!screens.session.classList.contains('active')) return;
    e.preventDefault();               // 避免空白鍵捲動頁面或觸發按鈕
    if (e.repeat) return;             // 長按的自動重複不計
    respond(e.timeStamp, 'key');
  });
  el.plantBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    respond(e.timeStamp, 'pointer');
  });
  document.addEventListener('visibilitychange', onVisibility);

  $('isiPreset').addEventListener('change', (e) => {
    document.querySelector('.custom-isi').classList.toggle('hidden', e.target.value !== 'custom');
  });
  $('startBtn').addEventListener('click', (e) => { e.currentTarget.blur(); startSession(); });
  $('endBtn').addEventListener('click', (e) => { e.currentTarget.blur(); endSession(); });
  $('againBtn').addEventListener('click', () => show('setup'));
  $('csvBtn').addEventListener('click', exportCsv);
  $('jsonBtn').addEventListener('click', exportJson);

  // 提供給測試用
  window.__focusSprout = { computeMetrics, CFG, get state() { return S; } };
})();
