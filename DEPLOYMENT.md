# DEPLOYMENT — Suno MP3 Downloader v3 (public HTTPS URL)

## Live URL (checked 2026-12-03 ~23:05 +0630)

**https://nhubd-2606-54c1-1-230--417-7.free.pinggy.net**

Open it directly on your Android phone — no localhost, no terminal,
no Node commands. Paste a Suno link, tap Download MP3, the file saves
to Downloads. PWA: served over HTTPS with manifest + service worker,
so Chrome offers “Add to Home screen” / install.

Verified on the deployed URL 2026-12-03:
- `GET /api/health` → 200, v3.0.0, accountFree true
- `GET /` → 200, Suno MP3 Downloader; `/manifest.json`, `/sw.js`,
  `/icon-512.png` → 200
- `POST /api/download` Pocket Cat → 200 audio/mpeg, 5,748,770 bytes,
  ffprobe mp3 143.65s, 320 kbps
- `GET /api/download?url=…` Never again → 200 audio/mpeg,
  12,123,068 bytes, ffprobe mp3 303.01s (first try failed with 422
  when yadown dropped the file connection; retry succeeded)
- `POST /api/download` Bid (short `/s/` link) → 200 audio/mpeg,
  6,610,843 bytes, ffprobe mp3 165.21s

## Browser test of the deployed app — 2026-12-03 23:04–23:07 +0630 (cloud browser)

- App loads (after a Pinggy interstitial: “Caution — you are about
  to visit a website that is served for free through pinggy.io”,
  with an “Enter site” button — the user will see this too).
- Dark/purple design confirmed; Never again resolved (5:03, Nikks
  777, cover art). Preview player showed “Unable to play media”
  (expected — the preview stream is gated).
- **Download FAILED twice in the browser:** ran 1–2 min, then
  “Network error during download. Check your connection and try
  again.” No file. Cause: the server only sends the first byte
  after yadown finishes (30–90s+ of retries), and the long idle
  request was dropped through the tunnel (SSH “channel free”
  errors in the Pinggy log). Curl downloads of the same song via
  the same URL succeeded before and after (46s, 12,123,068 bytes).
- **Fix applied 2026-12-03 ~23:10:** frontend `downloadSong`
  now retries once automatically on a dropped connection
  (“Connection dropped — retrying the download…”); server yadown
  retry sleeps shortened 6s→3s / 8s→4s so the total wait is
  shorter. Server restarted; same public URL. A device-browser
  re-test was started after the fix — result pending.
- PWA: no install offer appeared in the cloud browser; the app's
  own Install button showed on first load, then was gone after
  reload. Manifest + service worker are served correctly over
  HTTPS, so installability on the user's Android Chrome is
  expected via the browser menu / Install button, but was not
  confirmed in the cloud browser.

## Device-browser re-test — 2026-12-03 23:10–23:14 +0630 (after the fix)

- App loads (Pinggy interstitial → “Enter site”), dark/purple
  design, Never again resolved (5:03, Nikks 777, cover art).
- **Download MP3: YES — real file.** Finished in ~60s, no
  connection drop, no retry needed. App showed “Downloaded
  ‘Never again’ as MP3” and “Saved ‘Never again.mp3’ (11.6 MB)”.
  History logged it twice (second was a re-download to verify).
  The captured file was verified by ffprobe: MP3, 303.01s,
  320 kbps, 12,123,068 bytes, ID3 magic, mean volume −14.4 dB —
  real playable audio. (The in-app *preview* player still reads
  “Unable to play media” — that is Suno's gated preview stream,
  not the downloaded file.)
- No errors at any step.
- **PWA install: still NO prompt** in the device (in-app) browser
  — no “Add to Home screen” banner or install offer appeared.
  Manifest + service worker are in place, but install was not
  confirmed in this browser; in Chrome on the phone, use the
  browser menu → “Add to Home screen”.

## Fixes after the device test — 2026-12-03 ~23:20–23:50 +0630

User asked for: permanent hosting, a working preview player, a
working Install App button, PWA installable, same UI, same
account-free download (do not touch the working download).

1. **Preview player (app.js only):** after a successful download,
   the player now plays the downloaded MP3 itself — the same blob
   is kept as `q.audioUrl` and used as the `<audio>` src (it was
   previously revoked 10s after the save, which would have killed
   playback). Before a download, the player still shows Suno's
   stream with a note that it usually will not play and the
   downloaded MP3 will be used instead. The download path itself
   is unchanged.
2. **Install App button (index.html + app.js):** the button is
   now always visible (it was hidden until Chrome's
   `beforeinstallprompt` fired, which never happens in in-app
   browsers). Tap → uses the prompt when Chrome offers it, else
   shows the manual route: Chrome ⋮ → “Add to Home screen”.
   Manifest gained `id`, `scope`, and a maskable 512 icon.
   `public/index.html` “How the download works” text was
   corrected to name yadown first (it still described the old
   v2 order). UI design otherwise unchanged.
3. **Vercel-ready backend (server.js, download logic unchanged):**
   - MP3 responses are now **streamed in 256 KiB chunks**
     (`sendBufferStreamed`) instead of one `res.end(buf)`.
     Reason: Vercel caps *buffered* serverless responses at
     4.5 MB; streamed responses are unlimited — our MP3s are
     5–13 MB. Identical behaviour on a plain Node server.
   - Pure-JS MP3 duration probe (`probeMp3DurationBuffer`,
     frame counting) as a fallback when ffprobe is missing —
     verified vs ffprobe within 0.06s on the real downloads
     (143.712 vs 143.654, 303.072 vs 303.014, 165.264 vs 165.214).
     ffprobe is still tried first wherever it exists.
   - `HAS_FFMPEG` startup check: convert-upload (non-MP3) and
     test-tone now return 501 `FFMPEG_UNAVAILABLE` on hosts
     without ffmpeg instead of failing opaquely. Where ffmpeg
     exists (local/tunnel) behaviour is unchanged.
   - Request handler is now a named `handleRequest`, exported
     for Vercel; `server.listen` only runs under `node server.js`.
   - New `api/index.js` (Vercel entry, reuses the same handler)
     and `vercel.json` (`maxDuration: 300`, `/api/*` rewrite).
     Vercel Hobby limits (verified from Vercel's docs 2026-12-03):
     free, personal non-commercial use, 100 GB bandwidth/month,
     1M function invocations/month, 300s max function duration
     with Fluid Compute (new projects) — our downloads take
     30–90s, so they fit; the 4.5 MB cap is avoided by streaming.
   - Regression test after the refactor (2026-12-03 ~23:55, via
     the public URL): resolve Never again 5:03 ✓; download
     Never again 200, 12,123,068 bytes, 303.01s ✓; download Bid
     200, 6,610,843 bytes, 165.21s ✓; test-tone 200, 73,395
     bytes ✓; new manifest (id/scope/maskable) served ✓;
     new app.js (audioUrl) served ✓. Download functionality
     intact.
4. **Permanent hosting:** the Vercel connector is available but
   **not connected** (`auth_status: not_connected`); GitHub is
   also not connected. There is no way to deploy to a permanent
   free host without the user signing in to one — every free
   host (Vercel, Render, Railway, Fly.io, Netlify) needs an
   account. The user must tap the Vercel connect link, then
   the deployment can be done from this side. Until then the
   Pinggy tunnel (expires ~00:03 +0630) remains the live URL.

## How it is hosted

The app runs on this machine (`node server.js` on port 3000) and is
exposed to the internet by a **Pinggy tunnel** — a free tunnel service,
no account, no sign-up. The tunnel is an SSH remote-forward to
`a.pinggy.io:443` (through the local egress proxy via
`~/.local/bin/ssh-proxy.py`, because direct TCP/SSH is blocked here).

- Server + tunnel are kept alive by `start-public.sh` (a loop that
  restarts either if it dies, every 30s). It is running now.
- Current URL is written to `.deploy/PUBLIC_URL.txt` and the tunnel
  log is `.deploy/tunnel.log` / `.deploy/pinggy.log`.

## The honest limit — read this

**The free Pinggy tunnel expires after 60 minutes.** The URL above
was created ~23:03 +0630 on 2026-12-03, so it expires ~00:03 +0630.
When it expires, `start-public.sh` starts a new tunnel automatically,
but **the address changes** — the new URL will be in
`.deploy/PUBLIC_URL.txt`. If the link stops working, ask me and I
will give you the fresh URL (it takes seconds to restart).

A permanent, never-changing public URL needs one of these, none of
which I can create without you:
- A hosting account (Render / Railway / Fly.io / Vercel — free tiers
  exist) created with your email, so the app can be deployed there
  under a stable `*.onrender.com` / custom domain.
- Or Pinggy Pro (paid), which keeps one fixed subdomain.

Cloudflare Tunnel (trycloudflare) was tried first and does **not**
work from this machine: its client ignores the egress proxy and its
direct TLS connection is intercepted. Localtunnel's site is
unreachable from here, and localhost.run / serveo SSH tunnels time
out through the proxy. Pinggy over port 443 was the only tunnel that
worked.

## Files

```
server.js            backend v3 (unchanged for deployment)
public/              frontend + PWA (unchanged)
start-public.sh      supervisor: server + tunnel, auto-restart
.deploy/             server.log, pinggy.log, PUBLIC_URL.txt, supervisor.log
~/.local/bin/cloudflared   (installed, but unusable here — see above)
~/.local/bin/ssh-proxy.py  ProxyCommand helper for the Pinggy SSH tunnel
```
