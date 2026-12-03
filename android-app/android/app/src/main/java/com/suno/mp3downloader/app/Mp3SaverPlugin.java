package com.suno.mp3downloader.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Downloads an MP3 from a URL and saves it to the shared Downloads folder
 * via MediaStore, so it appears in the Files app and music players without
 * a share sheet and without the app needing broad storage access (scoped
 * storage, Android 10+).
 *
 * The whole file transfer happens here, in native Java, in one plugin call:
 * the MP3 is streamed straight from the network to the app's private cache
 * (1 MiB chunks, never held whole in memory), validated, then published to
 * MediaStore. No multi-megabyte base64 string ever crosses the JS bridge
 * (Android drops bridge messages near the ~1 MB Binder limit, which is why
 * fetching the file through CapacitorHttp / Filesystem read-back failed on
 * the phone even though the small JSON calls worked).
 *
 * Two entry points:
 *  - downloadMp3({url, fileName, userAgent, coverUrl, title, artist}) —
 *    download + validate + embed cover artwork + publish, all in one
 *    call. Returns {uri, displayPath, bytes, durationMs, cachePath,
 *    coverEmbedded}. The cached copy is kept so the in-app player can
 *    play it via Capacitor.convertFileSrc(cachePath).
 *  - saveMp3({sourceUri, fileName}) — publish an already-staged file
 *    (kept for compatibility).
 *
 * Cover artwork: when a coverUrl is given, the cover image is fetched
 * here (natively, so no image data crosses the bridge) and embedded
 * into the MP3 as an ID3v2.3 APIC frame (picture type 3, Front Cover)
 * by Id3CoverEmbedder (a dependency-free class, so it can be tested
 * standalone). The MP3's existing tag (yadown's files carry an ID3v2.4
 * tag whose text frames use UTF-8, which v2.3 does not support) is
 * rewritten as ID3v2.3: the title (TIT2) and artist (TPE1) are carried
 * over as UTF-16 text frames, the new APIC frame is added, and the
 * audio data is copied through untouched. If the cover cannot be
 * fetched or is not a valid JPEG/PNG, the MP3 is still saved — just
 * without artwork. (Telegram and most players read the APIC frame to
 * show the cover.)
 *
 * The MediaStore entry is created with IS_PENDING=1, filled, verified
 * (bytes written == source file size), then marked IS_PENDING=0 so it
 * becomes visible. If anything fails, the pending entry is deleted so
 * no broken file is left behind.
 */
@CapacitorPlugin(name = "Mp3Saver")
public class Mp3SaverPlugin extends Plugin {

    private static final String RELATIVE_PATH = Environment.DIRECTORY_DOWNLOADS;
    private static final int BUFFER_BYTES = 1024 * 1024;
    private static final String CACHE_NAME = "suno-download.mp3";
    private static final int CONNECT_TIMEOUT_MS = 30000;
    private static final int READ_TIMEOUT_MS = 180000;

    /**
     * Download an MP3 URL to the cache, validate it, and publish it to
     * Downloads. Runs on a background thread (network on the main thread
     * is forbidden on Android).
     */
    @PluginMethod
    public void downloadMp3(PluginCall call) {
        String url = call.getString("url");
        String fileName = call.getString("fileName");
        String userAgent = call.getString("userAgent");
        String coverUrl = call.getString("coverUrl");
        String title = call.getString("title");
        String artist = call.getString("artist");
        if (url == null || url.isEmpty() || fileName == null || fileName.isEmpty()) {
            call.reject("Mp3Saver: url and fileName are required.");
            return;
        }
        if (fileName.contains("/") || fileName.contains("\\")) {
            call.reject("Mp3Saver: fileName must not contain a path.");
            return;
        }
        new Thread(() -> downloadMp3InBackground(call, url, fileName, userAgent, coverUrl, title, artist)).start();
    }

    private void downloadMp3InBackground(PluginCall call, String url, String fileName, String userAgent,
                                          String coverUrl, String title, String artist) {
        File cacheFile = new File(getContext().getCacheDir(), CACHE_NAME);
        HttpURLConnection conn = null;
        long bytes = 0;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", userAgent != null && !userAgent.isEmpty()
                ? userAgent
                : "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36");
            conn.setRequestProperty("Accept", "audio/mpeg, audio/*, */*");
            conn.connect();
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                call.reject("Mp3Saver: the file server answered HTTP " + status + " for this song.");
                return;
            }
            try (InputStream in = conn.getInputStream();
                 OutputStream out = new FileOutputStream(cacheFile, false)) {
                byte[] buffer = new byte[BUFFER_BYTES];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    out.write(buffer, 0, n);
                    bytes += n;
                }
                out.flush();
            }
        } catch (IOException e) {
            call.reject("Mp3Saver: could not download the MP3 (" + e.getMessage() + ").");
            return;
        } finally {
            if (conn != null) conn.disconnect();
        }

        if (bytes < 1000) {
            cacheFile.delete();
            call.reject("Mp3Saver: the downloaded file is only " + bytes + " bytes — not a song.");
            return;
        }
        if (!isMp3(cacheFile)) {
            cacheFile.delete();
            call.reject("Mp3Saver: the downloaded file is not an MP3 (it does not start with MP3 audio data).");
            return;
        }

        // Embed the Suno cover artwork into the MP3 (ID3v2.3 APIC).
        // Best effort only: if the cover cannot be fetched or embedded,
        // the download still succeeds — just without artwork.
        boolean coverEmbedded = false;
        try {
            coverEmbedded = Id3CoverEmbedder.embedCoverArt(cacheFile, coverUrl, title, artist);
            bytes = cacheFile.length();
        } catch (Exception ignored) {
        }

        long durationMs = readDurationMs(cacheFile);

        PublishResult pub = publishToDownloads(cacheFile, fileName);
        if (pub.error != null) {
            call.reject(pub.error);
            return;
        }

        JSObject ret = new JSObject();
        ret.put("uri", pub.uri);
        ret.put("displayPath", "Download/" + fileName);
        ret.put("bytes", bytes);
        ret.put("durationMs", durationMs);
        ret.put("cachePath", cacheFile.getAbsolutePath());
        ret.put("coverEmbedded", coverEmbedded);
        call.resolve(ret);
    }

    /** True when the file starts with an ID3 tag or an MP3 frame sync. */
    private boolean isMp3(File f) {
        try (InputStream in = new FileInputStream(f)) {
            byte[] head = new byte[4];
            int n = in.read(head);
            if (n < 4) return false;
            if (head[0] == 'I' && head[1] == 'D' && head[2] == '3') return true;
            return (head[0] & 0xFF) == 0xFF && (head[1] & 0xE0) == 0xE0;
        } catch (IOException e) {
            return false;
        }
    }

    /** Duration in ms from the file's own metadata (0 when unreadable). */
    private long readDurationMs(File f) {
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(f.getAbsolutePath());
            String d = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            return d != null ? Long.parseLong(d) : 0;
        } catch (Exception e) {
            return 0;
        } finally {
            try { mmr.release(); } catch (Exception ignored) {}
        }
    }

    @PluginMethod
    public void saveMp3(PluginCall call) {
        String sourceUri = call.getString("sourceUri");
        String fileName = call.getString("fileName");
        if (sourceUri == null || sourceUri.isEmpty() || fileName == null || fileName.isEmpty()) {
            call.reject("Mp3Saver: sourceUri and fileName are required.");
            return;
        }
        if (fileName.contains("/") || fileName.contains("\\")) {
            call.reject("Mp3Saver: fileName must not contain a path.");
            return;
        }

        File sourceFile = resolveSourceFile(sourceUri);
        if (sourceFile == null || !sourceFile.isFile()) {
            call.reject("Mp3Saver: the staged MP3 file was not found.");
            return;
        }
        long expectedBytes = sourceFile.length();
        if (expectedBytes <= 0) {
            call.reject("Mp3Saver: the staged MP3 file is empty.");
            return;
        }

        PublishResult pub = publishToDownloads(sourceFile, fileName);
        if (pub.error != null) {
            call.reject(pub.error);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("uri", pub.uri);
        ret.put("displayPath", "Download/" + fileName);
        ret.put("bytes", expectedBytes);
        call.resolve(ret);
    }

    /** Stream a file into MediaStore Downloads, verifying the byte count. */
    private PublishResult publishToDownloads(File sourceFile, String fileName) {
        long expectedBytes = sourceFile.length();
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
        values.put(MediaStore.Downloads.MIME_TYPE, "audio/mpeg");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            values.put(MediaStore.Downloads.RELATIVE_PATH, RELATIVE_PATH);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
        }
        Uri collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        Uri itemUri = resolver.insert(collection, values);
        if (itemUri == null) {
            return PublishResult.err("Mp3Saver: MediaStore refused to create the download entry. Check free space and try again.");
        }

        long written = 0;
        try (InputStream in = new FileInputStream(sourceFile)) {
            OutputStream out = resolver.openOutputStream(itemUri);
            if (out == null) {
                resolver.delete(itemUri, null, null);
                return PublishResult.err("Mp3Saver: MediaStore would not open the file for writing.");
            }
            try {
                byte[] buffer = new byte[BUFFER_BYTES];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    out.write(buffer, 0, n);
                    written += n;
                }
                out.flush();
            } finally {
                out.close();
            }
        } catch (IOException e) {
            resolver.delete(itemUri, null, null);
            return PublishResult.err("Mp3Saver: could not write the MP3 (" + e.getMessage() + ").");
        }

        if (written != expectedBytes) {
            resolver.delete(itemUri, null, null);
            return PublishResult.err("Mp3Saver: only " + written + " of " + expectedBytes + " bytes were written, so the incomplete file was removed.");
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(itemUri, done, null, null);
        }
        return PublishResult.ok(itemUri.toString());
    }

    /** Accept a file:// URI (as returned by Capacitor Filesystem getUri) or a plain path. */
    private File resolveSourceFile(String sourceUri) {
        String path = sourceUri;
        if (path.startsWith("file://")) {
            path = Uri.parse(path).getPath();
        } else if (path.startsWith("content://")) {
            return null;
        }
        if (path == null || path.isEmpty()) return null;
        return new File(path);
    }

    private static class PublishResult {
        final String uri;
        final String error;
        private PublishResult(String uri, String error) { this.uri = uri; this.error = error; }
        static PublishResult ok(String uri) { return new PublishResult(uri, null); }
        static PublishResult err(String error) { return new PublishResult(null, error); }
    }
}
