# Suno MP3 Downloader — v3, account-free — **IT WORKS**

A mobile-friendly PWA that resolves a Suno song link, shows the real title,
cover, artist and duration, and downloads a real playable MP3 **with no
account, no login, no registration, no API key, no MCP token, no cookies
and no manual authentication**. Only a public Suno song URL is required.
Design is unchanged (dark background, purple gradients, large paste field,
auto-detect on paste, audio player, queue, history).

## It works — verified 2026-12-03

`POST /api/download` returned a real MP3 (320 kbps, ID3, ffprobe-verified,
not silence) for **5 out of 5 tested songs**, with durations matching
Suno's own metadata exactly:

| Song | Duration | MP3 size |
|---|---|---|
| Pocket Cat — n8no2wo | 143.65s (2:24) | 5,748,770 bytes |
| Never again — Nikks 777 | 303.01s (5:03) | 12,123,068 bytes |
| Bid — a_brath | 165.21s | 6,610,843 bytes |
| Don't Waste This on Me — UnrelentingJesus | 344.57s | 13,785,916 bytes |
| Etwinning 20th Anniversary | 207.01s | 8,283,100 bytes |

Full log in `TESTING.md`. Workflow is exactly as required:
**Paste Suno link → app resolves it automatically → Download MP3 → file
saves as `<Original Title>.mp3` in Downloads.**

## How it works

The working method is a **public third-party API, yadown.ru /
GetStreamSound** — a free downloader site with no sign-up and no key.
Its own web page uses a public JSON API, and this backend calls the
same endpoints a browser would:

```
POST https://www.yadown.ru/api/resolve  {url: suno song page}
POST https://www.yadown.ru/api/prepare  {url, format: "mp3"}
GET  https://www.yadown.ru/api/file/<token>   → audio/mpeg, MP3 320 kbps
```

Per that site's own explanation, it works from the lyric video Suno
shares publicly for a song and converts its soundtrack to MP3.
The backend retries each step up to 3 times (that server drops
connections often), validates the file (MP3 magic bytes, ffprobe
duration > 0, size matches the prepared size), and only then streams
it to you — no fake files, no redirect to Suno.

**Be honest about what this is:** this is *not* Suno's official
download and *not* Suno-authorized. Suno's official download is the
signed-in ⋯ → Download → MP3 menu, and Suno's terms exclude stream
ripping. Use this only for songs you own or have permission to
download, for personal use. If yadown ever stops working, the app
falls back to Suno-direct methods (clip MP3, cdn1 MP3/MP4, preview
stream) and, if those fail too, returns a clear 422 with the full
attempt log instead of a fake file.

Other sites investigated (see `TESTING.md`): sunodownloader.ai
(403 “private” for every song, incl. public ones), QuestLoops
(preview played and its Download button showed ✓ Downloaded in a
phone browser, but the file transfer could not be verified there),
sunodownload.ai (needs a Google sign-in to save), ApiPass /
Unifically / CQT (paid APIs requiring an API key — rejected, you
said no keys), yt-dlp (no Suno extractor).

## Run it

```bash
cd suno-mp3-downloader
node server.js          # listens on http://localhost:3000 (PORT env var to change)
# no npm install needed — zero dependencies, Node 18+
# ffmpeg must be installed for validation / conversion (apt install ffmpeg)
```

Open `http://localhost:3000` on your phone / desktop. Add to Home Screen
to install as a PWA (manifest + service worker included).

There is nothing to connect, no token to set, no `.env` needed.

## Use

1. Copy a Suno link (Share → Copy Link): `suno.com/song/…`,
   `suno.com/s/…`, `suno.com/hook/…`, or a raw song UUID.
2. Paste it — the app detects it immediately and resolves it.
   Short `/s/` links are followed server-side to the canonical song.
3. Check the title / cover / artist / duration. Add more links to the
   queue for multiple songs.
4. Tick “I own this song or have permission to download it”.
5. Tap **Download MP3**. Progress is shown, the file saves as
   `<Original Title>.mp3` in Downloads and is added to History.
   Downloads can take 30–90 seconds per song (yadown retries +
   a 5–13 MB file); if a song fails, the card shows the exact
   attempts and why each failed.
6. History persists in `localStorage`; **Clear History** wipes it.

## API (same origin — no CORS problem in the browser)

- `GET /api/health` — service, `accountFree: true`, methods tried
- `GET /api/resolve?url=<suno link>` — real metadata, or a clear error
  (400 invalid link, 404 not found/private, 502 Suno unreachable)
- `POST /api/download` `{id, title, ownershipConfirmed}` — streams a
  validated `audio/mpeg` file on success, otherwise 422
  `NO_ACCOUNT_FREE_AUDIO` with `attempts[]`
- `GET /api/download?url=<suno link>` — same, by URL
- `POST /api/convert-upload` — raw audio bytes in the body,
  `X-Filename` header; returns a validated MP3 (ffmpeg, 192 kbps)
- `GET /api/test-tone` — download-plumbing test: a locally generated
  3-second MP3 tone. Labelled as such; it is **not** Suno audio.

## Deploy

- **Any Node host / VPS / Render / Railway / Fly.io:** copy this folder,
  set `PORT`, install ffmpeg, run `node server.js`. No build step.
- **Docker:** `FROM node:20` + `apt-get install ffmpeg`, copy folder,
  `CMD ["node","server.js"]`.
- **Static-only hosting will not work** for resolving/downloading —
  the backend is required to avoid CORS and to call Suno + yadown +
  ffmpeg server-side. The PWA shell alone cannot do that.

## Files

```
server.js            backend v3 (zero deps) — resolve, yadown download, Suno-direct fallback, validation, ffmpeg
public/index.html    UI (design unchanged)
public/app.js        paste auto-detect, queue, player, download, history
public/styles.css    dark + purple gradient, responsive
public/manifest.json public/sw.js  PWA (installable, app-shell cache only)
public/icon-*.png    PWA icons
TESTING.md           what was actually tested on 2026-12-03, with results
```

## Licence / use

Use only for songs you own or have permission to download, for
personal use. Suno is a trademark of Suno, Inc.; this app is not
affiliated with Suno or with yadown.ru.
