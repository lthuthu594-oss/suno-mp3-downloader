# TESTING — Suno MP3 Downloader v3 (account-free)

Date: **2026-12-03**, Node v24.22.1, ffmpeg 8.1.2.
v3 integrates the yadown.ru public API as the primary download method.
All results below are live runs. Failures are reported as failures.

## 1. Sites investigated

| Site / API | Account needed? | Result 2026-12-03 |
|---|---|---|
| **yadown.ru / GetStreamSound** — public JSON API: `POST /api/resolve`, `POST /api/prepare {url, format:"mp3"}`, `GET /api/file/<token>` (found in its own `app.js`; no key, no sign-up) | **No** | ✅ **WORKS — 5/5 songs, real MP3 320k, durations exact** (see §3) |
| sunodownloader.ai — `GET /api/info`, `GET /api/download?format=mp3` | No | ❌ 403 “private or unlisted” for every song, incl. `is_public: true` songs |
| QuestLoops — questloops.com/suno-ai-song-downloader | No | ⚠️ Phone-browser test: found “Never again” (5:03), preview **played** (timer 0:00→0:21), Download MP3 320k showed “✓ Downloaded”, but the browser's file transfer returned “download_unreadable_discarded”, so the file itself could **not** be verified there. Not integrated (yadown verified directly instead). |
| sunodownload.ai — `POST /api/parse`, `POST /api/download?raw=1` | Google sign-in to save | ❌ Requires a Google account to download — fails the no-account requirement |
| getindevice.com/suno-downloader | No | Explains the same lyric-video principle as yadown (MP3 made in browser from the video); its API was not needed once yadown worked |
| ApiPass / Unifically / CQT AI | API key (paid, ~$0.023/download) | ❌ Require an API key — rejected per your no-key requirement |
| yt-dlp | — | No Suno extractor; generic extractor downloads silence |
| Suno direct: cdn1 `<id>.mp3` / `<id>.mp4`, clip `video_url`, preview m4a-opus | No | ❌ 403 for all MP3/MP4; preview 200 but unplayable (no ftyp/moov, ffprobe “moov atom not found”). Kept as fallback only. |
| Suno page, signed-out phone browser | No | “Never again” shown (5:03) but Play did not play (0:00, no audio), no Download button |

## 2. yadown direct API tests (before integration)

```
POST /api/resolve {"url":"https://suno.com/song/020022f0-6068-4221-810f-1586ccc6661e"}
→ 200 {"title":"Never again","artist":"Nikks 777","canConvert":true}
POST /api/prepare {"url":...,"format":"mp3"} → 200 {"token":"…","filename":"Never again.mp3","size":12123068}
GET  /api/file/<token> → 200 audio/mpeg, 12,123,068 bytes
ffprobe: mp3, 303.0135s, 320066 bps; volumedetect mean -14.4 dB, max -0.1 dB (real music, not silence)
```

Same for Don't Waste (344.57s, 13,785,916 B, max -0.7 dB), Bid
(165.21s, 6,610,843 B), Etwinning (207.01s, 8,283,100 B),
Pocket Cat (143.65s, 5,748,770 B, mean -16.3 dB).
yadown's server drops connections often (~1 in 3 calls in testing);
every step succeeded on retry (up to 3 tries). Pocket Cat's resolve
once returned 404 after dropped connections, then succeeded on retry.

## 3. v3 backend end-to-end — PASSED, 5/5

Server started (`node server.js`, v3.0.0), then:

```
POST /api/download {"id":"9f84e7c7-bb9b-4646-b9a6-9b06f37470f5","title":"Pocket Cat","ownershipConfirmed":true}
→ 200 audio/mpeg, 5,748,770 bytes — ffprobe mp3 143.6535s 320146 bps, mean -16.3 dB

GET  /api/download?url=https://suno.com/song/020022f0-6068-4221-810f-1586ccc6661e
→ 200 audio/mpeg, 12,123,068 bytes — ffprobe mp3 303.0135s

POST /api/download {"url":"https://suno.com/s/knk1K1XI28KqQaAi"}   (short link)
→ 200 audio/mpeg, 6,610,843 bytes — ffprobe mp3 165.2135s ("Bid")

POST /api/download {"id":"48d10d38-41ca-47ce-b8a9-e699f5a67f29",...}
→ 200 audio/mpeg, 13,785,916 bytes — ffprobe mp3 344.5735s

POST /api/download {"id":"db0b65b4-6aaf-433b-8dfe-f9d5bbbab30d",...}
→ 200 audio/mpeg, 8,283,100 bytes — ffprobe mp3 207.0135s
```

Durations match Suno's own metadata exactly (Pocket Cat 143.64s,
Bid 165.2s, Never again 5:03). Each file is a real MP3 (ID3 magic,
ffprobe format mp3, 320 kbps) — not HTML, not a renamed stream.

## 4. Regressions — PASSED

```
GET /api/health → 200 {"version":"3.0.0","accountFree":true,"requiresAccount":false,"requiresLogin":false,"requiresApiKey":false,"ffmpeg":true}
GET /api/resolve?url=https://suno.com/song/9f84e7c7-… → 200 "Pocket Cat", 143.64s
GET /api/test-tone → 200 audio/mpeg, 73,395 bytes, ffprobe mp3 3.000s
GET /api/resolve?url=https://example.com/foo → 400 (v2, unchanged code)
node --check server.js && node --check public/app.js → syntax OK
UI: unchanged — no files in public/ were modified in v3
```

Test server stopped after testing (health check confirmed stopped).

## Summary

| Feature | Status |
|---|---|
| No account / login / API key / MCP token / cookies | ✅ v3, unchanged |
| Resolve suno.com/song/ + /s/ + raw ID, real metadata | ✅ tested |
| **Paste → Process → Download MP3, real playable file** | ✅ **5/5 songs tested via the app's own /api/download** |
| Download via yadown public API, validated (magic + ffprobe) | ✅ integrated, retries included |
| Suno-direct fallback, 422 with attempt log if all fail | ✅ kept |
| UI unchanged | ✅ no public/ changes in v3 |
| Legitimacy note | ⚠️ yadown is a third-party service, **not Suno-authorized**; Suno's official download is signed-in only. Use only for songs you own / have permission for, personal use. |
