package com.suno.mp3downloader;

import android.content.ContentResolver;
import android.content.ContentValues;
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
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Saves a staged MP3 file to the shared Downloads folder via MediaStore,
 * so it appears in the Files app and music players without a share sheet
 * and without the app needing broad storage access (scoped storage,
 * Android 10+).
 *
 * The file to save must already exist on disk (the app stages the MP3
 * into its private cache first with the Filesystem plugin). This plugin
 * only streams that file into MediaStore in 1 MiB chunks — it never
 * loads the whole MP3 into memory and never base64-encodes it.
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
            call.reject("Mp3Saver: MediaStore refused to create the download entry. Check free space and try again.");
            return;
        }

        long written = 0;
        try (InputStream in = new FileInputStream(sourceFile)) {
            OutputStream out = resolver.openOutputStream(itemUri);
            if (out == null) {
                resolver.delete(itemUri, null, null);
                call.reject("Mp3Saver: MediaStore would not open the file for writing.");
                return;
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
            call.reject("Mp3Saver: could not write the MP3 (" + e.getMessage() + ").");
            return;
        }

        if (written != expectedBytes) {
            resolver.delete(itemUri, null, null);
            call.reject("Mp3Saver: only " + written + " of " + expectedBytes + " bytes were written, so the incomplete file was removed.");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(itemUri, done, null, null);
        }

        JSObject ret = new JSObject();
        ret.put("uri", itemUri.toString());
        ret.put("displayPath", "Download/" + fileName);
        ret.put("bytes", written);
        call.resolve(ret);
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
}
