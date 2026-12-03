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
const CapHttp = CapPlugins.CapacitorHttp || null;
// Native HTTP via CapacitorHttp — runs natively, so the WebView's CORS rules
// do not apply (yadown and Suno do not send Access-Control-Allow-Origin, so a
// plain WebView fetch to them is blocked). CapacitorHttp must be enabled in
// capacitor.config.json (plugins.CapacitorHttp.enabled). Binary responses come
// back base64-encoded; JSON responses come back already parsed.
function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
async function nativeHttp(url, { method = 'GET', headers = {}, data = undefined, responseType = undefined, timeout = 30000 } = {}) {
  if (!CapHttp) throw new Error('CapacitorHttp is not available');
  const opts = { url, method, headers, connectTimeout: timeout, readTimeout: timeout };
  if (data !== undefined) opts.data = data;
  if (responseType) opts.responseType = responseType;
  const res = await CapHttp.request(opts);
  const status = res.status;
  const payload = res.data;
  const bytes = (responseType === 'arraybuffer' || responseType === 'blob') && typeof payload === 'string'
    ? base64ToBytes(payload) : null;
  return {
    ok: status >= 200 && status < 300, status, url: res.url || url,
    data: payload,
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload ?? '')),
    json: async () => (typeof payload === 'object' && payload !== null ? payload : JSON.parse(payload || '{}')),
    bytes: () => bytes
  };
}
// The MP3 file itself is never pulled into JS. Earlier attempts did that
// (CapacitorHttp arraybuffer, then Filesystem downloadFile + readFileInChunks)
// and the download still failed on the phone: a multi-MB file has to cross
// the JS bridge as base64, and Android drops bridge messages near the ~1 MB
// Binder limit. The native Mp3Saver plugin now downloads the file straight
// to disk, validates it, and publishes it to Downloads in one call — only a
// small JSON result comes back to JS. See downloadAndSaveNative below.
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
      const r = await nativeHttp(u.href, { headers: { 'User-Agent': UA_NATIVE, Accept: 'text/html' }, timeout: 15000 });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const finalUrl = r.url || u.href;
      const fm = finalUrl.match(UUID_RE);
      if (fm) return { id: fm[0].toLowerCase(), canonicalUrl: finalUrl };
      // A valid short link redirects to /song/<uuid>. If we landed anywhere
      // else (e.g. the homepage for an unknown code), do NOT scan the page
      // for a UUID — that page is a feed and the first UUID in it would be
      // some other song entirely. Report it instead.
      return { error: 'That short link did not resolve to a song on Suno. Open it in your browser and copy the full suno.com/song/… address it lands on.' };
    } catch (e) { return { error: 'Could not follow that short link (network error). Check your connection and try again.' }; }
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
    const r = await nativeHttp(`https://studio-api.prod.suno.com/api/clip/${id}`,
      { headers: { 'User-Agent': UA_NATIVE, Accept: 'application/json' }, timeout: 15000 });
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
      const r = await nativeHttp(canonicalUrl, { headers: { 'User-Agent': UA_NATIVE, Accept: 'text/html' }, timeout: 15000 });
      if (!r.ok) return { ok: false, error: 'Could not reach Suno (network error). Check your connection and try again.' };
      const html = await r.text();
      const og = parseOg(html);
      const title = og.title || (og.pageTitle ? og.pageTitle.split(' by ')[0] : null);
      if (!title) return { ok: false, error: 'Suno did not return song data for that link. Try again in a moment.' };
      const artist = og.pageTitle && og.pageTitle.includes(' by ') ? og.pageTitle.split(' by ')[1].split(' | ')[0] : 'Unknown artist';
      return { ok: true, clip: null, song: { id, title, artist, handle: null, duration: null, durationFormatted: null, cover: og.image || null, coverSmall: og.image || null, tags: null, model: null, createdAt: null, isPublic: null, playCount: null, canonicalUrl, sunoUrl: canonicalUrl, videoUrl: null, mediaUrls: [], previewUrl: null, previewContentType: null } };
    } catch (e2) { return { ok: false, error: 'Could not reach Suno (network error). Check your connection and try again.' }; }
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
      const r = await nativeHttp(YADOWN + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA_NATIVE, Origin: YADOWN, Referer: YADOWN + '/en/' },
        data: body, timeout: 120000
      });
      if (!r.ok) { if (i < 3) await nativeSleep(3000); continue; }
      return { ok: true, json: await r.json() };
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
// Native download + save: one plugin call downloads the MP3 straight to
// disk, validates it (MP3 magic bytes + size), reads its duration, and
// publishes it to Downloads. Returns {ok:true} on success, or {ok:false,
// reason} with the plugin's own specific error (HTTP status included).
// The filename keeps the original title — only characters Android forbids
// in a filename are stripped, so Burmese and other Unicode titles survive.
async function downloadAndSaveNative(i, url) {
  const q = queue[i]; const s = q.song;
  const filename = s.title.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) + '.mp3';
  const saver = CapPlugins.Mp3Saver;
  if (!saver || !saver.downloadMp3) return { ok: false, reason: 'The app is missing its file-saving plugin. Nothing was saved.' };
  try {
    const r = await saver.downloadMp3({ url, fileName: filename, userAgent: UA_NATIVE,
      // The native plugin fetches this cover and embeds it into the MP3
      // as an ID3v2.3 APIC (Front Cover) frame, so Telegram and music
      // players show the artwork. Title/artist are the fallback if the
      // MP3's own tag has none.
      coverUrl: s.cover || null, title: s.title || null, artist: s.artist || null });
    const bytes = r && r.bytes ? r.bytes : 0;
    // Preview player uses the downloaded MP3 itself. The plugin keeps a
    // cached copy; convertFileSrc serves it to the player as a local URL,
    // so the player shows the real duration and supports seeking.
    if (q.audioUrl && q.audioUrl.startsWith('blob:')) { try { URL.revokeObjectURL(q.audioUrl); } catch {} }
    if (r && r.cachePath && window.Capacitor && window.Capacitor.convertFileSrc) {
      q.audioUrl = window.Capacitor.convertFileSrc(r.cachePath);
    }
    const dur = r && r.durationMs ? r.durationMs / 1000 : null;
    if (dur && dur > 0) { q.song.duration = dur; q.song.durationFormatted = fmtDuration(dur); }
    addHistory(s, bytes);
    const coverNote = r && r.coverEmbedded ? ' Cover artwork embedded.' : '';
    q.note = `Saved “${filename}” (${(bytes / 1048576).toFixed(1)} MB) to your Downloads folder. You can play it in the player above.${coverNote}`;
    q.noteKind = ''; q.downloading = false; q.progress = null; renderQueue();
    setStatus(`Downloaded “${s.title}” as MP3.`, 'ok');
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e && e.message ? e.message : String(e) };
  }
}
// Native download: yadown first (same as the server), then Suno-direct MP3
// files only — no ffmpeg in the app, so MP4/M4A candidates are skipped.
async function downloadSongNative(i) {
  const q = queue[i]; if (!q) return;
  const s = q.song;
  q.downloading = true; q.progress = 5; q.note = 'Getting the MP3 — this can take up to a minute…'; q.noteKind = ''; renderQueue();
  // Every step records its real outcome, so a failure shows exactly what
  // was tried and where it stopped instead of a generic message.
  const steps = [];
  const fail = (msg) => {
    q.note = msg + (steps.length ? ' (' + steps.join(' · ') + ')' : '');
    q.noteKind = 'error'; q.downloading = false; q.progress = null; renderQueue();
    setStatus('Download failed — see the message on the song card.', 'error');
  };
  // Detect a missing file-saving plugin ONCE, before any download attempt,
  // instead of repeating the same error for every fallback.
  const saver = CapPlugins.Mp3Saver;
  if (!saver || !saver.downloadMp3) {
    fail('Download failed — the app’s file-saving plugin is not available in this build. No file was created.');
    return;
  }
  const pageUrl = s.canonicalUrl || `https://suno.com/song/${s.id}`;
  const res = await yadownPostNative('/api/resolve', { url: pageUrl });
  if (res.ok && res.json.canConvert !== false) {
    steps.push('yadown: song found');
    for (let round = 0; round < 2; round++) {
      const prep = await yadownPostNative('/api/prepare', { url: pageUrl, format: 'mp3' });
      if (!prep.ok) { steps.push('prepare: HTTP ' + prep.status); break; }
      const token = prep.json && prep.json.token;
      if (!token) { steps.push('prepare: no token'); break; }
      q.progress = 45; q.note = 'Converting the song to MP3…'; renderQueue();
      let saved = null;
      for (let a = 0; a < 5; a++) {
        saved = await downloadAndSaveNative(i, `${YADOWN}/api/file/${token}`);
        if (saved.ok) return;
        steps.push('file: ' + saved.reason);
        if (a < 4) await nativeSleep(4000);
      }
      if (saved && saved.reason && saved.reason.startsWith('Mp3Saver: the downloaded file is not an MP3')) break;
      continue; // re-prepare once, token may have expired
    }
  } else {
    steps.push('yadown resolve: ' + (res.ok ? 'not convertible' : 'HTTP ' + res.status));
  }
  const candidates = [];
  for (const m of (s.mediaUrls || [])) if (m && m.contentType === 'mp3' && m.url) candidates.push(m.url);
  candidates.push(`https://cdn1.suno.ai/${s.id}.mp3`);
  for (const url of [...new Set(candidates)]) {
    const saved = await downloadAndSaveNative(i, url);
    if (saved.ok) return;
    steps.push('suno direct: ' + saved.reason);
  }
  fail('Download failed — this song could not be downloaded. No file was created.');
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
  if (btn.dataset.act === 'remove') { if (q.audioUrl && q.audioUrl.startsWith('blob:')) { try { URL.revokeObjectURL(q.audioUrl); } catch {} } queue.splice(i, 1); renderQueue(); return; }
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
  if (q.audioUrl && q.audioUrl.startsWith('blob:')) { try { URL.revokeObjectURL(q.audioUrl); } catch {} }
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
  const installBtn = $('#installBtn'); if (installBtn) installBtn.remove();
  const toneBtn = $('#testToneBtn'); if (toneBtn && toneBtn.closest('.row')) toneBtn.closest('.row').style.display = 'none';
  const convertBtn = $('#convertBtn'); if (convertBtn && convertBtn.closest('section')) convertBtn.closest('section').style.display = 'none';
}

renderHistory();
