/**
 * Suno MP3 Downloader — backend v3, ACCOUNT-FREE (Node 18+, zero dependencies)
 *
 * No Suno account, no login, no API key, no MCP token, no cookies,
 * no manual authentication. Only a public Suno song URL is required.
 *
 * WORKING METHOD (verified 2026-12-03, see TESTING.md):
 *  yadown.ru / GetStreamSound — a free public downloader site, no
 *  sign-up, no key. Its own web page uses a public JSON API, which
 *  this backend calls the same way a browser would:
 *    POST https://www.yadown.ru/api/resolve  {url: song page}
 *    POST https://www.yadown.ru/api/prepare  {url, format: "mp3"}
 *    GET  https://www.yadown.ru/api/file/<token>
 *  It returns a real MP3 (320 kbps, ID3, duration matching Suno's
 *  metadata exactly) for every song tested (5/5). Per the site's own
 *  explanation, it works from the lyric video Suno shares publicly
 *  for a song, and converts its soundtrack to MP3. This is NOT
 *  Suno's official download and NOT Suno-authorized — Suno's own
 *  terms exclude stream ripping, and its official download is the
 *  signed-in ⋯ → Download → MP3 menu. Use only for songs you own
 *  or have permission to download, for personal use.
 *  yadown's server drops connections sometimes (~1 in 3 calls in
 *  testing), so every step retries up to 3 times.
 *
 * FALLBACK — Suno-direct account-free methods, tried if yadown fails:
 *  1. media_urls entry with content_type "mp3" from Suno's public clip
 *     endpoint (https://studio-api.prod.suno.com/api/clip/<id>, no auth).
 *  2. https://cdn1.suno.ai/<id>.mp3
 *  3. The clip's video_url, or https://cdn1.suno.ai/<id>.mp4 — an MP4
 *     carrying the same audio; ffmpeg extracts the audio to MP3.
 *  4. The public preview stream, media_urls m4a-opus on CloudFront.
 *     Only accepted if ffprobe can actually decode it.
 *  Tested 2026-12-03: all of these are 403 / unplayable from this
 *  server, so they are a fallback, not the path that works.
 *
 * Every candidate is validated before anything is sent as ".mp3":
 * HTTP status, content-type, size, magic bytes (ID3 / MP3 sync /
 * RIFF WAV / ftyp), and ffprobe duration > 0. HTML / XML / error
 * pages are rejected. If no candidate validates, the endpoint
 * returns 422 NO_ACCOUNT_FREE_AUDIO with the full attempt log —
 * a clear error, never a fake file, and never a redirect to Suno.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const os = require('os');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const YADOWN = 'https://www.yadown.ru'; // free public downloader, no account/key; see header comment
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const ALLOWED_HOSTS = new Set(['cdn1.suno.ai', 'cdn2.suno.ai', 'd2lwuy8qc234o3.cloudfront.net', 'studio-api.prod.suno.com', 'suno.com']);

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}
function sanitizeFilename(title) {
  const base = (title || 'suno-song').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'suno-song';
  return base;
}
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
async function extractId(raw) {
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
      const r = await fetchWithTimeout(u.href, { headers: { 'User-Agent': UA, Accept: 'text/html' } }, 15000);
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

async function resolveSong(raw) {
  const ex = await extractId(raw);
  if (ex.error) return { ok: false, status: 400, error: ex.error };
  const id = ex.id;
  const canonicalUrl = ex.canonicalUrl || `https://suno.com/song/${id}`;
  try {
    const r = await fetchWithTimeout(`https://studio-api.prod.suno.com/api/clip/${id}`,
      { headers: { 'User-Agent': UA, Accept: 'application/json' } }, 15000);
    if (r.status === 404) return { ok: false, status: 404, error: 'Suno could not find that song. It may be private, deleted, or still generating.' };
    if (!r.ok) return { ok: false, status: 502, error: `Suno returned HTTP ${r.status} for this song. Try again in a moment.` };
    const clip = await r.json();
    if (!clip || clip.error || !clip.title) return { ok: false, status: 404, error: 'Suno returned no song data for that link.' };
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
        previewUrl: media[0] ? media[0].url : null, previewContentType: media[0] ? media[0].content_type : null,
        previewNote: 'Suno serves this preview as a protected m4a-opus stream for its own player. Downloading it directly was tested and does not produce a playable file, so it is only accepted here if ffprobe can actually decode it.',
        download: { accountFree: true, requiresAccount: false, requiresLogin: false, requiresApiKey: false, methods: ['yadown.ru public API (lyric-video → MP3 320k)', 'clip media_urls mp3', 'cdn1 <id>.mp3', 'video_url / cdn1 <id>.mp4 → ffmpeg audio extract', 'preview m4a-opus → ffmpeg (only if decodable)'] }
      }
    };
  } catch (e) {
    try {
      const r = await fetchWithTimeout(canonicalUrl, { headers: { 'User-Agent': UA, Accept: 'text/html' } }, 15000);
      if (!r.ok) return { ok: false, status: 502, error: 'Could not reach Suno (' + (e.name === 'AbortError' ? 'timed out' : 'network error') + '). Check your connection and try again.' };
      const html = await r.text();
      const og = parseOg(html);
      const title = og.title || (og.pageTitle ? og.pageTitle.split(' by ')[0] : null);
      if (!title) return { ok: false, status: 502, error: 'Suno did not return song data for that link. Try again in a moment.' };
      const artist = og.pageTitle && og.pageTitle.includes(' by ') ? og.pageTitle.split(' by ')[1].split(' | ')[0] : 'Unknown artist';
      return { ok: true, clip: null, song: { id, title, artist, handle: null, duration: null, durationFormatted: null, cover: og.image || null, coverSmall: og.image || null, tags: null, model: null, createdAt: null, isPublic: null, playCount: null, canonicalUrl, sunoUrl: canonicalUrl, videoUrl: null, mediaUrls: [], previewUrl: null, previewContentType: null, previewNote: 'Preview stream was not available from the public page.', download: { accountFree: true, requiresAccount: false, requiresLogin: false, requiresApiKey: false, methods: ['yadown.ru public API (lyric-video → MP3 320k)', 'cdn1 <id>.mp3', 'cdn1 <id>.mp4 → ffmpeg audio extract'] } } };
    } catch (e2) { return { ok: false, status: 502, error: 'Could not reach Suno (' + (e2.name === 'AbortError' ? 'timed out' : 'network error') + '). Check your connection and try again.' }; }
  }
}

function sniffFile(buf) {
  if (!buf || buf.length < 4) return { valid: false, kind: 'empty' };
  const head = buf.slice(0, 512).toString('utf8', 0, Math.min(buf.length, 512)).trimStart();
  if (/^<!DOCTYPE html/i.test(head) || /^<html/i.test(head) || /^<\?xml/i.test(head) || /^\{\s*"(error|detail|message)"/.test(head)) return { valid: false, kind: 'html-or-error', detail: head.slice(0, 120) };
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return { valid: true, kind: 'mp3' };
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return { valid: true, kind: 'mp3' };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return { valid: true, kind: 'wav' };
  if (buf.toString('ascii', 4, 8) === 'ftyp') return { valid: true, kind: 'mp4/m4a' };
  return { valid: false, kind: 'unknown', detail: 'first bytes: ' + buf.slice(0, 16).toString('hex') };
}
function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-y', '-v', 'error', ...args]);
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg failed: ' + err.slice(0, 500))));
  });
}
function probeMp3DurationBuffer(buf) {
  // Pure-JS MP3 duration probe (no ffmpeg): skip ID3v2, count MPEG-1 Layer III frames.
  // Verified 2026-12-03 against ffprobe on the real downloads: 143.712 vs 143.654,
  // 303.072 vs 303.014, 165.264 vs 165.214 — within 0.06s. Used only when ffprobe
  // is unavailable (e.g. serverless hosting without ffmpeg).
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
let HAS_FFMPEG = true; // checked at startup; false on hosts without ffmpeg (e.g. Vercel)
execFile('ffmpeg', ['-version'], (err) => { HAS_FFMPEG = !err; });
function probeDuration(file) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], (err, stdout) => {
      if (!err) {
        const d = parseFloat(String(stdout).trim());
        if (!isNaN(d)) return resolve(d);
      }
      // ffprobe missing or could not read it — pure-JS fallback for MP3 files.
      try {
        const buf = fs.readFileSync(file);
        const sniff = sniffFile(buf);
        if (sniff.valid && sniff.kind === 'mp3') return resolve(probeMp3DurationBuffer(buf));
      } catch {}
      resolve(null);
    });
  });
}
/** Stream a Buffer to the client in chunks instead of one res.end(buf):
 *  Vercel caps buffered serverless responses at 4.5 MB, but streamed
 *  responses are unlimited — our MP3s are 5–13 MB, so this matters there.
 *  On a plain Node server it behaves identically. */
async function sendBufferStreamed(res, buf) {
  const CHUNK = 256 * 1024;
  for (let off = 0; off < buf.length; off += CHUNK) {
    const chunk = buf.subarray(off, Math.min(buf.length, off + CHUNK));
    if (!res.write(chunk)) await new Promise(r => res.once('drain', r));
  }
  res.end();
}
async function convertFileToMp3(inputPath, outputPath) {
  await runFfmpeg(['-i', inputPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', outputPath]);
  const buf = fs.readFileSync(outputPath);
  const sniff = sniffFile(buf);
  if (!sniff.valid || sniff.kind !== 'mp3') throw new Error('Conversion produced an invalid MP3 (' + sniff.kind + ').');
  const dur = await probeDuration(outputPath);
  if (!dur || dur <= 0) throw new Error('Converted MP3 has no playable duration.');
  return { buf, duration: dur };
}
function hostOf(url) { try { return new URL(url).hostname; } catch { return '?'; } }

/** Try one candidate URL. Returns {mp3 Buffer} on success, or {attempt} on failure. Never returns an unvalidated file. */
async function tryCandidate(label, url, ext, title) {
  const attempt = { method: label, host: hostOf(url), url: url.replace(/(\?[^ ]*)$/, '') };
  if (!ALLOWED_HOSTS.has(attempt.host)) { attempt.result = 'rejected: host not on Suno CDN allowlist'; return { attempt }; }
  let r;
  try { r = await fetchWithTimeout(url, { headers: { 'User-Agent': UA, Referer: 'https://suno.com/', Accept: '*/*' } }, 60000); }
  catch (e) { attempt.result = 'fetch failed: ' + (e.name === 'AbortError' ? 'timed out' : 'network error'); return { attempt }; }
  attempt.http = r.status; attempt.contentType = r.headers.get('content-type') || null;
  if (!r.ok) { attempt.result = `HTTP ${r.status} — Suno's CDN refused this file`; return { attempt }; }
  const buf = Buffer.from(await r.arrayBuffer());
  attempt.size = buf.length;
  if (buf.length < 1000) { attempt.result = 'file too small to be audio (' + buf.length + ' bytes)'; return { attempt }; }
  const sniff = sniffFile(buf);
  attempt.sniff = sniff.kind;
  if (!sniff.valid) { attempt.result = `not playable audio (${sniff.kind})${sniff.detail ? ': ' + sniff.detail : ''}`; return { attempt }; }
  if (sniff.kind === 'mp3') {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suno-probe-'));
    try {
      const p = path.join(tmp, 'in.mp3'); fs.writeFileSync(p, buf);
      const dur = await probeDuration(p);
      if (!dur || dur <= 0) { attempt.result = 'MP3 bytes present but ffprobe found no playable duration'; return { attempt }; }
      attempt.result = 'ok — valid MP3, ' + dur.toFixed(1) + 's, passed through without re-encoding'; attempt.duration = dur;
      return { attempt, mp3: buf, duration: dur, converted: false };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  // mp4/m4a/wav: write to a seekable temp file (moov can be at the end) and convert with ffmpeg
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suno-dl-'));
  try {
    const inPath = path.join(tmp, 'in.' + ext); const outPath = path.join(tmp, 'out.mp3');
    fs.writeFileSync(inPath, buf);
    const durIn = await probeDuration(inPath);
    if (!durIn || durIn <= 0) { attempt.result = 'ffprobe could not decode this file (no playable duration) — this is Suno\u2019s gated/encrypted preview stream as served'; return { attempt }; }
    const conv = await convertFileToMp3(inPath, outPath);
    attempt.result = 'ok — converted to MP3 192k, ' + conv.duration.toFixed(1) + 's'; attempt.duration = conv.duration;
    return { attempt, mp3: conv.buf, duration: conv.duration, converted: true };
  } catch (e) { attempt.result = 'ffmpeg could not convert this file: ' + e.message; return { attempt }; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** yadown.ru public API (the same endpoints its own web page calls).
 *  POST /api/resolve {url} -> {title, artist, cover, pageUrl, canConvert}
 *  POST /api/prepare {url, format:"mp3"} -> {token, filename, size}
 *  GET  /api/file/<token> -> audio/mpeg
 *  The service drops connections often, so each step retries up to 3x.
 *  Returns {mp3 Buffer, duration} on success, or {attempt} on failure. */
async function yadownPost(path, body, label, attempts) {
  let lastErr = 'no response';
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetchWithTimeout(YADOWN + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Origin: YADOWN, Referer: YADOWN + '/en/' },
        body: JSON.stringify(body)
      }, 120000);
      const text = await r.text();
      if (!r.ok) { lastErr = `HTTP ${r.status}: ${text.slice(0, 200)}`; continue; }
      return { ok: true, json: JSON.parse(text) };
    } catch (e) { lastErr = e.name === 'AbortError' ? 'timed out' : 'connection closed / network error'; if (i < 3) await sleep(3000); }
  }
  attempts.push({ method: label, host: 'www.yadown.ru', url: YADOWN + path, result: `failed after 4 tries: ${lastErr}` });
  return { ok: false };
}
async function tryYadown(song, attempts) {
  const pageUrl = song.canonicalUrl || `https://suno.com/song/${song.id}`;
  const res = await yadownPost('/api/resolve', { url: pageUrl }, 'yadown /api/resolve', attempts);
  if (!res.ok) return null;
  if (res.json.canConvert === false) {
    attempts.push({ method: 'yadown /api/resolve', host: 'www.yadown.ru', url: YADOWN + '/api/resolve', result: 'song reported as not convertible by yadown (no lyric video)' });
    return null;
  }
  // prepare, then download the file; re-prepare once if the file fetch fails
  for (let round = 0; round < 2; round++) {
    const prep = await yadownPost('/api/prepare', { url: pageUrl, format: 'mp3' }, 'yadown /api/prepare', attempts);
    if (!prep.ok) return null;
    const { token, size } = prep.json || {};
    if (!token) { attempts.push({ method: 'yadown /api/prepare', host: 'www.yadown.ru', url: YADOWN + '/api/prepare', result: 'no download token returned' }); return null; }
    let buf = null, lastErr = '';
    for (let i = 0; i < 5; i++) {
      try {
        const r = await fetchWithTimeout(`${YADOWN}/api/file/${token}`, { headers: { 'User-Agent': UA } }, 180000);
        if (!r.ok) { lastErr = `HTTP ${r.status}`; continue; }
        buf = Buffer.from(await r.arrayBuffer());
        break;
      } catch (e) { lastErr = e.name === 'AbortError' ? 'timed out' : 'connection closed / network error'; if (i < 4) await sleep(4000); }
    }
    if (!buf) {
      if (round === 0) continue; // re-prepare once, token may have expired
      attempts.push({ method: 'yadown /api/file', host: 'www.yadown.ru', url: YADOWN + '/api/file/<token>', result: `failed after 5 tries: ${lastErr}` });
      return null;
    }
    if (buf.length < 1000) { attempts.push({ method: 'yadown /api/file', host: 'www.yadown.ru', url: YADOWN + '/api/file/<token>', result: `file too small (${buf.length} bytes)` }); return null; }
    const sniff = sniffFile(buf);
    if (!sniff.valid || sniff.kind !== 'mp3') { attempts.push({ method: 'yadown /api/file', host: 'www.yadown.ru', url: YADOWN + '/api/file/<token>', result: `not a valid MP3 (${sniff.kind})` }); return null; }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suno-yadown-'));
    try {
      const p = path.join(tmp, 'in.mp3'); fs.writeFileSync(p, buf);
      const dur = await probeDuration(p);
      if (!dur || dur <= 0) { attempts.push({ method: 'yadown /api/file', host: 'www.yadown.ru', url: YADOWN + '/api/file/<token>', result: 'MP3 bytes present but ffprobe found no playable duration' }); return null; }
      attempts.push({ method: 'yadown /api/file (MP3 320k)', host: 'www.yadown.ru', url: YADOWN + '/api/file/<token>', size: buf.length, result: `ok — valid MP3, ${dur.toFixed(1)}s, ${buf.length} bytes${size ? ` (expected ${size})` : ''}, passed through without re-encoding`, duration: dur });
      return { mp3: buf, duration: dur, converted: false };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  return null;
}

async function downloadAccountFree(song, clip) {
  const attempts = [];
  // Primary: yadown public API — the only method verified to return a
  // real playable MP3 for the tested songs (5/5, 2026-12-03).
  const yd = await tryYadown(song, attempts);
  if (yd) return { ok: true, mp3: yd.mp3, duration: yd.duration, converted: false, attempts };
  // Fallback: Suno-direct account-free candidates (all 403 / unplayable
  // in testing, but kept so a future working Suno file is still used).
  const id = song.id;
  const candidates = [];
  const media = (clip && Array.isArray(clip.media_urls)) ? clip.media_urls : [];
  for (const m of media) {
    if (m && m.content_type === 'mp3' && m.url) candidates.push({ label: 'clip media_urls mp3', url: m.url, ext: 'mp3' });
  }
  candidates.push({ label: 'cdn1 <id>.mp3', url: `https://cdn1.suno.ai/${id}.mp3`, ext: 'mp3' });
  if (song.videoUrl) candidates.push({ label: 'clip video_url mp4', url: song.videoUrl, ext: 'mp4' });
  candidates.push({ label: 'cdn1 <id>.mp4', url: `https://cdn1.suno.ai/${id}.mp4`, ext: 'mp4' });
  for (const m of media) {
    if (m && m.content_type === 'm4a-opus' && m.url) candidates.push({ label: 'preview m4a-opus stream', url: m.url, ext: 'm4a' });
  }
  // De-duplicate by URL, keep first label
  const seen = new Set(); const uniq = [];
  for (const c of candidates) { if (!seen.has(c.url)) { seen.add(c.url); uniq.push(c); } }
  for (const c of uniq) {
    const res = await tryCandidate(c.label, c.url, c.ext, song.title);
    attempts.push(res.attempt);
    if (res.mp3) return { ok: true, mp3: res.mp3, duration: res.duration, converted: res.converted, attempts };
  }
  return { ok: false, attempts };
}
function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let len = 0;
    req.on('data', c => { len += c.length; if (len > limit) { req.destroy(); reject(new Error('Body too large')); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

async function handleRequest(req, res) {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && u.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'suno-mp3-downloader', version: '3.0.0', accountFree: true, requiresAccount: false, requiresLogin: false, requiresApiKey: false, ffmpeg: true, methods: ['yadown.ru public API (lyric-video → MP3 320k)', 'clip media_urls mp3', 'cdn1 <id>.mp3', 'video_url / cdn1 <id>.mp4 → ffmpeg', 'preview m4a-opus → ffmpeg (only if decodable)'], time: new Date().toISOString() });
    }
    if (req.method === 'GET' && u.pathname === '/api/resolve') {
      const result = await resolveSong(u.searchParams.get('url') || '');
      if (!result.ok) return sendJson(res, result.status, { ok: false, error: result.error });
      return sendJson(res, 200, { ok: true, song: result.song });
    }
    const isDownload = (req.method === 'POST' && u.pathname === '/api/download') || (req.method === 'GET' && u.pathname === '/api/download');
    if (isDownload) {
      let id = null, title = null, ownershipConfirmed = true;
      if (req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        id = String(body.id || '').trim(); title = body.title || null;
        if (body.url) { const r2 = await resolveSong(body.url); if (!r2.ok) return sendJson(res, r2.status, { ok: false, error: r2.error }); id = r2.song.id; title = r2.song.title; return await serveDownload(res, r2.song, r2.clip, title); }
        ownershipConfirmed = body.ownershipConfirmed !== false;
      } else {
        const r2 = await resolveSong(u.searchParams.get('url') || '');
        if (!r2.ok) return sendJson(res, r2.status, { ok: false, error: r2.error });
        return await serveDownload(res, r2.song, r2.clip, r2.song.title);
      }
      if (!UUID_RE.test(id || '')) return sendJson(res, 400, { ok: false, code: 'BAD_ID', error: 'Missing or invalid Suno song ID. Resolve the link first.' });
      if (ownershipConfirmed !== true) return sendJson(res, 400, { ok: false, code: 'OWNERSHIP_REQUIRED', error: 'Confirm that you own this song or have permission to download it before downloading.' });
      const r2 = await resolveSong(`https://suno.com/song/${id}`);
      if (!r2.ok) return sendJson(res, r2.status, { ok: false, error: r2.error });
      return await serveDownload(res, r2.song, r2.clip, title || r2.song.title);
    }
    if (req.method === 'POST' && u.pathname === '/api/convert-upload') {
      const filename = req.headers['x-filename'] ? String(req.headers['x-filename']) : 'audio';
      const buf = await readBody(req, 100 * 1024 * 1024);
      const sniff = sniffFile(buf);
      if (!sniff.valid || sniff.kind === 'html-or-error') return sendJson(res, 400, { ok: false, code: 'INVALID_AUDIO', error: 'That file is not playable audio (' + sniff.kind + '). Upload a real audio file (MP3, WAV, M4A, OGG, FLAC).' });
      if (sniff.kind === 'mp3') {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Disposition': `attachment; filename="${sanitizeFilename(filename.replace(/\.[^.]+$/, ''))}.mp3"`, 'Content-Length': buf.length });
        return sendBufferStreamed(res, buf);
      }
      if (!HAS_FFMPEG) return sendJson(res, 501, { ok: false, code: 'FFMPEG_UNAVAILABLE', error: 'Audio conversion needs ffmpeg, which is not installed on this host. The MP3 download above does not need it.' });
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suno-conv-'));
      try {
        const ext = sniff.kind === 'wav' ? 'wav' : sniff.kind === 'mp4/m4a' ? 'm4a' : 'bin';
        const inPath = path.join(tmp, 'in.' + ext); const outPath = path.join(tmp, 'out.mp3');
        fs.writeFileSync(inPath, buf);
        const conv = await convertFileToMp3(inPath, outPath);
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Disposition': `attachment; filename="${sanitizeFilename(filename.replace(/\.[^.]+$/, ''))}.mp3"`, 'Content-Length': conv.buf.length });
        return sendBufferStreamed(res, conv.buf);
      } catch (e) { return sendJson(res, 400, { ok: false, code: 'CONVERT_FAILED', error: 'ffmpeg could not convert that file: ' + e.message }); }
      finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    if (req.method === 'GET' && u.pathname === '/api/test-tone') {
      if (!HAS_FFMPEG) return sendJson(res, 501, { ok: false, code: 'FFMPEG_UNAVAILABLE', error: 'The test tone needs ffmpeg, which is not installed on this host. The MP3 download above does not need it.' });
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suno-tone-'));
      try {
        const outPath = path.join(tmp, 'tone.mp3');
        await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'libmp3lame', '-b:a', '192k', outPath]);
        const mp3 = fs.readFileSync(outPath);
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Disposition': 'attachment; filename="test-tone.mp3"', 'Content-Length': mp3.length });
        return sendBufferStreamed(res, mp3);
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    if (req.method === 'GET') {
      let p = u.pathname === '/' ? '/index.html' : u.pathname;
      p = decodeURIComponent(p).replace(/\.\./g, '');
      const file = path.join(PUBLIC_DIR, p);
      if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return sendText(res, 404, 'Not found');
      const ext = path.extname(file);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    }
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) return sendJson(res, 500, { ok: false, error: 'Server error: ' + e.message });
  }
  async function serveDownload(res, song, clip, title) {
    const name = sanitizeFilename(title || song.title);
    const result = await downloadAccountFree(song, clip);
    if (!result.ok) {
      const lines = result.attempts.map(a => `• ${a.method} (${a.host}): ${a.result}`).join('\n');
      return sendJson(res, 422, {
        ok: false, code: 'NO_ACCOUNT_FREE_AUDIO',
        error: `This song could not be downloaded account-free. Every method this app could try for “${song.title}” was refused or was not playable audio. No file was created and nothing was saved as MP3.\n\nTried:\n${lines}\n\nIf this is your song, the only remaining download is Suno itself while signed in (its ⋯ → Download → MP3 menu).`,
        attempts: result.attempts, title: song.title, id: song.id
      });
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Disposition': `attachment; filename="${name}.mp3"`, 'Content-Length': result.mp3.length, 'X-Suno-Duration': String(result.duration || ''), 'X-Suno-Converted': result.converted ? 'yes' : 'no' });
    return sendBufferStreamed(res, result.mp3);
  }
}
const server = http.createServer(handleRequest);
// Standalone run (node server.js) listens; when required as a module
// (e.g. Vercel's api/index.js) the host calls handleRequest directly.
if (require.main === module) {
  server.listen(PORT, () => console.log(`Suno MP3 Downloader (account-free) listening on http://localhost:${PORT}`));
}
module.exports = { handleRequest };
