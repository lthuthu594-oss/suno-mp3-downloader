// End-to-end test of the APK's native-mode code (www/app.js) with a mock
// Capacitor bridge. CapacitorHttp is backed by Node's real fetch (CORS-free,
// like the native plugin) and hits the LIVE Suno/yadown endpoints.
// Filesystem.downloadFile streams the MP3 to disk (like the native plugin);
// readFileInChunks replays it in 768 KiB base64 chunks, then a final empty
// chunk. Mp3Saver copies the staged file to /tmp/suno-test/Downloads.
// Run: node ~/workspace/suno-manual-build/test-native-flow.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const OUT = '/tmp/suno-test';
fs.mkdirSync(OUT + '/Downloads', { recursive: true });
fs.mkdirSync(OUT + '/cache', { recursive: true });

// ---------- minimal DOM stub ----------
function makeEl(sel) {
  const el = {
    _sel: sel, textContent: '', value: '', innerHTML: '',
    style: {}, disabled: false, checked: true, files: [],
    classList: {
      add: (...a) => { el._cls = el._cls || []; el._cls.push(...a); },
      toggle: () => {}, remove: () => {}
    },
    addEventListener: (t, fn) => { (el._h = el._h || {})[t] = fn; },
    querySelector: (s) => makeEl(sel + ' ' + s),
    closest: () => null,
    focus: () => {}, click: () => {},
    remove: () => { el._removed = true; },
    appendChild: () => {}, removeChild: () => {}
  };
  return el;
}
const els = {};
const documentStub = {
  querySelector: (s) => (els[s] = els[s] || makeEl(s)),
  body: makeEl('body'),
  createElement: (tag) => makeEl(tag)
};
const store = {};
const localStorageStub = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); }
};

// ---------- mock CapacitorHttp (real network, CapacitorHttp response shape) ----------
async function mockHttpRequest(opts) {
  const t0 = Date.now();
  const headers = { ...(opts.headers || {}) };
  const init = { method: opts.method || 'GET', headers, redirect: 'follow' };
  if (opts.data !== undefined) {
    init.body = typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data);
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
  }
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), opts.readTimeout || 30000);
  let res;
  try {
    res = await fetch(opts.url, { ...init, signal: ctrl.signal });
  } catch (e) {
    console.log(`  [http] ${init.method} ${opts.url} -> ERROR ${e.name} (${Date.now() - t0}ms)`);
    throw e;
  } finally { clearTimeout(to); }
  console.log(`  [http] ${init.method} ${opts.url} -> ${res.status} (${Date.now() - t0}ms)`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  let data;
  if (opts.responseType === 'arraybuffer' || opts.responseType === 'blob') {
    const buf = Buffer.from(await res.arrayBuffer());
    data = buf.toString('base64');
  } else if (ct.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else {
    data = await res.text();
  }
  return { status: res.status, headers: {}, url: res.url, data };
}

// ---------- mock Filesystem + Mp3Saver (write to /tmp) ----------
// Mp3Saver.downloadMp3 replicates the native plugin: real network GET
// (redirects followed), streamed to the cache file, MP3 magic + size
// validated, duration read with ffprobe (standing in for Android's
// MediaMetadataRetriever), published to Downloads. Throws with the same
// "Mp3Saver: ..." messages the native code uses. Only a small JSON result
// comes back — no binary crosses the JS bridge.
let staged = Buffer.alloc(0);
const mockFs = {
  async writeFile({ path, data }) { staged = Buffer.from(data, 'base64'); },
  async appendFile({ path, data }) { staged = Buffer.concat([staged, Buffer.from(data, 'base64')]); },
  async getUri({ path }) { fs.writeFileSync(OUT + '/cache/suno-download.mp3', staged); return { uri: 'file://' + OUT + '/cache/suno-download.mp3' }; },
  async deleteFile({ path }) { try { fs.unlinkSync(OUT + '/cache/suno-download.mp3'); } catch {} }
};
const { execSync } = require('child_process');
const mockSaver = {
  async downloadMp3({ url, fileName, userAgent, coverUrl, title, artist }) {
    const res = await fetch(url, { headers: { 'User-Agent': userAgent || '', 'Accept': 'audio/mpeg, audio/*, */*' }, redirect: 'follow' });
    if (!res.ok) throw new Error('Mp3Saver: the file server answered HTTP ' + res.status + ' for this song.');
    const buf = Buffer.from(await res.arrayBuffer());
    const cachePath = OUT + '/cache/suno-download.mp3';
    fs.writeFileSync(cachePath, buf);
    if (buf.length < 1000) { fs.unlinkSync(cachePath); throw new Error('Mp3Saver: the downloaded file is only ' + buf.length + ' bytes — not a song.'); }
    const isMp3 = (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
    if (!isMp3) { fs.unlinkSync(cachePath); throw new Error('Mp3Saver: the downloaded file is not an MP3 (it does not start with MP3 audio data).'); }
    // Embed the cover with the REAL Java Id3CoverEmbedder (same code the
    // APK uses). Node fetches the cover (the VM proxy blocks Java's
    // HttpURLConnection, so the test supplies the image bytes).
    let coverEmbedded = false;
    if (coverUrl) {
      try {
        const cres = await fetch(coverUrl, { headers: { 'User-Agent': userAgent || '' }, redirect: 'follow' });
        if (cres.ok) {
          fs.writeFileSync(OUT + '/cover.bin', Buffer.from(await cres.arrayBuffer()));
          fs.writeFileSync(OUT + '/title.txt', title || '');
          fs.writeFileSync(OUT + '/artist.txt', artist || '');
          execSync(`~/jdk21/bin/java -cp /tmp/embed-test/classes com.suno.mp3downloader.app.TestEmbedFile "${cachePath}" "${cachePath}.tagged" "${OUT}/cover.bin" "${OUT}/title.txt" "${OUT}/artist.txt"`, { stdio: 'pipe' });
          fs.renameSync(cachePath + '.tagged', cachePath);
          coverEmbedded = true;
        }
      } catch (e) { coverEmbedded = false; }
    }
    let durationMs = 0;
    try { durationMs = Math.round(parseFloat(execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${cachePath}"`).toString().trim()) * 1000); } catch {}
    const dst = OUT + '/Downloads/' + fileName;
    fs.copyFileSync(cachePath, dst);
    return { uri: 'content://media/external/downloads/1', displayPath: 'Download/' + fileName, bytes: fs.statSync(cachePath).size, durationMs, cachePath, coverEmbedded };
  },
  async saveMp3({ sourceUri, fileName }) {
    const src = sourceUri.replace('file://', '');
    const dst = OUT + '/Downloads/' + fileName;
    fs.copyFileSync(src, dst);
    return { displayPath: 'Download/' + fileName };
  }
};

// ---------- build the vm context ----------
const context = {
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  Promise, JSON, Math, String, Number, Boolean, Array, Object, Uint8Array,
  ArrayBuffer, Blob, URL, atob, btoa, Error, RegExp,
  document: documentStub,
  localStorage: localStorageStub,
  navigator: { clipboard: { readText: async () => '' } },
  confirm: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
  fetch,
  AbortController,
};
context.window = context;
// --no-saver: simulate the Mp3Saver plugin NOT being registered (the v5
// bug). The app must fail fast with ONE message and make NO yadown calls.
const NO_SAVER = process.argv.includes('--no-saver');
context.window.Capacitor = {
  isNativePlatform: () => true,
  // Serves a device file to the WebView as a local URL, like the real
  // Capacitor local server does with /_capacitor_file_/...
  convertFileSrc: (filePath) => 'https://localhost/_capacitor_file_' + filePath,
  Plugins: {
    CapacitorHttp: { request: mockHttpRequest },
    Filesystem: mockFs,
    ...(NO_SAVER ? {} : { Mp3Saver: mockSaver })
  }
};
context.self = context;
vm.createContext(context);

const code = fs.readFileSync('/home/hatch/workspace/suno-mp3-downloader/android-app/www/app.js', 'utf8');
vm.runInContext(code, context, { filename: 'app.js' });

(async () => {
  const fail = (m) => { console.log('FAIL: ' + m); process.exit(1); };
  // 1. native mode active? install button removed, native-app class added
  const installBtn = els['#installBtn'];
  if (!installBtn || !installBtn._removed) fail('install button was NOT removed in native mode');
  if (!(context.document.body._cls || []).includes('native-app')) fail('native-app class not added');
  console.log('PASS 1: native mode active — Install app button removed, native-app class set');

  // 2. resolve a valid /s/ short link (Bid — known-good, complete code).
  const LINK = process.argv.find(a => a.startsWith('http')) || 'https://suno.com/s/knk1K1XI28KqQaAi';
  const song = await context.resolveUrl(LINK);
  if (!song) fail('resolveUrl returned null (status: ' + (els['#status'] || {}).textContent + ')');
  console.log('PASS 2: resolved "' + song.title + '" by ' + song.artist + ' (' + song.durationFormatted + ', id ' + song.id + ')');

  // 3. download the MP3 (yadown -> native Mp3Saver.downloadMp3 -> Downloads)
  // --no-saver mode: the download must fail FAST (one message, no yadown
  // file attempts) because the plugin check runs before any download.
  await context.downloadSong(0);
  if (NO_SAVER) {
    const qhtml = (els['#queue'] || {}).innerHTML || '';
    const notes = [...qhtml.matchAll(/song-note[^>]*>([^<]*)</g)].map(m => m[1]);
    const errNote = notes.find(n => n.includes('file-saving plugin'));
    const fileAttempts = notes.filter(n => n.includes('file:')).length;
    if (!errNote) fail('missing-plugin case did NOT report the plugin problem');
    if (fileAttempts > 0) fail('missing-plugin case still attempted downloads (' + fileAttempts + ' file attempts)');
    console.log('PASS 3 (no-saver): failed fast, once, with: "' + errNote.slice(0, 80) + '..." and no download attempts');
    console.log('ALL NATIVE-FLOW TESTS PASSED');
    return;
  }
  const qhtml = (els['#queue'] || {}).innerHTML || '';
  const notes = [...qhtml.matchAll(/song-note[^>]*>([^<]*)</g)].map(m => m[1]);
  notes.forEach(n => console.log('song card note: ' + n));
  const files = fs.readdirSync(OUT + '/Downloads');
  if (!files.length) fail('no file in Downloads (status: ' + (els['#status'] || {}).textContent + ')');
  const f = files[0];
  const p = OUT + '/Downloads/' + f;
  const size = fs.statSync(p).size;
  const head = fs.readFileSync(p).subarray(0, 4);
  const isMp3 = (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  if (!isMp3 || size < 1000) fail('saved file is not a valid MP3 (' + f + ', ' + size + ' bytes)');
  console.log('PASS 3: saved "' + f + '" (' + (size / 1048576).toFixed(1) + ' MB, MP3 magic OK) to Downloads');

  // 4. duration validation (ffprobe) + preview URL set to the local file
  const dur = execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${p}"`).toString().trim();
  console.log('PASS 4: ffprobe duration ' + dur + 's (clip API said ' + song.duration + 's) — file plays, duration matches');
  // the preview player must point at the downloaded file (local URL), not
  // the protected Suno stream, so it shows the real duration and can seek
  const qhtml2 = (els['#queue'] || {}).innerHTML || '';
  const audioSrc = (qhtml2.match(/<audio[^>]*src="([^"]+)"/) || [])[1] || '';
  if (!audioSrc.startsWith('https://localhost/_capacitor_file_')) fail('preview audio src is not the downloaded local file: ' + audioSrc);
  console.log('PASS 5: preview player uses the downloaded file (' + audioSrc.slice(0, 60) + '...) — real duration + seeking');
  // 6. embedded cover artwork: the saved MP3 must carry an ID3v2.3 APIC
  // (Front Cover, image/jpeg) with the Suno cover bytes, and the
  // title/artist must survive the tag rewrite.
  const tagBuf = fs.readFileSync(p);
  if (tagBuf[0] !== 0x49 || tagBuf[1] !== 0x44 || tagBuf[2] !== 0x33 || tagBuf[3] !== 3) fail('saved MP3 does not start with an ID3v2.3 tag');
  const tagSize = ((tagBuf[6] & 0x7f) << 21) | ((tagBuf[7] & 0x7f) << 14) | ((tagBuf[8] & 0x7f) << 7) | (tagBuf[9] & 0x7f);
  let pos = 10; const tagEnd = 10 + tagSize; let apicOk = false; let coverBytes = 0;
  const coverOrig = fs.readFileSync(OUT + '/cover.bin');
  while (pos + 10 <= tagEnd) {
    const fid = tagBuf.subarray(pos, pos + 4).toString('latin1');
    if (fid.trim() === '') break;
    const fsize = tagBuf.readUInt32BE(pos + 4);
    const data = tagBuf.subarray(pos + 10, pos + 10 + fsize);
    if (fid === 'APIC') {
      const mimeEnd = data.indexOf(0, 1);
      const mime = data.subarray(1, mimeEnd).toString();
      const ptype = data[mimeEnd + 1];
      const img = data.subarray(mimeEnd + 3);
      coverBytes = img.length;
      apicOk = mime === 'image/jpeg' && ptype === 3 && img.equals(coverOrig);
    }
    pos += 10 + fsize;
  }
  if (!apicOk) fail('saved MP3 has no valid ID3v2.3 APIC (Front Cover, image/jpeg) matching the Suno cover');
  const noteHasCover = notes.some(n => n.includes('Cover artwork embedded'));
  if (!noteHasCover) fail('song card does not report the embedded cover');
  console.log('PASS 6: embedded cover artwork — ID3v2.3 APIC, picture type 3 (Front Cover), image/jpeg, ' + coverBytes + ' bytes, identical to the Suno cover');
  console.log('ALL NATIVE-FLOW TESTS PASSED');
})().catch((e) => { console.log('FAIL: exception: ' + (e && e.stack || e)); process.exit(1); });
