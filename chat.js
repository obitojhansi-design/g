// ═══════════════════════════════════════════════════════════
//  CHAT — depends on app.js globals:
//    sb, $, show, currentUser, maybeShowPushBanner, onPresenceChange, onlineUsers
// ═══════════════════════════════════════════════════════════

let currentDuo = null;
let currentDuoId = null;
let notesChannel = null;
let lastDate = null;

const noteEls = new Map();
const noteCache = new Map();
const reactionsByNote = new Map();

let typingHideTimer = null;
let lastTypingSent = 0;
let othersOnline = false;
let markReadTimer = null;

let replyTo = null;
let editingId = null;
let activeSheetNoteId = null;

// ── Helpers ──
function initials(name) {
  const n = (name || '').trim();
  if (!n) return '?';
  const parts = n.split(/\s+/);
  if (parts.length >= 2 && parts[0] && parts[1]) return (parts[0][0] + parts[1][0]).toUpperCase();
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

function formatLastSeen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'last seen just now';
  if (min < 60) return `last seen ${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `last seen ${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `last seen ${days}d ago`;
  return `last seen ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

// ── Open / close ──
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

function cleanupChat() {
  if (notesChannel) { sb.removeChannel(notesChannel); notesChannel = null; }
  noteEls.clear();
  noteCache.clear();
  reactionsByNote.clear();
  clearTimeout(typingHideTimer);
  clearTimeout(markReadTimer);
  typingHideTimer = null;
  markReadTimer = null;
  othersOnline = false;
  replyTo = null;
  editingId = null;
  hideComposerContext();
  closeActionSheet();
}

// ── Load data ──
async function loadDuo() {
  currentDuo = null;
  currentDuoId = null;

  const { data, error } = await sb
    .from('duos')
    .select('id, player_a, player_b')
    .or(`player_a.eq.${currentUser.id},player_b.eq.${currentUser.id}`)
    .limit(1);

  if (error || !data || !data[0]) {
    $('log-title').textContent = 'Chat';
    $('log-sub').textContent = 'No contact linked';
    return;
  }

  const duo = data[0];
  const otherId = duo.player_a === currentUser.id ? duo.player_b : duo.player_a;

  const { data: profs } = await sb
    .from('profiles')
    .select('id, username, last_seen_at')
    .eq('id', otherId)
    .limit(1);

  const other = profs && profs[0]
    ? { id: profs[0].id, username: profs[0].username || 'Player', last_seen_at: profs[0].last_seen_at }
    : { id: otherId, username: 'Player', last_seen_at: null };

  currentDuoId = duo.id;
  currentDuo = { id: duo.id, other };

  $('log-title').textContent = other.username;
  $('peer-avatar').textContent = initials(other.username);
  updateStatusLabel();
}

async function loadNotes() {
  const list = $('log-list');
  list.innerHTML = '<p class="muted chat-empty">Loading messages…</p>';
  lastDate = null;
  noteEls.clear();
  noteCache.clear();
  reactionsByNote.clear();

  if (!currentDuoId) {
    list.innerHTML = '<p class="muted chat-empty">No conversation to show.</p>';
    return;
  }

  const { data, error } = await sb
    .from('run_notes')
    .select('id, author_id, note, created_at, read_at, edited_at, deleted_at, reply_to_id')
    .eq('duo_id', currentDuoId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error(error);
    list.innerHTML = '<p class="muted chat-empty">Could not load messages.</p>';
    return;
  }

  data.forEach(n => noteCache.set(n.id, n));
  await loadReactions(data.map(n => n.id));

  list.innerHTML = '';
  if (data.length === 0) {
    list.innerHTML = '<p class="muted chat-empty">you dont know how much I miss you.Plz say gulo🤕</p>';
    return;
  }
  data.forEach(n => renderNote(n));
  scrollLog();
}

async function loadReactions(noteIds) {
  if (!noteIds.length) return;
  const { data, error } = await sb
    .from('run_note_reactions')
    .select('id, note_id, user_id, emoji')
    .in('note_id', noteIds);
  if (error) return;
  data.forEach(r => {
    const arr = reactionsByNote.get(r.note_id) || [];
    arr.push(r);
    reactionsByNote.set(r.note_id, arr);
  });
}

// ── Render ──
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

  const prev = list.lastElementChild;
  if (prev && prev.classList.contains('chat-bubble')) {
    const prevMine = prev.classList.contains('mine');
    const prevTime = prev.dataset.ts ? new Date(prev.dataset.ts) : null;
    if (prevMine === mine && prevTime && (noteDate - prevTime) < 120000) {
      el.classList.add('grouped');
    }
  }

  // Reply quote
  if (n.reply_to_id) {
    const parent = noteCache.get(n.reply_to_id);
    const quote = document.createElement('div');
    quote.className = 'chat-reply-quote';
    const author = document.createElement('div');
    author.className = 'chat-reply-author';
    const text = document.createElement('div');
    text.className = 'chat-reply-text';
    if (!parent) {
      author.textContent = 'Unknown';
      text.textContent = 'Unavailable';
      text.classList.add('deleted');
    } else {
      author.textContent = parent.author_id === currentUser.id ? 'You' : (currentDuo?.other?.username || 'Them');
      text.textContent = parent.deleted_at ? 'This message was deleted' : parent.note;
      if (parent.deleted_at) text.classList.add('deleted');
    }
    quote.appendChild(author); quote.appendChild(text);
    el.appendChild(quote);
  }

  // Text / deleted
  const body = document.createElement('div');
  body.className = 'chat-text';
  if (n.deleted_at) {
    body.classList.add('deleted');
    body.textContent = 'This message was deleted';
  } else {
    body.textContent = n.note;
  }
  el.appendChild(body);

  // Meta
  const meta = document.createElement('div');
  meta.className = 'chat-meta';
  if (n.edited_at && !n.deleted_at) {
    const ed = document.createElement('span');
    ed.className = 'chat-edited';
    ed.textContent = 'edited';
    meta.appendChild(ed);
  }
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

  // Reactions container
  const reactEl = document.createElement('div');
  reactEl.className = 'chat-reactions hidden';
  el.appendChild(reactEl);

  el.dataset.ts = noteDate.toISOString();
  list.appendChild(el);
  noteEls.set(n.id, el);

  renderReactionsInto(el, n.id);

  if (!n.deleted_at) attachBubbleHandlers(el, n.id);
}

function renderReactionsInto(bubbleEl, noteId) {
  if (!bubbleEl) return;
  const row = bubbleEl.querySelector('.chat-reactions');
  if (!row) return;

  const reactions = reactionsByNote.get(noteId) || [];
  if (reactions.length === 0) {
    row.innerHTML = '';
    row.classList.add('hidden');
    return;
  }

  const grouped = {};
  for (const r of reactions) {
    if (!grouped[r.emoji]) grouped[r.emoji] = { count: 0, mine: false };
    grouped[r.emoji].count++;
    if (r.user_id === currentUser.id) grouped[r.emoji].mine = true;
  }

  row.classList.remove('hidden');
  row.innerHTML = '';
  for (const [emoji, { count, mine }] of Object.entries(grouped)) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'chat-reaction' + (mine ? ' mine' : '');
    const e = document.createElement('span'); e.className = 'emoji'; e.textContent = emoji;
    const c = document.createElement('span'); c.className = 'count'; c.textContent = String(count);
    pill.appendChild(e); pill.appendChild(c);
    pill.addEventListener('click', (ev) => { ev.stopPropagation(); toggleReaction(noteId, emoji); });
    row.appendChild(pill);
  }
}

function scrollLog() {
  const l = $('log-list');
  l.scrollTop = l.scrollHeight;
}

function updateBubble(noteId) {
  const el = noteEls.get(noteId);
  const n = noteCache.get(noteId);
  if (!el || !n) return;

  const textEl = el.querySelector('.chat-text');
  if (textEl) {
    if (n.deleted_at) {
      textEl.classList.add('deleted');
      textEl.textContent = 'This message was deleted';
    } else {
      textEl.classList.remove('deleted');
      textEl.textContent = n.note;
    }
  }

  const metaEl = el.querySelector('.chat-meta');
  if (metaEl) {
    let badge = metaEl.querySelector('.chat-edited');
    if (n.edited_at && !n.deleted_at && !badge) {
      badge = document.createElement('span');
      badge.className = 'chat-edited';
      badge.textContent = 'edited';
      metaEl.insertBefore(badge, metaEl.querySelector('.chat-time'));
    } else if ((!n.edited_at || n.deleted_at) && badge) {
      badge.remove();
    }
    const ticks = metaEl.querySelector('.chat-ticks');
    if (ticks) {
      ticks.classList.toggle('read', !!n.read_at);
      ticks.innerHTML = tickSVG(!!n.read_at);
    }
  }

  const reactEl = el.querySelector('.chat-reactions');
  if (reactEl && n.deleted_at) {
    reactEl.innerHTML = '';
    reactEl.classList.add('hidden');
  }
}

function propagateReplyText(sourceId, newText, deleted) {
  for (const [id, other] of noteCache) {
    if (other.reply_to_id === sourceId) {
      const el = noteEls.get(id);
      if (!el) continue;
      const t = el.querySelector('.chat-reply-quote .chat-reply-text');
      if (!t) continue;
      if (deleted) { t.textContent = 'This message was deleted'; t.classList.add('deleted'); }
      else { t.textContent = newText; t.classList.remove('deleted'); }
    }
  }
}

// ── Swipe + long press ──
function attachBubbleHandlers(el, noteId) {
  let sx = 0, sy = 0, active = false, longPressFired = false, pressTimer = null;

  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY;
    active = true; longPressFired = false;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      if (!active) return;
      longPressFired = true;
      openActionSheet(noteId);
    }, 500);
  }, { passive: true });

  el.addEventListener('touchmove', (e) => {
    if (!active) return;
    const t = e.touches[0];
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearTimeout(pressTimer);
    if (dx > 12 && Math.abs(dy) < 30) {
      e.preventDefault();
      el.style.transition = 'none';
      el.style.transform = `translateX(${Math.min(dx, 70)}px)`;
      el.classList.add('swiping');
    }
  }, { passive: false });

  el.addEventListener('touchend', (e) => {
    clearTimeout(pressTimer);
    if (!active) return;
    active = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    el.style.transition = 'transform 0.18s ease-out';
    el.style.transform = '';
    el.classList.remove('swiping');
    setTimeout(() => { el.style.transition = ''; }, 200);
    if (longPressFired) return;
    if (dx > 60 && Math.abs(dy) < 30) setReplyTo(noteId);
  }, { passive: true });

  el.addEventListener('touchcancel', () => {
    clearTimeout(pressTimer);
    active = false;
    el.style.transition = '';
    el.style.transform = '';
    el.classList.remove('swiping');
  });

  el.addEventListener('contextmenu', (e) => { e.preventDefault(); openActionSheet(noteId); });
}

// ── Read receipts ──
function shouldMarkRead() {
  return $('screen-log').classList.contains('active') && !document.hidden;
}
function scheduleMarkRead() {
  clearTimeout(markReadTimer);
  markReadTimer = setTimeout(() => {
    if (!currentDuoId || !currentUser || !shouldMarkRead()) return;
    sb.rpc('mark_duo_read', { p_duo_id: currentDuoId })
      .then(({ error }) => { if (error) console.warn('[read]', error); });
  }, 200);
}

// ── Typing / presence ──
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
  if (!notesChannel || !currentDuoId || !currentUser) return;
  const now = Date.now();
  if (now - lastTypingSent < 1500) return;
  lastTypingSent = now;
  try {
    notesChannel.send({ type: 'broadcast', event: 'typing', payload: { user_id: currentUser.id } });
  } catch {}
}

function updateStatusLabel() {
  const sub = $('log-sub');
  if (!sub) return;
  if (sub.classList.contains('typing')) return;
  if (othersOnline) { sub.textContent = 'online'; return; }
  sub.textContent = currentDuo?.other?.last_seen_at ? formatLastSeen(currentDuo.other.last_seen_at) : '';
}

function handleGlobalPresence(users) {
  const wasOnline = othersOnline;
  othersOnline = currentDuo?.other?.id ? users.has(currentDuo.other.id) : false;
  if (wasOnline && !othersOnline && currentDuo?.other?.id) {
    sb.from('profiles')
      .select('last_seen_at')
      .eq('id', currentDuo.other.id)
      .single()
      .then(({ data }) => {
        if (data) { currentDuo.other.last_seen_at = data.last_seen_at; updateStatusLabel(); }
      });
  }
  updateStatusLabel();
}

if (typeof onPresenceChange === 'function') onPresenceChange(handleGlobalPresence);

// ── Realtime handlers ──
function handleInsert(payload) {
  const n = payload.new;
  if (n.author_id === currentUser.id) return;
  noteCache.set(n.id, n);
  renderNote(n);
  scrollLog();
  clearTimeout(typingHideTimer);
  $('log-sub').classList.remove('typing');
  updateStatusLabel();
  if (shouldMarkRead()) scheduleMarkRead();
}

function handleUpdate(payload) {
  const n = payload.new;
  const cached = noteCache.get(n.id);
  if (!cached) return;
  const prevText = cached.note;
  const wasDeleted = !!cached.deleted_at;
  Object.assign(cached, n);
  if (n.deleted_at && !wasDeleted) propagateReplyText(n.id, '', true);
  else if (n.note !== prevText) propagateReplyText(n.id, n.note, false);
  updateBubble(n.id);
}

function handleTyping(payload) {
  if (payload.payload?.user_id === currentUser.id) return;
  showTyping();
}

function handleReactionInsert(payload) {
  const r = payload.new;
  const arr = reactionsByNote.get(r.note_id) || [];
  if (!arr.find(x => x.id === r.id)) arr.push(r);
  reactionsByNote.set(r.note_id, arr);
  const el = noteEls.get(r.note_id);
  if (el) renderReactionsInto(el, r.note_id);
}

function handleReactionDelete(payload) {
  const deletedId = payload.old?.id;
  if (!deletedId) return;
  for (const [noteId, arr] of reactionsByNote) {
    const idx = arr.findIndex(x => x.id === deletedId);
    if (idx >= 0) {
      arr.splice(idx, 1);
      reactionsByNote.set(noteId, arr);
      const el = noteEls.get(noteId);
      if (el) renderReactionsInto(el, noteId);
      return;
    }
  }
}

function subscribeNotes() {
  if (notesChannel) { sb.removeChannel(notesChannel); notesChannel = null; }
  if (!currentDuoId) return;

  notesChannel = sb.channel('runs:' + currentDuoId, {
    config: { broadcast: { self: false } }
  })
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'run_notes', filter: `duo_id=eq.${currentDuoId}` },
      handleInsert)
    .on('postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'run_notes', filter: `duo_id=eq.${currentDuoId}` },
      handleUpdate)
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'run_note_reactions' },
      handleReactionInsert)
    .on('postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'run_note_reactions' },
      handleReactionDelete)
    .on('broadcast', { event: 'typing' }, handleTyping)
    .subscribe();
}

// ── Action sheet ──
function openActionSheet(noteId) {
  const n = noteCache.get(noteId);
  if (!n || n.deleted_at) return;
  activeSheetNoteId = noteId;

  const sheet = $('action-sheet');
  const isOwn = n.author_id === currentUser.id;

  sheet.querySelectorAll('[data-own]').forEach(el => {
    el.style.display = isOwn ? '' : 'none';
  });

  const mine = (reactionsByNote.get(noteId) || [])
    .filter(r => r.user_id === currentUser.id)
    .map(r => r.emoji);
  sheet.querySelectorAll('.as-reactions button').forEach(btn => {
    btn.classList.toggle('active', mine.includes(btn.dataset.emoji));
  });

  sheet.classList.remove('hidden');
  requestAnimationFrame(() => sheet.classList.add('show'));
}

function closeActionSheet() {
  const sheet = $('action-sheet');
  if (!sheet || sheet.classList.contains('hidden')) return;
  sheet.classList.remove('show');
  setTimeout(() => {
    sheet.classList.add('hidden');
    activeSheetNoteId = null;
  }, 200);
}

async function handleSheetAction(action) {
  const noteId = activeSheetNoteId;
  if (!noteId) return;
  const note = noteCache.get(noteId);
  if (!note) { closeActionSheet(); return; }

  if (action === 'reply') { closeActionSheet(); setReplyTo(noteId); }
  else if (action === 'copy') {
    try { await navigator.clipboard.writeText(note.note); } catch {}
    closeActionSheet();
  }
  else if (action === 'edit') { closeActionSheet(); enterEditMode(noteId); }
  else if (action === 'delete') {
    closeActionSheet();
    if (confirm('Delete this message?')) await deleteMessage(noteId);
  }
}

async function handleSheetReaction(emoji) {
  const noteId = activeSheetNoteId;
  if (!noteId) return;
  await toggleReaction(noteId, emoji);
  closeActionSheet();
}

$('as-backdrop').addEventListener('click', closeActionSheet);
$('action-sheet').querySelectorAll('.as-reactions button').forEach(btn => {
  btn.addEventListener('click', () => handleSheetReaction(btn.dataset.emoji));
});
$('action-sheet').querySelectorAll('.as-actions button').forEach(btn => {
  btn.addEventListener('click', () => handleSheetAction(btn.dataset.action));
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeActionSheet();
});

// ── Reaction toggle ──
async function toggleReaction(noteId, emoji) {
  const arr = reactionsByNote.get(noteId) || [];
  const mine = arr.find(r => r.user_id === currentUser.id && r.emoji === emoji);
  if (mine) {
    const { error } = await sb.from('run_note_reactions').delete().eq('id', mine.id);
    if (error) console.error('[react-del]', error);
  } else {
    const { error } = await sb.from('run_note_reactions')
      .insert({ note_id: noteId, user_id: currentUser.id, emoji });
    if (error) console.error('[react-add]', error);
  }
}

// ── Composer context (reply / edit) ──
function showComposerContext(mode, note) {
  const ctx = $('composer-context');
  ctx.classList.remove('hidden', 'edit-mode', 'reply-mode');
  ctx.classList.add(mode === 'edit' ? 'edit-mode' : 'reply-mode');

  const authorName = note.author_id === currentUser.id ? 'you' : (currentDuo?.other?.username || 'them');
  if (mode === 'reply') {
    $('cc-title').textContent = `Replying to ${authorName}`;
    $('cc-text').textContent = note.deleted_at ? 'This message was deleted' : note.note;
  } else {
    $('cc-title').textContent = 'Editing message';
    $('cc-text').textContent = note.note;
  }
}

function hideComposerContext() {
  $('composer-context').classList.add('hidden');
  replyTo = null;
  editingId = null;
  $('log-input').value = '';
  $('log-input').placeholder = 'Message…';
}

$('cc-close').addEventListener('click', hideComposerContext);

function setReplyTo(noteId) {
  const n = noteCache.get(noteId);
  if (!n || n.deleted_at) return;
  editingId = null;
  replyTo = noteId;
  showComposerContext('reply', n);
  $('log-input').value = '';
  $('log-input').placeholder = 'Reply…';
  $('log-input').focus();
}

function enterEditMode(noteId) {
  const n = noteCache.get(noteId);
  if (!n || n.deleted_at || n.author_id !== currentUser.id) return;
  replyTo = null;
  editingId = noteId;
  showComposerContext('edit', n);
  $('log-input').value = n.note;
  $('log-input').placeholder = 'Edit message…';
  $('log-input').focus();
}

// ── Delete message ──
async function deleteMessage(noteId) {
  const n = noteCache.get(noteId);
  if (!n || n.deleted_at || n.author_id !== currentUser.id) return;
  const now = new Date().toISOString();
  const { error } = await sb.from('run_notes').update({ deleted_at: now }).eq('id', noteId);
  if (error) { console.error('[delete]', error); return; }
  n.deleted_at = now;
  updateBubble(noteId);
  propagateReplyText(noteId, '', true);
}

// ── Typing listener ──
$('log-input').addEventListener('input', sendTyping);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && $('screen-log').classList.contains('active')) {
    scheduleMarkRead();
  }
});

// ── Submit ──
$('log-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('log-input');
  const sendBtn = $('log-send');
  const text = input.value.trim();

  if (!text || sendBtn.disabled) return;
  if (!currentDuoId) { $('log-sub').textContent = 'Not linked'; return; }

  // EDIT
  if (editingId) {
    const id = editingId;
    hideComposerContext();
    sendBtn.disabled = true;
    const now = new Date().toISOString();
    const { error } = await sb
      .from('run_notes')
      .update({ note: text, edited_at: now, read_at: null })
      .eq('id', id)
      .eq('author_id', currentUser.id);
    sendBtn.disabled = false;
    if (error) { console.error('[edit]', error); input.value = text; return; }
    const n = noteCache.get(id);
    if (n) { n.note = text; n.edited_at = now; n.read_at = null; updateBubble(id); propagateReplyText(id, text, false); }
    return;
  }

  // SEND (with optional reply)
  const reply_to_id = replyTo;
  hideComposerContext();
  sendBtn.disabled = true;
  const payload = { duo_id: currentDuoId, author_id: currentUser.id, note: text };
  if (reply_to_id) payload.reply_to_id = reply_to_id;

  const { data, error } = await sb
    .from('run_notes')
    .insert(payload)
    .select('id, author_id, note, created_at, read_at, edited_at, deleted_at, reply_to_id')
    .single();

  sendBtn.disabled = false;
  if (error) {
    console.error('[send]', error);
    input.value = text;
    $('log-sub').textContent = 'Send failed';
    return;
  }

  noteCache.set(data.id, data);
  renderNote(data);
  scrollLog();
  input.focus();
});