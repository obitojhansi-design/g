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
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  if (!currentUser) return false;
  if (Notification.permission !== 'granted') return false;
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
    if (error) { console.error('[push] save failed', error); return false; }
    console.log('[push] subscribed OK');
    return true;
  } catch (e) { console.error('[push] subscribe failed', e); return false; }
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
        if (ok) banner.remove(); else btn.disabled = false;
      } else btn.disabled = false;
    } catch (e) { btn.disabled = false; }
  });
  banner.appendChild(text); banner.appendChild(btn);
  list.prepend(banner); list.scrollTop = 0;
}
window.maybeShowPushBanner = maybeShowPushBanner;

// ═══════════════════════════════════════════════════════════
//  GLOBAL PRESENCE + HEARTBEAT
// ═══════════════════════════════════════════════════════════
let presenceChannel = null;
const onlineUsers = new Set();
const presenceCallbacks = [];
function onPresenceChange(cb) { presenceCallbacks.push(cb); }
function notifyPresence() {
  presenceCallbacks.forEach(cb => { try { cb(onlineUsers); } catch (e) {} });
}

async function startPresence() {
  if (presenceChannel || !currentUser) return;
  presenceChannel = sb.channel('lobby:online', {
    config: { presence: { key: currentUser.id } }
  });
  presenceChannel.on('presence', { event: 'sync' }, () => {
    onlineUsers.clear();
    Object.keys(presenceChannel.presenceState()).forEach(uid => onlineUsers.add(uid));
    notifyPresence();
  });
  presenceChannel.subscribe(async (status) => {
    if (status === 'SUBSCRIBED') {
      try { await presenceChannel.track({ at: new Date().toISOString() }); } catch (e) {}
    }
  });
}

function stopPresence() {
  if (presenceChannel) { sb.removeChannel(presenceChannel); presenceChannel = null; }
  onlineUsers.clear();
  notifyPresence();
}

let heartbeatInterval = null;
function startHeartbeat() {
  if (heartbeatInterval) return;
  const tick = () => {
    if (document.hidden || !currentUser) return;
    sb.from('profiles')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', currentUser.id)
      .then(() => {}, () => {});
  };
  tick();
  heartbeatInterval = setInterval(tick, 60000);
}
function stopHeartbeat() {
  clearInterval(heartbeatInterval);
  heartbeatInterval = null;
}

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
let pendingOpenLog = false;

// ═══════════════════════════════════════════════════════════
//  AUTH
// ═══════════════════════════════════════════════════════════
sb.auth.onAuthStateChange((_event, session) => {
  currentUser = session?.user ?? null;
  if (currentUser) { startPresence(); startHeartbeat(); }
  else { stopPresence(); stopHeartbeat(); }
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
  if (!email || !password) { $('auth-msg').textContent = 'Enter email and password'; return; }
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
  startPresence();
  startHeartbeat();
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
  if (currentUser) {
    try {
      await sb.from('profiles').update({ last_seen_at: new Date().toISOString() }).eq('id', currentUser.id);
    } catch {}
  }
  await sb.auth.signOut();
  currentUser = null;
  stopPresence();
  stopHeartbeat();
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

// ═══════════════════════════════════════════════════════════
//  HIDDEN ENTRY
// ═══════════════════════════════════════════════════════════
let holdTimer = null;
const calRow = $('calibration-row');
function cancelHold() { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } }
calRow.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  cancelHold();
  holdTimer = setTimeout(() => { holdTimer = null; requestOpenLog(); }, 700);
});
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => calRow.addEventListener(ev, cancelHold));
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
//  GAME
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
  obstacles = []; score = 0; spawnTimer = 0; speed = 260;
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
      .insert({ user_id: currentUser.id, score: s, duration_seconds: Math.max(1, Math.round(s / 60)) })
      .then(() => {}, () => {});
  }
}

function jump() {
  if (!ball) return;
  if (gameState === 'playing' && ball.y >= groundY() - ball.r - 1) { ball.vy = -560; beep(); }
  else if (gameState === 'idle' || gameState === 'over') startGame();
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
  g.addColorStop(0, '#0b1220'); g.addColorStop(1, '#1a2440');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  for (let i = 0; i < 40; i++) {
    const x = (i * 97) % w;
    const y = (i * 53) % Math.max(1, gy - 40);
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.fillStyle = '#2b3550'; ctx.fillRect(0, gy, w, h - gy);
  ctx.fillStyle = '#3a4a70'; ctx.fillRect(0, gy, w, 3);
  ctx.fillStyle = '#ff6b6b';
  for (const o of obstacles) ctx.fillRect(o.x, gy - o.h, o.w, o.h);
  if (ball) {
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
    ctx.fillStyle = '#6ee7ff'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 2; ctx.stroke();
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
  if (e.code === 'Space' && $('screen-game').classList.contains('active') && !$('game-overlay').classList.contains('hidden')) {
    e.preventDefault(); startGame();
  } else if (e.code === 'Space' && gameState === 'playing') {
    e.preventDefault(); jump();
  }
});
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

$('reset-progress').addEventListener('click', () => {
  localStorage.removeItem('gb_best');
  best = 0; $('best-score').textContent = '0';
});

let audioCtx = null;
function beep() {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
    o.connect(g); g.connect(audioCtx.destination);
    o.frequency.value = 660; g.gain.value = 0.04;
    o.start(); o.stop(audioCtx.currentTime + 0.06);
  } catch {}
}
$('opt-sound').addEventListener('change', (e) => { soundOn = e.target.checked; });

// ═══════════════════════════════════════════════════════════
//  BOOT
// ═══════════════════════════════════════════════════════════
(async function boot() {
  show('game');
  initGame();
  const { data } = await sb.auth.getSession();
  currentUser = data?.session?.user ?? null;
  if (currentUser) { startPresence(); startHeartbeat(); }
})();