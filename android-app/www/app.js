'use strict';
/* Suno MP3 Downloader — frontend. No mock data: every song card comes from
   GET /api/resolve, every download from POST /api/download.
   Account-free: no login, no token, no redirect to Suno.
   ---- Standalone Android build (Capacitor) ----
   The web app talks to its Node server (/api/resolve, /api/download).
   Inside the APK there is no server: the same steps run natively here.
   Capacitor's native HTTP layer makes the requests, so the browser's CORS
   rules do not apply; the MP3 is saved to Downloads via a small native
   MediaStore plugin (Mp3Saver). Same endpoints, same retries, same MP3
   validation as server.js — no account, no login, no key. */
const IS_NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const CapPlugins = window.Capacitor ? window.Capacitor.Plugins : {};
const UA_NATIVE = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const YADOWN = 'https://www.yadown.ru';
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const nativeSleep = (ms) => new Promise(r => setTimeout(r, ms));
function fmtDuration(sec) {
  if (sec == null || isNaN(sec)) return null;
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
async function fetchWithTimeout(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal, redirect: 'follow' }); }
  finally { clearTimeout(t); }
}
function parseOg(html) {
  const out = {};
  const get = (prop) => {
    const m = html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'))
      || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${prop}["']`, 'i'));
    return m ? m[1] : null;
  };
  out.title = get('og:title');
  out.image = get('og:image');
  const tm = html.match(/<title>([^<]+)<\/title>/i);
  out.pageTitle = tm ? tm[1].replace(/&amp;/g, '&') : null;
  return out;
}
// Port of server.js extractId: UUID, /song/<uuid>, /hook/<uuid>, /s/<code>.
async function extractIdNative(raw) {
  const input = String(raw || '').trim();
  if (!input) return { error: 'Paste a Suno link first.' };
  const rawUuid = input.match(new RegExp(`^${UUID_RE.source}$`, 'i'));
  if (rawUuid) return { id: rawUuid[0].toLowerCase() };
  let u;
  try { u = new URL(input.startsWith('http') ? input : 'https://' + input); }
  catch { return { error: 'That does not look like a link. Copy the link from Suno (Share → Copy Link) and paste it here.' }; }
  const host = u.hostname.replace(/^www\./, '');
  if (host !== 'suno.com' && host !== 'suno.ai') return { error: 'Only suno.com links are supported. This link is for ' + host + '.' };
  const m = u.pathname.match(new RegExp(`^/(?:song|hook)/(${UUID_RE.source})`, 'i'));
  if (m) return { id: m[1].toLowerCase() };
  const s = u.pathname.match(/^\/s\/([A-Za-z0-9_-]+)/);
  if (s) {
    try {
      const r = await fetchWithTimeout(u.href, { headers: { 'User-Agent': UA_NATIVE, Accept: 'text/html' } }, 15000);
      const finalUrl = r.url || u.href;
      const fm = finalUrl.match(UUID_RE);
      if (fm) return { id: fm[0].toLowerCase(), canonicalUrl: finalUrl };
      const html = await r.text();
      const hm = html.match(UUID_RE);
      if (hm) return { id: hm[0].toLowerCase(), canonicalUrl: finalUrl };
      return { error: 'That short link did not resolve to a song on Suno. Open it in your browser and copy the full suno.com/song/… address it lands on.' };
    } catch (e) { return { error: 'Could not follow that short link (' + (e.name === 'AbortError' ? 'timed out' : 'network error') + '). Check your connection and try again.' }; }
  }
  if (u.pathname.startsWith('/playlist/') || u.pathname.startsWith('/@')) return { error: 'That is a playlist / profile link, not a single song. Open one song on Suno and copy its suno.com/song/… link.' };
  return { error: 'Could not find a song ID in that link. It should look like suno.com/song/9f84e7c7-bb9b-4646-b9a6-9b06f37470f5 or suno.com/s/…' };
}
// Port of server.js resolveSong: Suno clip API first, OG tags as fallback.
async function resolveSongNative(raw) {
  const ex = await extractIdNative(raw);
  if (ex.error) return { ok: false, error: ex.error };
  const id = ex.id;
  const canonicalUrl = ex.canonicalUrl || `https://suno.com/song/${id}`;
  try {
    const r = await fetchWithTimeout(`https://studio-api.prod.suno.com/api/clip/${id}`,
      { headers: { 'User-Agent': UA_NATIVE, Accept: 'application/json' } }, 15000);
    if (r.status === 404) return { ok: false, error: 'Suno could not find that song. It may be private, deleted, or still generating.' };
    if (!r.ok) return { ok: false, error: `Suno returned HTTP ${r.status} for this song. Try again in a moment.` };
    const clip = await r.json();
    if (!clip || clip.error || !clip.title) return { ok: false, error: 'Suno returned no song data for that link.' };
    const media = Array.isArray(clip.media_urls) ? clip.media_urls : [];
    return {
      ok: true, clip,
      song: {
        id, title: clip.title, artist: clip.display_name || clip.handle || 'Unknown artist', handle: clip.handle || null,
        duration: clip.metadata && typeof clip.metadata.duration === 'number' ? clip.metadata.duration : null,
        durationFormatted: fmtDuration(clip.metadata && clip.metadata.duration),
        cover: clip.image_large_url || clip.image_url || null, coverSmall: clip.image_url || null,
        tags: clip.display_tags || (clip.metadata && clip.metadata.tags ? String(clip.metadata.tags).slice(0, 200) : null),
        model: clip.model_name || clip.major_model_version || null, createdAt: clip.created_at || null,
        isPublic: clip.is_public === true, playCount: typeof clip.play_count === 'number' ? clip.play_count : null,
        canonicalUrl, sunoUrl: canonicalUrl,
        videoUrl: clip.video_url || null,
        mediaUrls: media.map(x => ({ url: x.url, contentType: x.content_type || null })),
        previewUrl: media[0] ? media[0].url : null, previewContentType: media[0] ? media[0].content_type : null
      }
    };
  } catch (e) {
    try {
      const r = await fetchWithTimeout(canonicalUrl, { headers: { 'User-Agent': UA_NATIVE, Accept: 'text/html' } }, 15000);
      if (!r.ok) return { ok: false, error: 'Could not reach Suno (' + (e.name === 'AbortError' ? 'timed out' : 'network error') + '). Check your connection and try again.' };
      const html = await r.text();
      const og = parseOg(html);
      const title = og.title || (og.pageTitle ? og.pageTitle.split(' by ')[0] : null);
      if (!title) return { ok: false, error: 'Suno did not return song data for that link. Try again in a moment.' };
      const artist = og.pageTitle && og.pageTitle.includes(' by ') ? og.pageTitle.split(' by ')[1].split(' | ')[0] : 'Unknown artist';
      return { ok: true, clip: null, song: { id, title, artist, handle: null, duration: null, durationFormatted: null, cover: og.image || null, coverSmall: og.image || null, tags: null, model: null, createdAt: null, isPublic: null, playCount: null, canonicalUrl, sunoUrl: canonicalUrl, videoUrl: null, mediaUrls: [], previewUrl: null, previewContentType: null } };
    } catch (e2) { return { ok: false, error: 'Could not reach Suno (' + (e2.name === 'AbortError' ? 'timed out' : 'network error') + '). Check your connection and try again.' }; }
  }
}
// Port of server.js probeMp3DurationBuffer: pure-JS MP3 duration, no ffmpeg.
// Verified 2026-12-03 against ffprobe on the real downloads (within 0.06s).
function probeMp3DurationBuffer(buf) {
  const BR = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const SR = [44100, 48000, 32000, 0];
  let off = 0;
  if (buf.length > 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    off = 10 + (((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f));
  }
  let frames = 0, sr = 0;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) { off++; continue; }
    const b1 = buf[off + 1], b2 = buf[off + 2];
    if (((b1 >> 3) & 0x3) !== 3 || ((b1 >> 1) & 0x3) !== 1) { off++; continue; }
    const br = BR[(b2 >> 4) & 0xf], s = SR[(b2 >> 2) & 0x3], pad = (b2 >> 1) & 0x1;
    if (!br || !s) { off++; continue; }
    if (!sr) sr = s;
    const len = Math.floor(144 * br * 1000 / s) + pad;
    if (len <= 0) break;
    frames++; off += len;
  }
  return (frames && sr) ? frames * 1152 / sr : null;
}
// Port of server.js yadownPost: same endpoints, 4 tries, 3s between failures.
async function yadownPostNative(path, body) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetchWithTimeout(YADOWN + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA_NATIVE, Origin: YADOWN, Referer: YADOWN + '/en/' },
        body: JSON.stringify(body)
      }, 120000);
      const text = await r.text();
      if (!r.ok) { if (i < 3) await nativeSleep(3000); continue; }
      return { ok: true, json: JSON.parse(text) };
    } catch (e) { if (i < 3) await nativeSleep(3000); }
  }
  return { ok: false };
}
function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
// Native save: validate (magic bytes + size + duration), stage in the app
// cache in 768 KiB base64 chunks, then publish to Downloads via Mp3Saver.
async function saveMp3Native(i, bytes) {
  const q = queue[i]; const s = q.song;
  if (!bytes || bytes.length < 1000) return { ok: false, reason: 'Downloaded file is too small to be an MP3.' };
  const head = bytes.slice(0, 4);
  const isMp3 = (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  if (!isMp3) return { ok: false, reason: 'Downloaded file is not a valid MP3 (failed magic-byte check). Nothing was saved.' };
  const dur = probeMp3DurationBuffer(bytes);
  if (!dur || dur <= 0) return { ok: false, reason: 'MP3 bytes present but no playable duration was found. Nothing was saved.' };
  const filename = s.title.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) + '.mp3';
  try {
    const fs = CapPlugins.Filesystem;
    const saver = CapPlugins.Mp3Saver;
    if (!fs || !saver) return { ok: false, reason: 'The app is missing its file-saving plugin. Nothing was saved.' };
    const CHUNK = 768 * 1024; // multiple of 3, so base64 stays valid per chunk
    for (let off = 0; off < bytes.length; off += CHUNK) {
      const part = bytes.slice(off, off + CHUNK);
      const b64 = arrayBufferToBase64(part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength));
      if (off === 0) await fs.writeFile({ path: 'suno-download.mp3', directory: 'CACHE', data: b64 });
      else await fs.appendFile({ path: 'suno-download.mp3', directory: 'CACHE', data: b64 });
      q.progress = 80 + Math.round(off / bytes.length * 15); renderQueue();
    }
    const uri = await fs.getUri({ path: 'suno-download.mp3', directory: 'CACHE' });
    await saver.saveMp3({ sourceUri: uri.uri, fileName: filename });
    try { await fs.deleteFile({ path: 'suno-download.mp3', directory: 'CACHE' }); } catch {}
    // Preview player uses the downloaded MP3 itself (same as the web app).
    if (q.audioUrl) { try { URL.revokeObjectURL(q.audioUrl); } catch {} }
    q.audioUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
    q.song.duration = dur; q.song.durationFormatted = fmtDuration(dur);
    addHistory(s, bytes.length);
    q.note = `Saved “${filename}” (${(bytes.length / 1048576).toFixed(1)} MB) to your Downloads folder. You can play it in the player above.`;
    q.noteKind = ''; q.downloading = false; q.progress = null; renderQueue();
    setStatus(`Downloaded “${s.title}” as MP3.`, 'ok');
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'Could not save the MP3 to this phone: ' + (e && e.message ? e.message : String(e)) };
  }
}
// Native download: yadown first (same as the server), then Suno-direct MP3
// files only — no ffmpeg in the app, so MP4/M4A candidates are skipped.
async function downloadSongNative(i) {
  const q = queue[i]; if (!q) return;
  const s = q.song;
  q.downloading = true; q.progress = 5; q.note = 'Getting the MP3 — this can take up to a minute…'; q.noteKind = ''; renderQueue();
  const fail = (msg) => { q.note = msg; q.noteKind = 'error'; q.downloading = false; q.progress = null; renderQueue(); setStatus('Download failed — see the message on the song card.', 'error'); };
  const pageUrl = s.canonicalUrl || `https://suno.com/song/${s.id}`;
  const res = await yadownPostNative('/api/resolve', { url: pageUrl });
  if (res.ok && res.json.canConvert !== false) {
    for (let round = 0; round < 2; round++) {
      const prep = await yadownPostNative('/api/prepare', { url: pageUrl, format: 'mp3' });
      if (!prep.ok) break;
      const token = prep.json && prep.json.token;
      if (!token) break;
      q.progress = 45; q.note = 'Converting the song to MP3…'; renderQueue();
      let bytes = null;
      for (let a = 0; a < 5; a++) {
        try {
          const r = await fetchWithTimeout(`${YADOWN}/api/file/${token}`, { headers: { 'User-Agent': UA_NATIVE } }, 180000);
          if (!r.ok) { if (a < 4) await nativeSleep(4000); continue; }
          bytes = new Uint8Array(await r.arrayBuffer());
          break;
        } catch (e) { if (a < 4) await nativeSleep(4000); }
      }
      if (!bytes) continue; // re-prepare once, token may have expired
      q.progress = 75; renderQueue();
      const saved = await saveMp3Native(i, bytes);
      if (saved.ok) return;
      if (saved.reason && saved.reason.startsWith('Could not save')) { fail(saved.reason); return; }
      break; // file failed validation — try the Suno-direct MP3s below
    }
  }
  const candidates = [];
  for (const m of (s.mediaUrls || [])) if (m && m.contentType === 'mp3' && m.url) candidates.push(m.url);
  candidates.push(`https://cdn1.suno.ai/${s.id}.mp3`);
  for (const url of [...new Set(candidates)]) {
    try {
      const r = await fetchWithTimeout(url, { headers: { 'User-Agent': UA_NATIVE } }, 60000);
      if (!r.ok) continue;
      const bytes = new Uint8Array(await r.arrayBuffer());
      const saved = await saveMp3Native(i, bytes);
      if (saved.ok) return;
      if (saved.reason && saved.reason.startsWith('Could not save')) { fail(saved.reason); return; }
    } catch (e) { /* try the next candidate */ }
  }
  fail('Download failed — this song could not be downloaded without signing in to Suno. No file was created.');
}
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

function addToQueue(s) {
  if (queue.some(q => q.song.id === s.id)) { setStatus(`“${s.title}” is already in the queue.`, 'info'); return s; }
  queue.unshift({ song: s, note: '', noteKind: '', downloading: false, progress: null });
  renderQueue();
  setStatus(`Found “${s.title}” by ${s.artist}${s.durationFormatted ? ' · ' + s.durationFormatted : ''}.`, 'ok');
  return s;
}

async function resolveUrl(raw, { quiet = false } = {}) {
  const value = (raw || '').trim();
  if (!value) { setStatus('Paste a Suno link first.', 'error'); return null; }
  if (!/suno\.com|^\s*[0-9a-f]{8}-/i.test(value)) { setStatus('Only suno.com links are supported.', 'error'); return null; }
  if (IS_NATIVE) {
    if (!quiet) { setStatus('Resolving link…', 'info'); setProgress(15); }
    const res = await resolveSongNative(value);
    setProgress(null);
    if (!res.ok) { setStatus(res.error || 'Could not resolve that link.', 'error'); return null; }
    return addToQueue(res.song);
  }
  if (!quiet) { setStatus('Resolving link…', 'info'); setProgress(15); }
  try {
    const r = await fetch('/api/resolve?url=' + encodeURIComponent(value));
    const data = await r.json();
    setProgress(null);
    if (!r.ok || !data.ok) { setStatus(data.error || 'Could not resolve that link.', 'error'); return null; }
    return addToQueue(data.song);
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
  if (IS_NATIVE) { await downloadSongNative(i); return; }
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
if (!IS_NATIVE && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Standalone app: hide the web-only controls (PWA install, server test tone,
// server file conversion — the app has no server to run them on).
if (IS_NATIVE) {
  document.body.classList.add('native-app');
  const installBtn = $('#installBtn'); if (installBtn) installBtn.style.display = 'none';
  const toneBtn = $('#testToneBtn'); if (toneBtn && toneBtn.closest('.row')) toneBtn.closest('.row').style.display = 'none';
  const convertBtn = $('#convertBtn'); if (convertBtn && convertBtn.closest('section')) convertBtn.closest('section').style.display = 'none';
}

renderHistory();
