// ═══════════════════════════════════════════════════════════
//  CONFIG
// ═══════════════════════════════════════════════════════════
const SUPABASE_URL = 'https://hvqqzfmmzumzrhikzfiq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_fnf9vV1w4rI5Wdn6sdOPAg_0YuM2a8V';
const VAPID_PUBLIC_KEY = 'BB2V_StlixGbhjTjwNHEUybN33VypcfJP_p5TYYtq8178WRobMAIRUhTCGGROn7_2rveyroQ4z9XllVo8b8v2_c';

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);

// ═══════════════════════════════════════════════════════════
//  PUSH HELPERS
// ═══════════════════════════════════════════════════════════
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

async function subscribeToPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    console.warn('[push] not supported in this browser');
    return false;
  }
  if (!currentUser) {
    console.warn('[push] sign in first');
    return false;
  }
  if (Notification.permission !== 'granted') {
    console.warn('[push] permission not granted');
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }

    const p256dh = btoa(String.fromCharCode(...new Uint8Array(sub.getKey('p256dh'))));
    const auth   = btoa(String.fromCharCode(...new Uint8Array(sub.getKey('auth'))));

    const { error } = await sb.from('push_subscriptions').upsert(
      { user_id: currentUser.id, endpoint: sub.endpoint, p256dh, auth },
      { onConflict: 'endpoint' }
    );
    if (error) {
      console.error('[push] save failed', error);
      return false;
    }
    console.log('[push] subscribed OK');
    return true;
  } catch (e) {
    console.error('[push] subscribe failed', e);
    return false;
  }
}
window.subscribeToPush = subscribeToPush;

async function maybeShowPushBanner() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') { subscribeToPush(); return; }
  if (Notification.permission === 'denied') return;

  const list = $('log-list');
  if (!list || $('push-banner')) return;

  const banner = document.createElement('div');
  banner.id = 'push-banner';
  banner.className = 'push-banner';

  const text = document.createElement('div');
  text.className = 'push-banner-text';
  text.textContent = 'Get notified of new messages';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn primary small';
  btn.textContent = 'Enable';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const p = await Notification.requestPermission();
      if (p === 'granted') {
        const ok = await subscribeToPush();
        if (ok) banner.remove();
        else btn.disabled = false;
      } else {
        btn.disabled = false;
      }
    } catch (e) {
      console.error('[push] permission request failed', e);
      btn.disabled = false;
    }
  });

  banner.appendChild(text);
  banner.appendChild(btn);
  list.prepend(banner);
  list.scrollTop = 0;
}
window.maybeShowPushBanner = maybeShowPushBanner;

// ═══════════════════════════════════════════════════════════
//  SCREEN ROUTING
// ═══════════════════════════════════════════════════════════
const SCREENS = ['game', 'settings', 'auth', 'log'];
function show(name) {
  SCREENS.forEach(s => $('screen-' + s).classList.toggle('active', s === name));
}

// ═══════════════════════════════════════════════════════════
//  STATE
// ═══════════════════════════════════════════════════════════
let currentUser = null;
let currentDuo = null;
let currentDuoId = null;
let noteChannel = null;
let pendingOpenLog = false;
let lastDate = null;

// chat-additions
const noteEls = new Map();          // note.id → bubble element
let typingHideTimer = null;
let lastTypingSent = 0;
let othersOnline = false;
let markReadTimer = null;

// ═══════════════════════════════════════════════════════════
//  AUTH (unchanged)
// ═══════════════════════════════════════════════════════════
sb.auth.onAuthStateChange((_event, session) => {
  currentUser = session?.user ?? null;
});

function friendlyError(err) {
  const m = (err?.message || '').toLowerCase();
  if (m.includes('invalid login') || m.includes('invalid credentials')) return 'Wrong email or password';
  if (m.includes('email not confirmed')) return 'Account not confirmed';
  if (m.includes('rate limit') || m.includes('too many')) return 'Too many attempts — wait a minute';
  if (m.includes('user not found')) return 'No account with that email';
  if (m.includes('invalid email')) return 'That email looks invalid';
  return 'Sign-in failed';
}

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('auth-submit').disabled) return;

  const email = $('auth-email').value.trim().toLowerCase();
  const password = $('auth-password').value;

  if (!email || !password) {
    $('auth-msg').textContent = 'Enter email and password';
    return;
  }

  $('auth-submit').disabled = true;
  $('auth-msg').textContent = 'Signing in…';

  try { await sb.auth.signOut({ scope: 'local' }); } catch {}

  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  $('auth-submit').disabled = false;

  if (error || !data?.user) {
    console.error('[sign-in]', error);
    $('auth-msg').textContent = friendlyError(error);
    return;
  }

  currentUser = data.user;
  pendingOpenLog = false;
  $('auth-msg').textContent = '';
  $('auth-email').value = '';
  $('auth-password').value = '';
  $('auth-password').type = 'password';
  $('pw-toggle').textContent = '👁';
  openLog();
});

$('pw-toggle').addEventListener('click', () => {
  const inp = $('auth-password');
  const showing = inp.type === 'text';
  inp.type = showing ? 'password' : 'text';
  $('pw-toggle').textContent = showing ? '👁' : '🙈';
  inp.focus();
});

$('back-from-auth').addEventListener('click', () => {
  pendingOpenLog = false;
  $('auth-email').value = '';
  $('auth-password').value = '';
  $('auth-msg').textContent = '';
  show('settings');
});

$('sign-out').addEventListener('click', async () => {
  pendingOpenLog = false;
  await sb.auth.signOut();
  currentUser = null;
  cleanupChat();
  show('game');
});

// ═══════════════════════════════════════════════════════════
//  NAVIGATION
// ═══════════════════════════════════════════════════════════
$('open-settings').addEventListener('click', () => show('settings'));
$('back-to-game').addEventListener('click', () => show('game'));
$('back-from-log').addEventListener('click', () => {
  cleanupChat();
  show('settings');
});

function cleanupChat() {
  if (noteChannel) { sb.removeChannel(noteChannel); noteChannel = null; }
  noteEls.clear();
  clearTimeout(typingHideTimer);
  clearTimeout(markReadTimer);
  typingHideTimer = null;
  markReadTimer = null;
  othersOnline = false;
}

// ═══════════════════════════════════════════════════════════
//  HIDDEN ENTRY — long-press (700ms) on "Calibration"
// ═══════════════════════════════════════════════════════════
let holdTimer = null;
const calRow = $('calibration-row');

function cancelHold() {
  if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
}
calRow.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  cancelHold();
  holdTimer = setTimeout(() => { holdTimer = null; requestOpenLog(); }, 700);
});
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev =>
  calRow.addEventListener(ev, cancelHold)
);
calRow.addEventListener('contextmenu', (e) => e.preventDefault());

function requestOpenLog() {
  pendingOpenLog = true;
  $('auth-msg').textContent = '';
  $('auth-email').value = '';
  $('auth-password').value = '';
  $('auth-password').type = 'password';
  $('pw-toggle').textContent = '👁';
  $('auth-submit').disabled = false;
  show('auth');
  setTimeout(() => $('auth-email').focus(), 50);
}

// ═══════════════════════════════════════════════════════════
//  GAME (unchanged)
// ═══════════════════════════════════════════════════════════
const canvas = $('game-canvas');
const ctx = canvas.getContext('2d');

let gameState = 'idle';
let ball, obstacles = [], score = 0, best = 0;
let spawnTimer = 0, speed = 260, lastTime = 0, raf = 0;
let soundOn = true;

const DPR = () => window.devicePixelRatio || 1;
const GROUND_OFFSET = 60;

function cssSize() { return { w: canvas.width / DPR(), h: canvas.height / DPR() }; }
function groundY() { return cssSize().h - GROUND_OFFSET; }

function resetBall() { ball = { x: 70, y: groundY() - 14, r: 14, vy: 0 }; }

function resize() {
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  canvas.width = Math.round(r.width * DPR());
  canvas.height = Math.round(r.height * DPR());
  ctx.setTransform(DPR(), 0, 0, DPR(), 0, 0);
  if (gameState !== 'playing') { resetBall(); draw(); }
}

function initGame() {
  requestAnimationFrame(() => {
    loadBest();
    resize();
    gameState = 'idle';
    obstacles = [];
    score = 0;
    $('overlay-title').textContent = 'Tap to start';
    $('overlay-sub').textContent = 'Jump the obstacles';
    $('overlay-btn').textContent = 'Play';
    $('game-overlay').classList.remove('hidden');
    draw();
  });
}

function startGame() {
  resize();
  resetBall();
  obstacles = [];
  score = 0;
  spawnTimer = 0;
  speed = 260;
  gameState = 'playing';
  $('game-overlay').classList.add('hidden');
  lastTime = performance.now();
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
}

function endGame() {
  gameState = 'over';
  cancelAnimationFrame(raf);
  const s = Math.floor(score);
  if (s > best) { best = s; localStorage.setItem('gb_best', String(best)); }
  $('overlay-title').textContent = 'Run over';
  $('overlay-sub').textContent = 'Score: ' + s;
  $('overlay-btn').textContent = 'Play again';
  $('best-score').textContent = best;
  $('game-overlay').classList.remove('hidden');

  if (currentUser) {
    sb.from('game_sessions')
      .insert({
        user_id: currentUser.id,
        score: s,
        duration_seconds: Math.max(1, Math.round(s / 60))
      })
      .then(() => {}, () => {});
  }
}

function jump() {
  if (!ball) return;
  if (gameState === 'playing' && ball.y >= groundY() - ball.r - 1) {
    ball.vy = -560;
    beep();
  } else if (gameState === 'idle' || gameState === 'over') {
    startGame();
  }
}

function update(dt) {
  const gy = groundY();

  ball.vy += 1500 * dt;
  ball.y += ball.vy * dt;
  if (ball.y > gy - ball.r) { ball.y = gy - ball.r; ball.vy = 0; }

  score += speed * dt * 0.05;
  speed += 6 * dt;

  spawnTimer -= dt;
  if (spawnTimer <= 0) {
    const h = 26 + Math.random() * 32;
    const w = 20 + Math.random() * 18;
    obstacles.push({ x: cssSize().w + 40, w, h });
    spawnTimer = Math.max(0.7, 1.4 - score * 0.004);
  }

  obstacles.forEach(o => { o.x -= speed * dt; });
  obstacles = obstacles.filter(o => o.x + o.w > -10);

  for (const o of obstacles) {
    const oy = gy - o.h;
    const cx = Math.max(o.x, Math.min(ball.x, o.x + o.w));
    const cy = Math.max(oy, Math.min(ball.y, gy));
    const dx = ball.x - cx, dy = ball.y - cy;
    if (dx * dx + dy * dy < ball.r * ball.r) { endGame(); return; }
  }
}

function draw() {
  const { w, h } = cssSize();
  const gy = groundY();

  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#0b1220');
  g.addColorStop(1, '#1a2440');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  for (let i = 0; i < 40; i++) {
    const x = (i * 97) % w;
    const y = (i * 53) % Math.max(1, gy - 40);
    ctx.fillRect(x, y, 2, 2);
  }

  ctx.fillStyle = '#2b3550';
  ctx.fillRect(0, gy, w, h - gy);
  ctx.fillStyle = '#3a4a70';
  ctx.fillRect(0, gy, w, 3);

  ctx.fillStyle = '#ff6b6b';
  for (const o of obstacles) ctx.fillRect(o.x, gy - o.h, o.w, o.h);

  if (ball) {
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
    ctx.fillStyle = '#6ee7ff';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(String(Math.floor(score)), w - 16, 30);
  ctx.textAlign = 'left';
}

function loop(t) {
  const dt = Math.min((t - lastTime) / 1000, 0.05);
  lastTime = t;
  update(dt);
  draw();
  if (gameState === 'playing') raf = requestAnimationFrame(loop);
}

function loadBest() {
  best = parseInt(localStorage.getItem('gb_best') || '0', 10) || 0;
  $('best-score').textContent = best;
}

$('overlay-btn').addEventListener('click', startGame);
canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); jump(); });
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && $('screen-game').classList.contains('active') &&
      !$('game-overlay').classList.contains('hidden')) {
    e.preventDefault();
    startGame();
  } else if (e.code === 'Space' && gameState === 'playing') {
    e.preventDefault();
    jump();
  }
});
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

$('reset-progress').addEventListener('click', () => {
  localStorage.removeItem('gb_best');
  best = 0;
  $('best-score').textContent = '0';
});

let audioCtx = null;
function beep() {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.connect(g); g.connect(audioCtx.destination);
    o.frequency.value = 660;
    g.gain.value = 0.04;
    o.start();
    o.stop(audioCtx.currentTime + 0.06);
  } catch {}
}
$('opt-sound').addEventListener('change', (e) => { soundOn = e.target.checked; });

// ═══════════════════════════════════════════════════════════
//  CHAT
// ═══════════════════════════════════════════════════════════
function initials(name) {
  const n = (name || '').trim();
  if (!n) return '?';
  const parts = n.split(/\s+/);
  if (parts.length >= 2 && parts[0] && parts[1]) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return n.slice(0, 2).toUpperCase();
}

function tickSVG(read) {
  if (read) {
    return '<svg viewBox="0 0 18 12" width="18" height="12" aria-hidden="true">' +
      '<path d="M1 7l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M6 7l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>';
  }
  return '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' +
    '<path d="M1 7l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';
}

async function openLog() {
  if (!currentUser) return;
  show('log');

  $('log-title').textContent = 'Chat';
  $('log-sub').textContent = '';
  $('peer-avatar').textContent = '·';

  await loadDuo();
  await loadNotes();
  subscribeNotes();
  maybeShowPushBanner();
  scheduleMarkRead();
}

async function loadDuo() {
  currentDuo = null;
  currentDuoId = null;

  const { data, error } = await sb
    .from('duos')
    .select('id, player_a, player_b')
    .or(`player_a.eq.${currentUser.id},player_b.eq.${currentUser.id}`)
    .limit(1);

  if (error) {
    console.error('[duo]', error);
    $('log-title').textContent = 'Chat';
    $('log-sub').textContent = 'Link error';
    return;
  }
  if (!data || !data[0]) {
    console.warn('[duo] no duos row for user', currentUser.id);
    $('log-title').textContent = 'Chat';
    $('log-sub').textContent = 'No contact linked';
    return;
  }

  const duo = data[0];
  const otherId = duo.player_a === currentUser.id ? duo.player_b : duo.player_a;

  const { data: profs } = await sb
    .from('profiles')
    .select('id, username')
    .eq('id', otherId)
    .limit(1);

  const other = profs && profs[0]
    ? { id: profs[0].id, username: profs[0].username || 'Player' }
    : { id: otherId, username: 'Player' };

  currentDuoId = duo.id;
  currentDuo = { id: duo.id, other };

  $('log-title').textContent = other.username;
  $('log-sub').textContent = '';   // presence handler fills this in
  $('peer-avatar').textContent = initials(other.username);
}

async function loadNotes() {
  const list = $('log-list');
  list.innerHTML = '<p class="muted chat-empty">Loading messages…</p>';
  lastDate = null;
  noteEls.clear();

  if (!currentDuoId) {
    list.innerHTML = '<p class="muted chat-empty">No conversation to show.</p>';
    return;
  }

  const { data, error } = await sb
    .from('run_notes')
    .select('id, author_id, note, created_at, read_at')
    .eq('duo_id', currentDuoId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error(error);
    list.innerHTML = '<p class="muted chat-empty">Could not load messages.</p>';
    return;
  }

  list.innerHTML = '';
  if (data.length === 0) {
    list.innerHTML = '<p class="muted chat-empty">you dont know how much I miss you bestie😭. plz say gulo</p>';
    return;
  }
  data.forEach(renderNote);
  scrollLog();
}

function formatDate(d) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (day.getTime() === today.getTime()) return 'Today';
  if (day.getTime() === yesterday.getTime()) return 'Yesterday';
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString([], opts);
}

function renderNote(n) {
  const list = $('log-list');
  const empty = list.querySelector('.chat-empty');
  if (empty) empty.remove();

  const noteDate = new Date(n.created_at);
  const dateKey = noteDate.toDateString();
  if (dateKey !== lastDate) {
    lastDate = dateKey;
    const sep = document.createElement('div');
    sep.className = 'chat-day';
    sep.textContent = formatDate(noteDate);
    list.appendChild(sep);
  }

  const mine = n.author_id === currentUser.id;
  const el = document.createElement('div');
  el.className = 'chat-bubble ' + (mine ? 'mine' : 'theirs');
  el.dataset.noteId = n.id;

  // Group consecutive messages from the same author within 2 minutes
  const prev = list.lastElementChild;
  if (prev && prev.classList.contains('chat-bubble')) {
    const prevMine = prev.classList.contains('mine');
    const prevTime = prev.dataset.ts ? new Date(prev.dataset.ts) : null;
    if (prevMine === mine && prevTime && (noteDate - prevTime) < 120000) {
      el.classList.add('grouped');
    }
  }

  const body = document.createElement('div');
  body.className = 'chat-text';
  body.textContent = n.note;
  el.appendChild(body);

  const meta = document.createElement('div');
  meta.className = 'chat-meta';

  const time = document.createElement('span');
  time.className = 'chat-time';
  time.textContent = noteDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  meta.appendChild(time);

  if (mine) {
    const ticks = document.createElement('span');
    ticks.className = 'chat-ticks' + (n.read_at ? ' read' : '');
    ticks.innerHTML = tickSVG(!!n.read_at);
    meta.appendChild(ticks);
  }

  el.appendChild(meta);
  el.dataset.ts = noteDate.toISOString();
  list.appendChild(el);
  noteEls.set(n.id, el);
}

function scrollLog() {
  const l = $('log-list');
  l.scrollTop = l.scrollHeight;
}

function shouldMarkRead() {
  return $('screen-log').classList.contains('active') && !document.hidden;
}

function scheduleMarkRead() {
  clearTimeout(markReadTimer);
  markReadTimer = setTimeout(() => {
    if (!currentDuoId || !currentUser || !shouldMarkRead()) return;
    sb.rpc('mark_duo_read', { p_duo_id: currentDuoId })
      .then(({ error }) => {
        if (error) console.warn('[read]', error);
      });
  }, 200);
}

function updateTicks(id, readAt) {
  const el = noteEls.get(id);
  if (!el) return;
  const tick = el.querySelector('.chat-ticks');
  if (!tick) return;
  tick.classList.toggle('read', !!readAt);
  tick.innerHTML = tickSVG(!!readAt);
}

function showTyping() {
  const sub = $('log-sub');
  if (!sub) return;
  sub.textContent = 'typing…';
  sub.classList.add('typing');
  clearTimeout(typingHideTimer);
  typingHideTimer = setTimeout(() => {
    sub.classList.remove('typing');
    updateStatusLabel();
  }, 3000);
}

function sendTyping() {
  const input = $('log-input');
  if (!input || !input.value.trim()) return;
  if (!noteChannel || !currentDuoId || !currentUser) return;

  const now = Date.now();
  if (now - lastTypingSent < 1500) return;
  lastTypingSent = now;

  try {
    noteChannel.send({
      type: 'broadcast',
      event: 'typing',
      payload: { user_id: currentUser.id }
    });
  } catch (e) { /* channel not ready */ }
}

function handlePresence() {
  if (!noteChannel || !currentDuo?.other?.id) return;
  const state = noteChannel.presenceState();
  const list = state[currentDuo.other.id];
  othersOnline = !!(list && list.length > 0);
  updateStatusLabel();
}

function updateStatusLabel() {
  const sub = $('log-sub');
  if (!sub) return;
  if (sub.classList.contains('typing')) return;
  sub.textContent = othersOnline ? 'online' : '';
}

function handleInsert(payload) {
  if (payload.new.author_id === currentUser.id) return;
  renderNote(payload.new);
  scrollLog();
  // clear typing indicator the moment a message arrives
  clearTimeout(typingHideTimer);
  $('log-sub').classList.remove('typing');
  updateStatusLabel();
  if (shouldMarkRead()) scheduleMarkRead();
}

function handleUpdate(payload) {
  if (payload.new.author_id !== currentUser.id) return;
  updateTicks(payload.new.id, payload.new.read_at);
}

function handleTyping(payload) {
  if (payload.payload?.user_id === currentUser.id) return;
  showTyping();
}

function subscribeNotes() {
  if (noteChannel) { sb.removeChannel(noteChannel); noteChannel = null; }
  noteEls.clear();
  if (!currentDuoId) return;

  noteChannel = sb.channel('runs:' + currentDuoId, {
    config: {
      broadcast: { self: false },
      presence: { key: currentUser.id }
    }
  })
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'run_notes', filter: `duo_id=eq.${currentDuoId}` },
      handleInsert)
    .on('postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'run_notes', filter: `duo_id=eq.${currentDuoId}` },
      handleUpdate)
    .on('broadcast', { event: 'typing' }, handleTyping)
    .on('presence', { event: 'sync' }, handlePresence);

  noteChannel.subscribe(async (status) => {
    if (status === 'SUBSCRIBED') {
      try {
        await noteChannel.track({ at: new Date().toISOString() });
      } catch (e) { console.warn('[presence] track failed', e); }
      handlePresence();
    }
  });
}

$('log-input').addEventListener('input', sendTyping);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && $('screen-log').classList.contains('active')) {
    scheduleMarkRead();
  }
});

$('log-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('log-input');
  const sendBtn = $('log-send');
  const text = input.value.trim();

  if (!text || sendBtn.disabled) return;

  if (!currentDuoId) {
    $('log-sub').textContent = 'Not linked';
    console.warn('[send] no duo — run the re-seed SQL, then reload');
    return;
  }

  input.value = '';
  sendBtn.disabled = true;

  const { data, error } = await sb
    .from('run_notes')
    .insert({ duo_id: currentDuoId, author_id: currentUser.id, note: text })
    .select('id, author_id, note, created_at, read_at')
    .single();

  sendBtn.disabled = false;

  if (error) {
    console.error('[send] insert failed', error);
    input.value = text;
    $('log-sub').textContent = 'Send failed';
    return;
  }

  renderNote(data);
  scrollLog();
  input.focus();
});

// ═══════════════════════════════════════════════════════════
//  BOOT
// ═══════════════════════════════════════════════════════════
(async function boot() {
  show('game');
  initGame();
  const { data } = await sb.auth.getSession();
  currentUser = data?.session?.user ?? null;
})();