'use strict';
/* Suno MP3 Downloader — frontend. No mock data: every song card comes from
   GET /api/resolve, every download from POST /api/download.
   Account-free: no login, no token, no redirect to Suno. */
const $ = (s) => document.querySelector(s);
const urlInput = $('#urlInput'), statusEl = $('#status'), progressEl = $('#progress'),
  bar = progressEl.querySelector('.bar'), queueEl = $('#queue'), queueSection = $('#queueSection'),
  queueCount = $('#queueCount'), historyEl = $('#history'), historyEmpty = $('#historyEmpty');

let queue = []; // {song, note, noteKind, downloading, audioUrl}
let deferredPrompt = null;

function setStatus(msg, kind = 'info') { statusEl.textContent = msg; statusEl.className = 'status ' + kind; }
function setProgress(pct) { progressEl.classList.toggle('hidden', pct == null); if (pct != null) bar.style.width = Math.min(100, Math.max(0, pct)) + '%'; }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtBytes(n) { if (!n && n !== 0) return ''; return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB'; }

function loadHistory() { try { return JSON.parse(localStorage.getItem('suno_history_v1') || '[]'); } catch { return []; } }
function saveHistory(h) { localStorage.setItem('suno_history_v1', JSON.stringify(h.slice(0, 100))); }
function renderHistory() {
  const h = loadHistory();
  historyEmpty.style.display = h.length ? 'none' : '';
  historyEl.innerHTML = h.map(x => `<div class="history-item"><div><strong>${esc(x.title)}</strong><small>${esc(x.artist || '')} · ${esc(new Date(x.date).toLocaleString())}</small></div><span>${esc(fmtBytes(x.size))}</span></div>`).join('');
}
function addHistory(song, size) {
  const h = loadHistory();
  h.unshift({ id: song.id, title: song.title, artist: song.artist, date: new Date().toISOString(), size: size || null });
  saveHistory(h); renderHistory();
}
$('#clearHistoryBtn').addEventListener('click', () => {
  if (!loadHistory().length) { setStatus('History is already empty.', 'info'); return; }
  if (!confirm('Clear all download history?')) return;
  saveHistory([]); renderHistory(); setStatus('History cleared.', 'ok');
});

function renderQueue() {
  queueSection.classList.toggle('hidden', !queue.length);
  queueCount.textContent = queue.length ? queue.length + (queue.length === 1 ? ' song' : ' songs') : '';
  queueEl.innerHTML = queue.map((q, i) => {
    const s = q.song;
    return `<article class="song">
      ${s.cover ? `<img class="cover" src="${esc(s.cover)}" alt="Cover art for ${esc(s.title)}" loading="lazy">` : '<div class="cover-fallback" aria-hidden="true">♪</div>'}
      <div class="song-body">
        <div class="song-title">${esc(s.title)}</div>
        <div class="song-meta">${esc(s.artist)}${s.durationFormatted ? ' · ' + esc(s.durationFormatted) : ''}${s.model ? ' · ' + esc(s.model) : ''}</div>
        ${s.tags ? `<div class="song-tags">${esc(s.tags)}</div>` : ''}
        <div class="player">
          ${q.audioUrl
            ? `<audio controls preload="metadata" src="${esc(q.audioUrl)}"></audio><div class="song-note">Preview: the downloaded MP3 — tap play to listen to the file you just saved.</div>`
            : s.previewUrl
            ? `<audio controls preload="metadata" src="${esc(s.previewUrl)}"></audio><div class="song-note">Preview: Suno's protected stream. It usually will not play here — download the MP3 below and the player will use that file instead.</div>`
            : `<div class="song-note">No preview stream was returned for this song. Download the MP3 below and the player will use that file.</div>`}
        </div>
        <div class="song-actions">
          <button class="btn primary small" data-act="download" data-i="${i}" ${q.downloading ? 'disabled' : ''}>${q.downloading ? 'Downloading…' : 'Download MP3'}</button>
          <button class="btn ghost small" data-act="remove" data-i="${i}">Remove</button>
        </div>
        ${q.note ? `<div class="song-note ${q.noteKind === 'error' ? 'error' : ''}">${esc(q.note)}</div>` : ''}
        ${q.progress != null ? `<div class="progress"><div class="bar" style="width:${q.progress}%"></div></div>` : ''}
      </div>
    </article>`;
  }).join('');
}

async function resolveUrl(raw, { quiet = false } = {}) {
  const value = (raw || '').trim();
  if (!value) { setStatus('Paste a Suno link first.', 'error'); return null; }
  if (!/suno\.com|^\s*[0-9a-f]{8}-/i.test(value)) { setStatus('Only suno.com links are supported.', 'error'); return null; }
  if (!quiet) { setStatus('Resolving link…', 'info'); setProgress(15); }
  try {
    const r = await fetch('/api/resolve?url=' + encodeURIComponent(value));
    const data = await r.json();
    setProgress(null);
    if (!r.ok || !data.ok) { setStatus(data.error || 'Could not resolve that link.', 'error'); return null; }
    const s = data.song;
    if (queue.some(q => q.song.id === s.id)) { setStatus(`“${s.title}” is already in the queue.`, 'info'); return s; }
    queue.unshift({ song: s, note: '', noteKind: '', downloading: false, progress: null });
    renderQueue();
    setStatus(`Found “${s.title}” by ${s.artist}${s.durationFormatted ? ' · ' + s.durationFormatted : ''}.`, 'ok');
    return s;
  } catch (e) {
    setProgress(null);
    setStatus('Network error — could not reach the server. Check your connection and try again.', 'error');
    return null;
  }
}

// Auto-detect immediately after paste / typing a complete link
let debounce = null;
urlInput.addEventListener('input', () => {
  clearTimeout(debounce);
  const v = urlInput.value.trim();
  if (/suno\.com\/(song|hook|s)\//i.test(v) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
    debounce = setTimeout(() => resolveUrl(v), 500);
  }
});
urlInput.addEventListener('paste', () => setTimeout(() => { if (urlInput.value.trim()) resolveUrl(urlInput.value.trim()); }, 50));
$('#pasteBtn').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) { setStatus('Clipboard is empty — copy a Suno link first, then tap Paste.', 'error'); return; }
    urlInput.value = text.trim();
    resolveUrl(text.trim());
  } catch {
    urlInput.focus();
    setStatus('Your browser blocked clipboard access. Long-press the field and choose Paste, then the link is detected automatically.', 'error');
  }
});
$('#resolveBtn').addEventListener('click', () => resolveUrl(urlInput.value));

queueEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const i = Number(btn.dataset.i);
  const q = queue[i];
  if (!q) return;
  if (btn.dataset.act === 'remove') { if (q.audioUrl) { try { URL.revokeObjectURL(q.audioUrl); } catch {} } queue.splice(i, 1); renderQueue(); return; }
  if (btn.dataset.act === 'download') await downloadSong(i);
});

async function downloadSong(i) {
  const q = queue[i];
  if (!q || q.downloading) return;
  const s = q.song;
  if (!$('#ownCheck').checked) {
    q.note = 'Tick “I own this song or have permission to download it” above before downloading.';
    q.noteKind = 'error'; renderQueue(); return;
  }
  q.downloading = true; q.progress = 5; q.note = 'Getting the MP3 — this can take up to a minute…'; q.noteKind = ''; renderQueue();
  // The server can take 30–90s while it retries the download source;
  // a dropped connection (e.g. through a tunnel) is retried once here.
  for (let attempt = 0; attempt < 2; attempt++) {
  try {
    const r = await fetch('/api/download', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: s.id, title: s.title, ownershipConfirmed: true })
    });
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (r.ok && ct.includes('audio/mpeg')) { q.downloading = false; q.progress = null; await saveMp3Response(i, r); return; }
    const data = await r.json().catch(() => ({}));
    q.note = data.error || `Download failed (HTTP ${r.status}). No file was created.`;
    q.noteKind = 'error'; q.downloading = false; q.progress = null; renderQueue();
    setStatus('Download failed — see the message on the song card.', 'error');
    return;
  } catch (e) {
    if (attempt === 0) { q.note = 'Connection dropped — retrying the download…'; q.noteKind = ''; renderQueue(); await new Promise(res => setTimeout(res, 3000)); continue; }
    q.note = 'Network error during download. Check your connection and try again.'; q.noteKind = 'error';
    q.downloading = false; q.progress = null; renderQueue();
  }
  }
}

// Shared streaming save: validates content-type + MP3 magic bytes, shows
// real progress, saves with the original title as filename.
async function saveMp3Response(i, r) {
  const q = queue[i]; const s = q.song;
  const ct = (r.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('audio/mpeg')) throw new Error('Server returned ' + ct + ' instead of audio/mpeg — refusing to save it as MP3.');
  const total = Number(r.headers.get('content-length') || 0);
  const reader = r.body.getReader();
  const chunks = []; let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); received += value.length;
    if (total) { q.progress = Math.round(received / total * 100); renderQueue(); }
  }
  const blob = new Blob(chunks, { type: 'audio/mpeg' });
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const isMp3 = (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  if (!isMp3 || blob.size < 1000) throw new Error('Downloaded file is not a valid MP3 (failed magic-byte check). Nothing was saved.');
  const filename = s.title.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) + '.mp3';
  // Keep one object URL for both the download and the player: the preview
  // player now plays the downloaded MP3 itself, not Suno's gated stream.
  if (q.audioUrl) { try { URL.revokeObjectURL(q.audioUrl); } catch {} }
  const url = URL.createObjectURL(blob);
  q.audioUrl = url;
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  addHistory(s, blob.size);
  q.note = `Saved “${filename}” (${(blob.size / 1048576).toFixed(1)} MB) to your Downloads folder. You can play it in the player above.`;
  q.noteKind = ''; q.downloading = false; q.progress = null; renderQueue();
  setStatus(`Downloaded “${s.title}” as MP3.`, 'ok');
}

$('#testToneBtn').addEventListener('click', async () => {
  try {
    const r = await fetch('/api/test-tone');
    if (!r.ok) throw new Error('Test failed (HTTP ' + r.status + ')');
    const blob = await r.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'test-tone.mp3';
    document.body.appendChild(a); a.click(); a.remove();
    setStatus('Download plumbing works — a real 3-second MP3 tone was saved. This is a test file, not Suno audio.', 'ok');
  } catch (e) { setStatus(e.message, 'error'); }
});
$('#convertBtn').addEventListener('click', async () => {
  const f = $('#convertFile').files[0];
  if (!f) { $('#convertStatus').textContent = 'Choose an audio file first.'; return; }
  $('#convertStatus').textContent = 'Converting ' + f.name + ' to MP3…';
  try {
    const r = await fetch('/api/convert-upload', { method: 'POST', headers: { 'X-Filename': f.name }, body: f });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Conversion failed (HTTP ' + r.status + ')'); }
    const blob = await r.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = f.name.replace(/\.[^.]+$/, '') + '.mp3';
    document.body.appendChild(a); a.click(); a.remove();
    $('#convertStatus').textContent = 'Converted and saved as MP3.';
  } catch (e) { $('#convertStatus').textContent = e.message; }
});

// PWA install — the button is always visible. If Chrome offers the install
// prompt, use it; otherwise tell the user the manual route, because
// in-app browsers (including this chat's browser) never show the prompt.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; });
$('#installBtn').addEventListener('click', async () => {
  if (deferredPrompt) {
    deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; return;
  }
  setStatus('To install: open this site in Chrome, tap ⋮ → “Add to Home screen” (or “Install app”). In an in-app browser the install prompt is not available — open the link in Chrome instead.', 'info');
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

renderHistory();
