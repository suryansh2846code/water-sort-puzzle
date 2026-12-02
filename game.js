(() => {
  'use strict';

  const LEVELS = window.WATER_LEVELS || [];
  const PROGRESS_KEY = 'aqua-sort-progress-v1';
  const SETTINGS_KEY = 'aqua-sort-settings-v1';

  const COLORS = [
    { base: '#ff5d8f', light: '#ffa8c6', dark: '#b32a58', name: 'pink' },
    { base: '#4cc9ff', light: '#a3e5ff', dark: '#1a7fb0', name: 'blue' },
    { base: '#ffd166', light: '#ffe6a8', dark: '#b8860b', name: 'yellow' },
    { base: '#a855f7', light: '#d6a6ff', dark: '#6d28d9', name: 'purple' },
    { base: '#4ade80', light: '#a7f3c4', dark: '#15803d', name: 'green' },
    { base: '#ff8c42', light: '#ffc095', dark: '#b45309', name: 'orange' },
    { base: '#38bdf8', light: '#a5e4ff', dark: '#0369a1', name: 'sky' },
    { base: '#f472b6', light: '#fbcfe8', dark: '#be185d', name: 'rose' },
    { base: '#22d3ee', light: '#a5f3fc', dark: '#0e7490', name: 'cyan' },
    { base: '#facc15', light: '#fde68a', dark: '#a16207', name: 'gold' },
    { base: '#818cf8', light: '#c7d2fe', dark: '#4338ca', name: 'indigo' },
    { base: '#fb7185', light: '#fecdd3', dark: '#be123c', name: 'coral' },
    { base: '#34d399', light: '#a7f3d0', dark: '#047857', name: 'mint' },
    { base: '#c084fc', light: '#e9d5ff', dark: '#7e22ce', name: 'orchid' }
  ];

  const $ = id => document.getElementById(id);
  function load(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }
  function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* unavailable */ } }
  function cloneBoard(b) { return b.map(t => t.slice()); }

  let progress = Object.assign({ unlocked: 1, current: 1, stars: {}, hints: 5 }, load(PROGRESS_KEY, {}));
  let settings = Object.assign({ sound: true, music: false, vibration: true, theme: 'dark' }, load(SETTINGS_KEY, {}));
  progress.unlocked = Math.max(1, Math.min(LEVELS.length, Number(progress.unlocked) || 1));
  progress.current = Math.max(1, Math.min(progress.unlocked, Number(progress.current) || 1));
  progress.hints = Math.max(0, Math.min(9, Number(progress.hints) || 0));
  progress.stars = progress.stars && typeof progress.stars === 'object' ? progress.stars : {};
  settings.sound = settings.sound !== false;
  settings.vibration = settings.vibration !== false;
  settings.music = !!settings.music;
  settings.theme = settings.theme === 'light' ? 'light' : 'dark';

  const POUR_MS = 640;
  const state = {
    screen: 'menu', level: 1, board: [], initial: [], solution: [],
    moves: 0, elapsed: 0, history: [], selected: -1,
    animating: false, paused: false, timer: null,
    hintTimeout: null, confirmAction: null,
    animationToken: 0, animationTimer: null, animationFrame: null,
    pourSound: null, unlockTimer: null, introTimer: null, winPlayed: false,
    // Small bounded log used by automated verification.
    telemetry: { audio: [], haptics: [] }
  };

  function logTelemetry(kind, value) {
    const list = state.telemetry[kind];
    list.push(value);
    if (list.length > 80) list.shift();
  }

  const screens = { menu: $('menu-screen'), levels: $('levels-screen'), game: $('game-screen') };
  const boardEl = $('board');

  /* ---------------- Audio ---------------- */
  let audioCtx = null;
  let musicNodes = null;

  function ensureAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return audioCtx;
    } catch (e) { return null; }
  }

  function tone(ctx, freq, offset, duration, type, volume) {
    const start = ctx.currentTime + offset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.03);
  }

  /* Running-water sound: filtered noise with a rising/falling filter sweep
   * plus a few randomised bubble tones. Generated on demand so there are no
   * audio files to load and no autoplay delay after a user gesture. */
  function startPourSound(duration) {
    if (!settings.sound) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    stopPourSound();
    try {
      const dur = Math.max(0.2, duration || POUR_MS / 1000);
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let brown = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        brown = (brown + 0.02 * white) / 1.02;
        const t = i / len;
        data[i] = (brown * 3.2 + white * 0.35) * Math.sin(Math.PI * Math.min(1, t));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      const base = 620 + Math.round(Math.random() * 380);
      filter.frequency.setValueAtTime(base * 0.7, ctx.currentTime);
      filter.frequency.linearRampToValueAtTime(base * 1.35, ctx.currentTime + dur * 0.45);
      filter.frequency.linearRampToValueAtTime(base * 0.85, ctx.currentTime + dur);
      filter.Q.value = 0.9;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.075, ctx.currentTime + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      src.connect(filter).connect(gain).connect(ctx.destination);
      src.start();

      // A few soft "glugs" make each pour slightly different.
      const bubbles = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < bubbles; i++) {
        const offset = 0.08 + Math.random() * (dur - 0.28);
        tone(ctx, 180 + Math.random() * 260, offset, 0.08 + Math.random() * 0.06, 'sine', 0.022);
      }
      state.pourSound = { src, gain };
      src.onended = () => { if (state.pourSound && state.pourSound.src === src) state.pourSound = null; };
    } catch (e) { state.pourSound = null; }
  }

  function stopPourSound() {
    if (!state.pourSound) return;
    try { state.pourSound.gain.gain.cancelScheduledValues(audioCtx.currentTime); state.pourSound.gain.gain.setValueAtTime(0.0001, audioCtx.currentTime); state.pourSound.src.stop(); } catch (e) { /* already stopped */ }
    state.pourSound = null;
  }

  function sfx(kind, duration) {
    if (!settings.sound) return;
    logTelemetry('audio', kind);
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      if (kind === 'select') tone(ctx, 680, 0, 0.08, 'triangle', 0.05);
      else if (kind === 'pour') startPourSound((duration || POUR_MS) / 1000);
      else if (kind === 'undo') { tone(ctx, 520, 0, 0.09, 'triangle', 0.05); tone(ctx, 340, 0.07, 0.12, 'triangle', 0.045); }
      else if (kind === 'click') tone(ctx, 620, 0, 0.055, 'square', 0.032);
      else if (kind === 'error') tone(ctx, 180, 0, 0.12, 'sawtooth', 0.035);
      else if (kind === 'hint') { tone(ctx, 880, 0, 0.09, 'sine', 0.05); tone(ctx, 1180, 0.08, 0.12, 'sine', 0.045); }
      else if (kind === 'win') [523, 659, 784, 1047, 1319].forEach((f, i) => tone(ctx, f, i * 0.085, 0.34, 'triangle', 0.06));
      else if (kind === 'unlock') { tone(ctx, 784, 0, 0.18, 'sine', 0.05); tone(ctx, 1047, 0.14, 0.26, 'sine', 0.05); }
    } catch (e) { /* audio unavailable */ }
  }

  function startMusic() {
    if (!settings.music || musicNodes || !ensureAudio()) return;
    const ctx = audioCtx;
    try {
      const master = ctx.createGain();
      master.gain.value = 0.012;
      master.connect(ctx.destination);
      const oscs = [220, 277.18, 329.63].map((f, i) => {
        const o = ctx.createOscillator();
        o.type = 'sine'; o.frequency.value = f;
        const g = ctx.createGain(); g.gain.value = i === 0 ? 0.55 : 0.25;
        o.connect(g).connect(master); o.start();
        return o;
      });
      const lfo = ctx.createOscillator();
      lfo.type = 'sine'; lfo.frequency.value = 0.07;
      const lg = ctx.createGain(); lg.gain.value = 0.006;
      lfo.connect(lg).connect(master.gain); lfo.start();
      musicNodes = { master, oscs, lfo };
    } catch (e) { musicNodes = null; }
  }

  function stopMusic() {
    if (!musicNodes) return;
    try {
      musicNodes.oscs.forEach(o => o.stop());
      musicNodes.lfo.stop();
      musicNodes.master.disconnect();
    } catch (e) { /* already stopped */ }
    musicNodes = null;
  }

  const HAPTICS = {
    select: 15,
    pour: 30,
    invalid: [20, 30, 20],
    complete: [50, 40, 100]
  };

  function vibrate(pattern) {
    // Log the requested pattern even on devices without vibration so the
    // behaviour is verifiable and the fallback remains graceful.
    logTelemetry('haptics', Array.isArray(pattern) ? pattern.slice() : pattern);
    if (!settings.vibration || !navigator.vibrate) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try { navigator.vibrate(pattern); } catch (e) { /* unsupported */ }
  }

  /* ---------------- Confetti ---------------- */
  const confettiCanvas = $('confetti');
  const cctx = confettiCanvas.getContext('2d');
  let particles = [];
  let confettiFrame = null;

  function launchConfetti() {
    confettiCanvas.width = window.innerWidth;
    confettiCanvas.height = window.innerHeight;
    confettiCanvas.hidden = false;
    const palette = COLORS.map(c => c.base).concat(['#ffffff', '#ffd166']);
    particles = Array.from({ length: 140 }, () => ({
      x: Math.random() * confettiCanvas.width,
      y: -Math.random() * confettiCanvas.height * 0.6 - 20,
      w: 5 + Math.random() * 7, h: 8 + Math.random() * 11,
      vx: (Math.random() - 0.5) * 2.4, vy: 2 + Math.random() * 3.6,
      rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.22,
      color: palette[Math.floor(Math.random() * palette.length)], life: 0
    }));
    if (confettiFrame === null) confettiFrame = requestAnimationFrame(animateConfetti);
  }

  function animateConfetti() {
    cctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
    particles.forEach(p => {
      p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life++;
      cctx.save();
      cctx.translate(p.x, p.y); cctx.rotate(p.rot);
      cctx.globalAlpha = Math.max(0, 1 - p.life / 280);
      cctx.fillStyle = p.color;
      cctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      cctx.restore();
    });
    particles = particles.filter(p => p.y < confettiCanvas.height + 40 && p.life < 280);
    if (particles.length) confettiFrame = requestAnimationFrame(animateConfetti);
    else { confettiFrame = null; cctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height); confettiCanvas.hidden = true; }
  }

  window.addEventListener('resize', () => {
    if (!confettiCanvas.hidden) { confettiCanvas.width = window.innerWidth; confettiCanvas.height = window.innerHeight; }
    if (state.screen === 'game') sizeTubes();
  });

  /* ---------------- Screen / UI helpers ---------------- */
  function showScreen(name) {
    state.screen = name;
    Object.keys(screens).forEach(k => { screens[k].hidden = k !== name; });
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return m + ':' + s;
  }

  function totalStars() { return Object.values(progress.stars).reduce((a, b) => a + (Number(b) || 0), 0); }
  function starText(n) { return '★'.repeat(n) + '☆'.repeat(3 - n); }

  function updateMenuStats() {
    $('menu-level').textContent = progress.current;
    $('menu-stars').textContent = totalStars();
    $('levels-stars').textContent = totalStars();
  }

  function updateHUD() {
    $('game-level').textContent = state.level;
    $('game-moves').textContent = state.moves;
    $('game-time').textContent = formatTime(state.elapsed);
    $('hint-count').textContent = progress.hints;
  }

  function updateSoundButtons() {
    $('btn-sound-menu').textContent = settings.sound ? '🔊  SOUND ON' : '🔇  SOUND OFF';
  }

  function updateSettingsUI() {
    const labels = {
      sound: settings.sound ? 'ON' : 'OFF',
      music: settings.music ? 'ON' : 'OFF',
      vibration: settings.vibration ? 'ON' : 'OFF',
      theme: settings.theme.toUpperCase()
    };
    Object.keys(labels).forEach(k => {
      const btn = $('set-' + k);
      btn.textContent = labels[k];
      btn.setAttribute('aria-pressed', String(k === 'theme' ? settings.theme === 'light' : settings[k]));
    });
    updateSoundButtons();
  }

  function applyTheme() { document.body.classList.toggle('light', settings.theme === 'light'); }

  function buildLevelGrid() {
    const grid = $('levels-grid');
    grid.innerHTML = '';
    for (let id = 1; id <= LEVELS.length; id++) {
      const locked = id > progress.unlocked;
      const stars = Number(progress.stars[id]) || 0;
      const btn = document.createElement('button');
      btn.className = 'level-tile' + (locked ? ' locked' : '') + (stars ? ' completed' : '') + (id === progress.current ? ' current' : '');
      btn.dataset.level = id;
      btn.setAttribute('aria-label', 'Level ' + id + (locked ? ', locked' : ''));
      btn.innerHTML = '<span class="lvl-num">' + (locked ? '🔒 ' + id : id) + '</span><span class="lvl-stars">' + (locked ? '' : starText(stars)) + '</span>';
      btn.addEventListener('click', () => {
        if (locked) { sfx('error'); vibrate(HAPTICS.invalid); return; }
        sfx('click'); startLevel(id);
      });
      grid.appendChild(btn);
    }
    updateMenuStats();
  }

  function openLevels() {
    buildLevelGrid();
    showScreen('levels');
    requestAnimationFrame(() => {
      const current = $('levels-grid').querySelector('.level-tile.current');
      if (current) current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  /* ---------------- Board rendering ---------------- */
  function makeLayer(colorIndex, position, extraClass) {
    const c = COLORS[colorIndex] || COLORS[0];
    const layer = document.createElement('i');
    layer.className = 'layer' + (extraClass ? ' ' + extraClass : '');
    layer.style.bottom = (position * 25) + '%';
    layer.style.setProperty('--grad', 'linear-gradient(180deg,' + c.light + ',' + c.base + ' 45%,' + c.dark + ')');
    return layer;
  }

  function renderBoardFrom(boardArr, interactive, selected) {
    boardEl.innerHTML = '';
    boardArr.forEach((tube, i) => {
      const btn = document.createElement('button');
      btn.className = 'tube';
      btn.dataset.index = i;
      btn.setAttribute('aria-label', 'Tube ' + (i + 1) + ', ' + (tube.length ? tube.length + ' units' : 'empty'));
      btn.innerHTML = '<div class="glass"><div class="rim"></div><div class="water"></div></div>';
      const water = btn.querySelector('.water');
      tube.forEach((c, idx) => water.appendChild(makeLayer(c, idx)));
      if (interactive) btn.addEventListener('click', () => onTubeClick(i));
      boardEl.appendChild(btn);
    });
    if (selected >= 0 && boardEl.children[selected]) boardEl.children[selected].classList.add('selected');
  }

  function renderBoard() { renderBoardFrom(state.board, true, state.selected); }

  function sizeTubes() {
    if (state.screen !== 'game') return;
    const n = state.board.length || 9;
    const width = boardEl.clientWidth || window.innerWidth - 40;
    const gap = width < 520 ? 8 : 14;
    const perRow = n <= 8 ? n : Math.ceil(n / 2);
    let tw = Math.floor((width - (perRow - 1) * gap - 16) / perRow);
    tw = Math.max(34, Math.min(66, tw));
    boardEl.style.setProperty('--tw', tw + 'px');
  }

  /* ---------------- Game rules ---------------- */
  function canPour(from, to) {
    const src = state.board[from], dst = state.board[to];
    if (!src || !dst) return { ok: false, reason: 'invalid' };
    if (!src.length) return { ok: false, reason: 'empty' };
    if (dst.length >= 4) return { ok: false, reason: 'full' };
    const c = src[src.length - 1];
    if (dst.length && dst[dst.length - 1] !== c) return { ok: false, reason: 'color' };
    let run = 1;
    for (let k = src.length - 2; k >= 0 && src[k] === c; k--) run++;
    const amount = Math.min(run, 4 - dst.length);
    return { ok: true, amount, color: c, colorName: COLORS[c].name };
  }

  function checkWin(board) {
    const b = board || state.board;
    const colors = LEVELS[state.level - 1].colors;
    const filled = b.filter(t => t.length);
    return filled.length === colors && b.every(t => t.length === 0 || (t.length === 4 && t.every(v => v === t[0])));
  }

  function onTubeClick(i) {
    if (state.animating || state.paused || state.screen !== 'game') return;
    ensureAudio();
    if (state.selected === -1) {
      if (!state.board[i].length) { sfx('error'); vibrate(HAPTICS.invalid); return; }
      state.selected = i;
      sfx('select');
      vibrate(HAPTICS.select);
      renderBoard();
      return;
    }
    if (state.selected === i) {
      state.selected = -1;
      sfx('select');
      vibrate(HAPTICS.select);
      renderBoard();
      return;
    }
    const from = state.selected;
    const info = canPour(from, i);
    if (!info.ok) {
      sfx('error'); vibrate(HAPTICS.invalid);
      const tube = boardEl.children[i];
      if (tube) { tube.classList.add('invalid'); setTimeout(() => tube.classList.remove('invalid'), 320); }
      return;
    }
    state.selected = -1;
    performPour(from, i, info);
  }

  function pourDuration(amount) { return POUR_MS + Math.max(0, amount - 1) * 70; }

  /* Stop any in-flight pour immediately. Every async step checks its token,
   * so a stale completion can never mutate the board after a restart/home. */
  function cancelAnimation() {
    state.animationToken++;
    if (state.animationTimer) { clearTimeout(state.animationTimer); state.animationTimer = null; }
    if (state.animationFrame) { cancelAnimationFrame(state.animationFrame); state.animationFrame = null; }
    stopPourSound();
    if (boardEl) {
      boardEl.querySelectorAll('.pour-stream,.pour-fill,.pour-surface,.pour-wave,.pour-splash').forEach(el => el.remove());
      boardEl.querySelectorAll('.pouring-source,.pouring-dest,.pour-out').forEach(el => {
        el.classList.remove('pouring-source', 'pouring-dest', 'pour-out');
        el.style.removeProperty('--tilt');
        el.style.removeProperty('--shift-x');
        el.style.removeProperty('--shift-y');
      });
    }
    state.animating = false;
  }

  /* Offline-generated data is trusted only after this cheap structural check
   * and replay of the stored solution. It is O(moves), so it never blocks. */
  function validateLevel(level) {
    if (!level || !Array.isArray(level.tubes) || !Number.isInteger(level.colors)) return false;
    const colors = level.colors;
    const tubes = level.tubes;
    if (colors < 1 || colors > COLORS.length || tubes.length !== colors + 2) return false;
    let empties = 0;
    const counts = new Array(colors).fill(0);
    for (const tube of tubes) {
      if (!Array.isArray(tube) || tube.length > 4) return false;
      if (!tube.length) empties++;
      for (const v of tube) {
        if (!Number.isInteger(v) || v < 0 || v >= colors) return false;
        counts[v]++;
      }
    }
    if (empties !== 2 || counts.some(n => n !== 4)) return false;
    const solved = b => b.filter(t => t.length).length === colors &&
      b.every(t => !t.length || (t.length === 4 && t.every(v => v === t[0])));
    if (solved(tubes)) return false;
    if (!Array.isArray(level.solution) || !level.solution.length) return false;
    const b = cloneBoard(tubes);
    for (const m of level.solution) {
      if (!m || !Number.isInteger(m.from) || !Number.isInteger(m.to) || !Number.isInteger(m.amount)) return false;
      const src = b[m.from], dst = b[m.to];
      if (!src || !dst || !src.length || dst.length >= 4) return false;
      const c = src[src.length - 1];
      if (dst.length && dst[dst.length - 1] !== c) return false;
      let run = 1;
      for (let k = src.length - 2; k >= 0 && src[k] === c; k--) run++;
      if (m.amount !== Math.min(run, 4 - dst.length)) return false;
      for (let k = 0; k < m.amount; k++) dst.push(src.pop());
    }
    return solved(b);
  }

  const validityCache = new Map();
  function levelIsValid(id) {
    if (!validityCache.has(id)) validityCache.set(id, validateLevel(LEVELS[id - 1]));
    return validityCache.get(id);
  }

  function performPour(from, to, info) {
    const token = ++state.animationToken;
    state.animating = true;
    const prev = cloneBoard(state.board);
    for (let k = 0; k < info.amount; k++) state.board[to].push(state.board[from].pop());
    state.moves++;
    state.history.push({ board: prev, from, to, amount: info.amount });
    updateHUD();
    const duration = pourDuration(info.amount);
    sfx('pour', duration);
    vibrate(HAPTICS.pour);
    renderPourAnimation(from, to, info, prev, duration, token, () => {
      state.animating = false;
      renderBoard();
      if (checkWin()) onWin();
    });
  }

  function renderPourAnimation(from, to, info, prev, duration, token, done) {
    renderBoardFrom(prev, false, -1);
    const tubes = boardEl.querySelectorAll('.tube');
    const srcTube = tubes[from], dstTube = tubes[to];
    if (!srcTube || !dstTube || token !== state.animationToken) { done(); return; }

    const srcWater = srcTube.querySelector('.water');
    const dstWater = dstTube.querySelector('.water');
    const allLayers = Array.from(srcWater.querySelectorAll('.layer'));
    const outLayers = allLayers.slice(-info.amount);
    const remainLayers = allLayers.slice(0, -info.amount);

    // The CSS animations and the numeric timer share this timeline, so the
    // liquid lands, the stream stops, and the bottle returns without overlap.
    const returnMs = 220;
    // Wait for the bottle to finish tilting before the stream starts, so the
    // liquid appears to leave the raised lip rather than the bottle's old spot.
    const delayMs = Math.max(180, Math.round(duration * 0.16));
    const pourMs = Math.max(200, duration - returnMs - delayMs - 20);
    const outMs = Math.max(150, Math.round(pourMs * 0.38));
    const stepMs = Math.round((pourMs * 0.45) / info.amount);
    srcTube.style.setProperty('--pour-delay', delayMs + 'ms');
    srcWater.style.setProperty('--out-dur', outMs + 'ms');
    dstWater.style.setProperty('--pour-dur', pourMs + 'ms');
    dstWater.style.setProperty('--pour-delay', delayMs + 'ms');

    outLayers.forEach((layer, idx) => {
      layer.style.setProperty('--out-delay', (delayMs + (info.amount - 1 - idx) * stepMs) + 'ms');
      layer.classList.add('pour-out');
    });
    if (remainLayers.length) {
      const wave = document.createElement('i');
      wave.className = 'pour-wave';
      remainLayers[remainLayers.length - 1].appendChild(wave);
    }

    const fill = document.createElement('div');
    fill.className = 'pour-fill';
    fill.style.bottom = (prev[to].length * 25) + '%';
    fill.style.height = (info.amount * 25) + '%';
    const c = COLORS[info.color];
    fill.style.setProperty('--grad', 'linear-gradient(180deg,' + c.light + ',' + c.base + ' 45%,' + c.dark + ')');
    const surface = document.createElement('i');
    surface.className = 'pour-surface';
    surface.style.bottom = ((prev[to].length + info.amount) * 25) + '%';
    dstWater.appendChild(fill);
    dstWater.appendChild(surface);
    dstTube.classList.add('pouring-dest');

    const splash = document.createElement('i');
    splash.className = 'pour-splash';
    splash.style.animationDelay = (delayMs + 60) + 'ms';
    dstTube.appendChild(splash);

    state.animationFrame = requestAnimationFrame(() => {
      state.animationFrame = null;
      if (token !== state.animationToken) return;
      const boardRect = boardEl.getBoundingClientRect();
      const sr = srcTube.querySelector('.glass').getBoundingClientRect();
      const dr = dstTube.querySelector('.glass').getBoundingClientRect();
      const targetDx = (dr.left + dr.width / 2) - (sr.left + sr.width / 2);

      // Slide the source bottle toward the destination and tilt it from near
      // its base, so the pour looks like a real bottle leaving its slot.
      const shiftX = Math.max(-36, Math.min(36, targetDx * 0.18));
      const shiftY = -18 - Math.min(12, Math.abs(targetDx) * 0.04);
      const tilt = targetDx >= 0 ? 24 : -24;
      srcTube.style.setProperty('--shift-x', shiftX.toFixed(1) + 'px');
      srcTube.style.setProperty('--shift-y', shiftY.toFixed(1) + 'px');
      srcTube.style.setProperty('--tilt', tilt + 'deg');
      srcTube.classList.add('pouring-source');

      // Work out where the tilted lip actually ends up so the stream stays
      // attached to the glass instead of floating beside it.
      const angle = tilt * Math.PI / 180;
      const originX = sr.left + sr.width / 2 + shiftX;
      const originY = sr.top + sr.height * 0.92 + shiftY;
      const x1 = originX - boardRect.left + Math.sin(angle) * sr.height * 0.92;
      const y1 = originY - boardRect.top - Math.cos(angle) * sr.height * 0.92 + 7;
      const x2 = dr.left + dr.width / 2 - boardRect.left;
      const y2 = dr.top - boardRect.top + 10;
      const dx = x2 - x1, dy = y2 - y1;
      const dist = Math.max(1, Math.hypot(dx, dy));

      surface.style.setProperty('--rise', Math.max(0, dstWater.clientHeight * info.amount / 4) + 'px');

      // A curved SVG stream stays connected when tubes wrap onto a new row.
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('class', 'pour-stream');
      svg.style.color = c.base;
      svg.setAttribute('viewBox', '0 0 ' + Math.max(1, boardRect.width) + ' ' + Math.max(1, boardRect.height));
      svg.setAttribute('preserveAspectRatio', 'none');
      const defs = document.createElementNS(ns, 'defs');
      const grad = document.createElementNS(ns, 'linearGradient');
      const gid = 'pour-grad-' + token;
      grad.setAttribute('id', gid);
      grad.setAttribute('x1', '0'); grad.setAttribute('y1', '0');
      grad.setAttribute('x2', '1'); grad.setAttribute('y2', '0');
      [['0%', c.light], ['55%', c.base], ['100%', c.dark]].forEach(stopSpec => {
        const stop = document.createElementNS(ns, 'stop');
        stop.setAttribute('offset', stopSpec[0]);
        stop.setAttribute('stop-color', stopSpec[1]);
        grad.appendChild(stop);
      });
      defs.appendChild(grad);
      svg.appendChild(defs);

      const cx = (x1 + x2) / 2;
      const cy = Math.max(y1, y2) + Math.min(52, dist * 0.14);
      const d = 'M ' + x1 + ' ' + y1 + ' Q ' + cx + ' ' + cy + ' ' + x2 + ' ' + y2;
      [['pour-stream-path', 'url(#' + gid + ')', 8], ['pour-stream-shine', 'rgba(255,255,255,.6)', 2]].forEach(spec => {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('class', spec[0]);
        path.setAttribute('d', d);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', spec[1]);
        path.setAttribute('stroke-width', spec[2]);
        path.setAttribute('stroke-linecap', 'round');
        svg.appendChild(path);
      });
      boardEl.appendChild(svg);
      svg.style.setProperty('--stream-dur', pourMs + 'ms');
      svg.style.setProperty('--stream-delay', delayMs + 'ms');

      // Return the tilted tube smoothly before committing the final board.
      state.animationTimer = setTimeout(() => {
        if (token !== state.animationToken) return;
        srcTube.classList.remove('pouring-source');
        dstTube.classList.remove('pouring-dest');
        state.animationTimer = setTimeout(() => {
          if (token !== state.animationToken) return;
          state.animationTimer = null;
          done();
        }, returnMs);
      }, Math.max(0, duration - returnMs));
    });
  }

  function undo() {
    if (state.animating || state.paused || !state.history.length || state.screen !== 'game') { sfx('error'); return; }
    const last = state.history.pop();
    state.board = cloneBoard(last.board);
    state.moves = Math.max(0, state.moves - 1);
    state.selected = -1;
    clearHint();
    renderBoard();
    updateHUD();
    sfx('undo');
    vibrate(HAPTICS.select);
  }

  function startTimer() {
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      if (state.paused) return;
      state.elapsed++;
      $('game-time').textContent = formatTime(state.elapsed);
    }, 1000);
  }

  function clearTimer() { if (state.timer) { clearInterval(state.timer); state.timer = null; } }

  function clearUnlockTimer() { if (state.unlockTimer) { clearTimeout(state.unlockTimer); state.unlockTimer = null; } }

  function startLevel(id) {
    if (id < 1 || id > LEVELS.length || id > progress.unlocked) return false;
    if (!levelIsValid(id)) { console.warn('Skipping invalid level data for level', id); return false; }
    cancelAnimation();
    clearTimer(); clearHint(); clearUnlockTimer();
    const level = LEVELS[id - 1];
    state.level = id;
    state.winPlayed = false;
    state.initial = cloneBoard(level.tubes);
    state.board = cloneBoard(level.tubes);
    state.solution = level.solution.map(m => ({ from: m.from, to: m.to, amount: m.amount }));
    state.moves = 0; state.elapsed = 0; state.history = [];
    state.selected = -1; state.animating = false; state.paused = false;
    $('victory-modal').hidden = true;
    $('pause-modal').hidden = true;
    progress.current = id;
    save(PROGRESS_KEY, progress);
    updateHUD();
    clearTimeout(state.introTimer);
    boardEl.classList.add('intro');
    state.introTimer = setTimeout(() => boardEl.classList.remove('intro'), 520);
    renderBoard();
    showScreen('game');
    requestAnimationFrame(sizeTubes);
    startTimer();
    return true;
  }

  function showMenu() {
    cancelAnimation();
    clearTimer(); clearHint(); clearUnlockTimer();
    state.paused = false;
    $('pause-modal').hidden = true;
    $('victory-modal').hidden = true;
    showScreen('menu');
    updateMenuStats();
  }

  function pauseGame() {
    if (state.screen !== 'game' || state.animating) return;
    state.paused = true;
    $('pause-modal').hidden = false;
  }

  function resumeGame() {
    state.paused = false;
    $('pause-modal').hidden = true;
  }

  function askConfirm(title, message, action) {
    $('confirm-title').textContent = title;
    $('confirm-message').textContent = message;
    state.confirmAction = action;
    $('confirm-modal').hidden = false;
  }

  function onWin() {
    // Completion is evaluated only after the pour animation finishes, and
    // exactly once per level even if another move lands on a solved board.
    if (state.winPlayed) return;
    state.winPlayed = true;
    clearTimer();
    const level = LEVELS[state.level - 1];
    const stars = state.moves <= level.par3 ? 3 : state.moves <= level.par2 ? 2 : 1;
    const previous = Number(progress.stars[state.level]) || 0;
    progress.stars[state.level] = Math.max(previous, stars);
    if (stars === 3) progress.hints = Math.min(9, progress.hints + 1);
    let unlockedNew = false;
    if (state.level === progress.unlocked && state.level < LEVELS.length) {
      progress.unlocked++;
      unlockedNew = true;
    }
    progress.current = Math.min(LEVELS.length, Math.max(progress.current, state.level + 1));
    save(PROGRESS_KEY, progress);
    updateMenuStats();
    updateHUD();

    $('victory-sub').textContent = 'Level ' + state.level + ' completed';
    $('victory-stars').textContent = starText(stars);
    $('victory-moves').textContent = state.moves;
    $('victory-time').textContent = formatTime(state.elapsed);
    $('victory-next').textContent = state.level >= LEVELS.length ? 'ALL DONE' : 'NEXT LEVEL';
    $('victory-modal').hidden = false;
    sfx('win');
    vibrate(HAPTICS.complete);
    launchConfetti();
    if (unlockedNew) {
      clearUnlockTimer();
      state.unlockTimer = setTimeout(() => { state.unlockTimer = null; sfx('unlock'); }, 500);
    }
  }

  /* ---------------- Hint solver ---------------- */
  function boardKey(b) { return b.map(t => t.join(',')).sort().join('|'); }

  function solverMoves(b) {
    const out = [];
    for (let i = 0; i < b.length; i++) {
      const src = b[i];
      if (!src.length) continue;
      const c = src[src.length - 1];
      let run = 1;
      for (let k = src.length - 2; k >= 0 && src[k] === c; k--) run++;
      for (let j = 0; j < b.length; j++) {
        if (i === j) continue;
        const dst = b[j];
        const space = 4 - dst.length;
        if (!space || (dst.length && dst[dst.length - 1] !== c)) continue;
        const amount = Math.min(run, space);
        if (amount === src.length || dst.length + amount === 4 || amount === run || dst.length === 0) {
          const priority = (amount === src.length ? 4 : 0) + (dst.length + amount === 4 ? 3 : 0) + (dst.length === 0 ? 1 : 0);
          out.push({ from: i, to: j, amount, priority });
        }
      }
    }
    out.sort((a, b2) => b2.priority - a.priority);
    return out;
  }

  function isGoal(b, colors) {
    const filled = b.filter(t => t.length);
    return filled.length === colors && b.every(t => t.length === 0 || (t.length === 4 && t.every(v => v === t[0])));
  }

  function findSolutionMove(startBoard) {
    const colors = LEVELS[state.level - 1].colors;
    const seen = new Set();
    let nodes = 0;

    function dfs(b, depth, first) {
      if (isGoal(b, colors)) return first || null;
      if (depth <= 0 || nodes++ > 26000) return null;
      const k = boardKey(b);
      if (seen.has(k)) return null;
      seen.add(k);
      for (const m of solverMoves(b)) {
        const nb = b.map(t => t.slice());
        for (let q = 0; q < m.amount; q++) nb[m.to].push(nb[m.from].pop());
        const result = dfs(nb, depth - 1, first || { from: m.from, to: m.to, amount: m.amount, color: nb[m.to][nb[m.to].length - 1] });
        if (result) return result;
      }
      return null;
    }

    const answer = dfs(startBoard.map(t => t.slice()), 75, null);
    if (answer) return answer;

    // Fallback: any productive legal move.
    for (const i of startBoard.map((t, idx) => idx).filter(idx => startBoard[idx].length)) {
      for (let j = 0; j < startBoard.length; j++) {
        if (i === j) continue;
        const test = canPour(i, j);
        if (test.ok && (!startBoard[j].length || startBoard[j][startBoard[j].length - 1] === test.color)) {
          return { from: i, to: j, amount: test.amount, color: test.color };
        }
      }
    }
    return null;
  }

  function clearHint() {
    if (state.hintTimeout) { clearTimeout(state.hintTimeout); state.hintTimeout = null; }
    $('hint-banner').hidden = true;
    if (state.screen === 'game') boardEl.querySelectorAll('.hint-source,.hint-dest').forEach(el => el.classList.remove('hint-source', 'hint-dest'));
  }

  function useHint() {
    if (state.animating || state.paused || state.screen !== 'game') return;
    if (progress.hints <= 0) { sfx('error'); $('hint-banner').hidden = false; $('hint-banner').textContent = 'No hints left — earn one by earning 3 stars!'; setTimeout(() => { if (!state.hintTimeout) $('hint-banner').hidden = true; }, 2500); return; }
    const move = findSolutionMove(state.board);
    if (!move) { sfx('error'); return; }
    progress.hints--;
    save(PROGRESS_KEY, progress);
    updateHUD();
    clearHint();
    const tubes = boardEl.querySelectorAll('.tube');
    if (tubes[move.from]) tubes[move.from].classList.add('hint-source');
    if (tubes[move.to]) tubes[move.to].classList.add('hint-dest');
    $('hint-banner').textContent = 'Pour ' + move.amount + ' ' + COLORS[move.color].name + ' unit' + (move.amount > 1 ? 's' : '') + ' from tube ' + (move.from + 1) + ' → tube ' + (move.to + 1) + '.';
    $('hint-banner').hidden = false;
    state.hintTimeout = setTimeout(clearHint, 4500);
    sfx('hint');
  }

  /* ---------------- Events ---------------- */
  $('btn-play').addEventListener('click', () => { sfx('click'); startLevel(progress.current); });
  $('btn-levels').addEventListener('click', () => { sfx('click'); openLevels(); });
  $('levels-back').addEventListener('click', () => { sfx('click'); showMenu(); });
  $('btn-settings').addEventListener('click', () => { sfx('click'); $('settings-modal').hidden = false; });
  $('btn-game-settings').addEventListener('click', () => {
    if (state.animating) return;
    sfx('click');
    $('settings-modal').hidden = false;
  });
  $('settings-close').addEventListener('click', () => { sfx('click'); $('settings-modal').hidden = true; });
  $('btn-sound-menu').addEventListener('click', () => {
    settings.sound = !settings.sound;
    save(SETTINGS_KEY, settings);
    ensureAudio();
    updateSettingsUI();
    sfx('click');
  });

  $('btn-undo').addEventListener('click', undo);
  $('btn-restart').addEventListener('click', () => askConfirm('RESTART LEVEL?', 'The tubes and timer will go back to the start of this level.', () => { sfx('click'); startLevel(state.level); }));
  $('btn-hint').addEventListener('click', useHint);
  $('btn-pause').addEventListener('click', () => { sfx('click'); pauseGame(); });
  $('btn-home').addEventListener('click', () => { sfx('click'); showMenu(); });

  $('pause-resume').addEventListener('click', () => { sfx('click'); resumeGame(); });
  $('pause-restart').addEventListener('click', () => { $('pause-modal').hidden = true; sfx('click'); startLevel(state.level); });
  $('pause-home').addEventListener('click', () => { sfx('click'); showMenu(); });

  $('victory-next').addEventListener('click', () => {
    sfx('click');
    if (state.level >= LEVELS.length) showMenu();
    else startLevel(state.level + 1);
  });
  $('victory-replay').addEventListener('click', () => { sfx('click'); startLevel(state.level); });
  $('victory-home').addEventListener('click', () => { sfx('click'); showMenu(); });

  document.querySelectorAll('[data-setting]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.setting;
      ensureAudio();
      if (key === 'theme') settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
      else settings[key] = !settings[key];
      save(SETTINGS_KEY, settings);
      applyTheme();
      updateSettingsUI();
      if (key === 'music') { if (settings.music) startMusic(); else stopMusic(); }
      if (key === 'sound' && !settings.sound) stopPourSound();
      sfx('click');
    });
  });

  $('btn-reset-progress').addEventListener('click', () => {
    askConfirm('RESET ALL PROGRESS?', 'All unlocked levels, stars and hints will be cleared. This cannot be undone.', () => {
      progress = { unlocked: 1, current: 1, stars: {}, hints: 5 };
      save(PROGRESS_KEY, progress);
      buildLevelGrid();
      updateMenuStats();
      updateHUD();
      sfx('undo');
    });
  });

  $('confirm-no').addEventListener('click', () => { state.confirmAction = null; $('confirm-modal').hidden = true; sfx('click'); });
  $('confirm-yes').addEventListener('click', () => {
    const action = state.confirmAction;
    state.confirmAction = null;
    $('confirm-modal').hidden = true;
    if (action) action();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!$('confirm-modal').hidden) { $('confirm-modal').hidden = true; state.confirmAction = null; return; }
      if (!$('settings-modal').hidden) { $('settings-modal').hidden = true; return; }
      if (!$('pause-modal').hidden) { resumeGame(); return; }
      if (!$('victory-modal').hidden) { $('victory-modal').hidden = true; return; }
      if (state.screen === 'game') pauseGame();
    }
  });

  /* ---------------- Init ---------------- */
  applyTheme();
  updateSettingsUI();
  updateMenuStats();
  buildLevelGrid();
  showScreen('menu');
  if (settings.music) setTimeout(startMusic, 50);

  // Small test hook used by automated verification.
  window.__AQUA__ = {
    levels: LEVELS,
    get state() { return state; },
    get progress() { return progress; },
    get settings() { return settings; },
    canPour,
    checkWin,
    startLevel,
    stopTimer: clearTimer,
    validateLevel,
    validateAllLevels() { return LEVELS.map((level, i) => validateLevel(level)); },
    cancelAnimation,
    levelIsValid,
    HAPTICS,
    POUR_MS,
    pourDuration,
    pourAnimated(from, to) {
      if (state.animating || state.paused || state.screen !== 'game') return false;
      const info = canPour(from, to);
      if (!info.ok) return false;
      state.selected = -1;
      performPour(from, to, info);
      return true;
    },
    applyMoveInstant(from, to, silent, skipRender) {
      if (state.animating) return false;
      const info = canPour(from, to);
      if (!info.ok) return false;
      for (let k = 0; k < info.amount; k++) state.board[to].push(state.board[from].pop());
      state.moves++;
      state.selected = -1;
      if (!skipRender) renderBoard();
      updateHUD();
      if (checkWin() && !silent) onWin();
      return true;
    },
    solveLevel(id, silent) {
      const level = LEVELS[id - 1];
      if (!level || !validateLevel(level)) return false;
      cancelAnimation();
      clearTimer(); clearHint(); clearUnlockTimer();
      state.winPlayed = false;
      state.level = id;
      state.initial = cloneBoard(level.tubes);
      state.board = cloneBoard(level.tubes);
      state.solution = level.solution.map(m => ({ from: m.from, to: m.to, amount: m.amount }));
      state.moves = 0; state.elapsed = 0; state.history = [];
      state.selected = -1; state.animating = false; state.paused = false;
      renderBoard();
      showScreen('game');
      for (const m of level.solution) {
        if (!this.applyMoveInstant(m.from, m.to, true, true)) return false;
      }
      renderBoard();
      return checkWin();
    }
  };
})();
