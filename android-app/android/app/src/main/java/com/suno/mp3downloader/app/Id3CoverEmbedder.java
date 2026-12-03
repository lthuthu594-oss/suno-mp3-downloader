package com.suno.mp3downloader.app;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Embeds a cover image into an MP3 as an ID3v2.3 APIC (Front Cover) frame.
 *
 * Pure java.io / java.net — no Android or Capacitor dependency, so it can
 * be tested standalone. Used by Mp3SaverPlugin after a download.
 *
 * Why the tag is rebuilt as ID3v2.3: the MP3s from the download provider
 * carry an ID3v2.4 tag whose text frames use UTF-8 (encoding 0x03),
 * which ID3v2.3 does not support. So the whole tag is rewritten as
 * v2.3: TIT2 (title) and TPE1 (artist) are re-encoded as UTF-16 (the
 * v2.3 way to carry non-Latin text such as Burmese), the APIC frame is
 * added, and the audio bytes are copied through byte-for-byte (the
 * audio quality is untouched).
 *
 * The APIC frame itself is ID3v2.3: text encoding 0 (ISO-8859-1),
 * MIME type (image/jpeg or image/png), picture type 3 (Front Cover),
 * empty description, then the image bytes.
 */
public class Id3CoverEmbedder {

    private static final int BUFFER_BYTES = 1024 * 1024;

    /**
     * Fetch the cover image and rewrite the MP3's ID3 tag as ID3v2.3 with
     * an APIC (Front Cover) frame. Returns true only when the artwork was
     * actually embedded. Never throws — any failure means "no artwork",
     * never a failed download.
     */
    static boolean embedCoverArt(File mp3File, String coverUrl, String title, String artist) {
        if (coverUrl == null || coverUrl.isEmpty()) return false;
        byte[] imageBytes;
        try {
            imageBytes = fetchBytes(coverUrl, 20000);
        } catch (Exception e) {
            return false;
        }
        return embedCoverArtBytes(mp3File, imageBytes, title, artist);
    }

    /** Same as above, but the cover image bytes are supplied directly. */
    static boolean embedCoverArtBytes(File mp3File, byte[] imageBytes, String title, String artist) {
        String mimeType = detectImageMime(imageBytes);
        if (mimeType == null) return false;

        Id3Info info;
        try {
            info = parseId3(mp3File);
        } catch (Exception e) {
            return false;
        }
        String finalTitle = info.title != null && !info.title.isEmpty() ? info.title : title;
        String finalArtist = info.artist != null && !info.artist.isEmpty() ? info.artist : artist;

        byte[] newTag;
        try {
            newTag = buildId3v23Tag(finalTitle, finalArtist, imageBytes, mimeType);
        } catch (Exception e) {
            return false;
        }

        File tmp = new File(mp3File.getParentFile(), mp3File.getName() + ".tagged");
        try (InputStream in = new FileInputStream(mp3File);
             OutputStream out = new FileOutputStream(tmp, false)) {
            out.write(newTag);
            long skipped = 0;
            while (skipped < info.audioStart) {
                long s = in.skip(info.audioStart - skipped);
                if (s <= 0) break;
                skipped += s;
            }
            byte[] buffer = new byte[BUFFER_BYTES];
            int n;
            while ((n = in.read(buffer)) != -1) {
                out.write(buffer, 0, n);
            }
            out.flush();
        } catch (Exception e) {
            tmp.delete();
            return false;
        }
        if (!tmp.renameTo(mp3File)) {
            try {
                copyFile(tmp, mp3File);
                tmp.delete();
            } catch (Exception e) {
                tmp.delete();
                return false;
            }
        }
        return true;
    }

    private static void copyFile(File src, File dst) throws IOException {
        try (InputStream in = new FileInputStream(src);
             OutputStream out = new FileOutputStream(dst, false)) {
            byte[] buffer = new byte[BUFFER_BYTES];
            int n;
            while ((n = in.read(buffer)) != -1) {
                out.write(buffer, 0, n);
            }
            out.flush();
        }
    }

    /** Where the audio data starts, plus any TIT2/TPE1 found in the tag. */
    static class Id3Info {
        long audioStart = 0;
        String title;
        String artist;
    }

    /**
     * Parse an existing ID3v2 tag (v2.3 or v2.4). Returns the audio-data
     * offset and the title/artist when present. Only the first 2 MiB of
     * tag are read — a tag larger than that is treated as "no readable
     * frames" (the audio offset is still correct).
     */
    static Id3Info parseId3(File f) throws IOException {
        Id3Info info = new Id3Info();
        try (InputStream in = new FileInputStream(f)) {
            byte[] head = new byte[10];
            int n = in.read(head);
            if (n < 10 || head[0] != 'I' || head[1] != 'D' || head[2] != '3') {
                return info;
            }
            int version = head[3] & 0xFF;
            int flags = head[5] & 0xFF;
            int tagSize = ((head[6] & 0x7F) << 21) | ((head[7] & 0x7F) << 14)
                | ((head[8] & 0x7F) << 7) | (head[9] & 0x7F);
            long audioStart = 10L + tagSize;
            if ((flags & 0x10) != 0) audioStart += 10; // v2.4 footer
            info.audioStart = audioStart;
            if (tagSize <= 0 || tagSize > 2 * 1024 * 1024) return info;

            byte[] tag = new byte[tagSize];
            int read = 0;
            while (read < tagSize) {
                int r = in.read(tag, read, tagSize - read);
                if (r < 0) break;
                read += r;
            }
            int pos = 0;
            while (pos + 10 <= read) {
                String fid = new String(tag, pos, 4, "ISO-8859-1");
                if (fid.charAt(0) == 0) break; // padding
                int fsize;
                if (version == 4) {
                    fsize = ((tag[pos + 4] & 0x7F) << 21) | ((tag[pos + 5] & 0x7F) << 14)
                        | ((tag[pos + 6] & 0x7F) << 7) | (tag[pos + 7] & 0x7F);
                } else {
                    fsize = ((tag[pos + 4] & 0xFF) << 24) | ((tag[pos + 5] & 0xFF) << 16)
                        | ((tag[pos + 6] & 0xFF) << 8) | (tag[pos + 7] & 0xFF);
                }
                if (fsize < 0 || pos + 10 + fsize > read) break;
                if (fid.equals("TIT2") && info.title == null) {
                    info.title = decodeTextFrame(tag, pos + 10, fsize);
                } else if (fid.equals("TPE1") && info.artist == null) {
                    info.artist = decodeTextFrame(tag, pos + 10, fsize);
                }
                pos += 10 + fsize;
            }
        }
        return info;
    }

    /** Decode one text frame's payload (encoding byte + text). */
    private static String decodeTextFrame(byte[] tag, int off, int len) {
        if (len < 1) return null;
        int enc = tag[off] & 0xFF;
        try {
            if (enc == 0) {
                return stripNulls(new String(tag, off + 1, len - 1, "ISO-8859-1"));
            } else if (enc == 1) {
                return decodeUtf16(tag, off + 1, len - 1);
            } else if (enc == 2) {
                return stripNulls(new String(tag, off + 1, len - 1, "UTF-16BE"));
            } else if (enc == 3) {
                return stripNulls(new String(tag, off + 1, len - 1, "UTF-8"));
            }
        } catch (Exception e) {
            return null;
        }
        return null;
    }

    private static String decodeUtf16(byte[] tag, int off, int len) {
        if (len < 2) return "";
        String cs = "UTF-16LE";
        int start = off;
        if (tag[off] == (byte) 0xFF && tag[off + 1] == (byte) 0xFE) {
            cs = "UTF-16LE";
            start = off + 2;
        } else if (tag[off] == (byte) 0xFE && tag[off + 1] == (byte) 0xFF) {
            cs = "UTF-16BE";
            start = off + 2;
        }
        try {
            return stripNulls(new String(tag, start, off + len - start, cs));
        } catch (Exception e) {
            return "";
        }
    }

    private static String stripNulls(String s) {
        return s == null ? null : s.replace("\0", "");
    }

    /** Build a complete ID3v2.3 tag (header + TIT2 + TPE1 + APIC). */
    static byte[] buildId3v23Tag(String title, String artist, byte[] imageBytes, String mimeType)
            throws IOException {
        ByteArrayOutputStream frames = new ByteArrayOutputStream();
        if (title != null && !title.isEmpty()) writeTextFrame(frames, "TIT2", title);
        if (artist != null && !artist.isEmpty()) writeTextFrame(frames, "TPE1", artist);
        if (imageBytes != null && imageBytes.length > 0 && mimeType != null) {
            writeApicFrame(frames, imageBytes, mimeType);
        }
        byte[] frameBytes = frames.toByteArray();
        ByteArrayOutputStream tag = new ByteArrayOutputStream();
        tag.write('I');
        tag.write('D');
        tag.write('3');
        tag.write(3);
        tag.write(0); // ID3v2.3
        tag.write(0); // flags
        int size = frameBytes.length;
        tag.write((size >> 21) & 0x7F);
        tag.write((size >> 14) & 0x7F);
        tag.write((size >> 7) & 0x7F);
        tag.write(size & 0x7F);
        tag.write(frameBytes);
        return tag.toByteArray();
    }

    /** A v2.3 text frame, UTF-16 with BOM (the v2.3 way to carry Unicode). */
    private static void writeTextFrame(ByteArrayOutputStream out, String id, String text)
            throws IOException {
        byte[] textBytes = text.getBytes("UTF-16LE");
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        data.write(0x01); // encoding: UTF-16
        data.write(0xFF);
        data.write(0xFE); // BOM (little-endian)
        data.write(textBytes);
        data.write(0x00);
        data.write(0x00); // UTF-16 null terminator
        writeFrame(out, id, data.toByteArray());
    }

    /** A v2.3 APIC frame: encoding 0, MIME, picture type 3, image bytes. */
    private static void writeApicFrame(ByteArrayOutputStream out, byte[] imageBytes, String mimeType)
            throws IOException {
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        data.write(0x00); // encoding: ISO-8859-1 (MIME + description are ASCII)
        data.write(mimeType.getBytes("ISO-8859-1"));
        data.write(0x00); // MIME null terminator
        data.write(0x03); // picture type 3 = Front Cover
        data.write(0x00); // empty description + null terminator
        data.write(imageBytes);
        writeFrame(out, "APIC", data.toByteArray());
    }

    /** One v2.3 frame: 4-byte ID, 4-byte big-endian size, 2-byte flags, data. */
    private static void writeFrame(ByteArrayOutputStream out, String id, byte[] data)
            throws IOException {
        out.write(id.getBytes("ISO-8859-1"));
        int size = data.length;
        out.write((size >> 24) & 0xFF);
        out.write((size >> 16) & 0xFF);
        out.write((size >> 8) & 0xFF);
        out.write(size & 0xFF);
        out.write(0x00);
        out.write(0x00); // flags
        out.write(data);
    }

    /** Fetch a URL's bytes (small files only — covers are tens of KB). */
    private static byte[] fetchBytes(String urlStr, int timeoutMs) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setConnectTimeout(timeoutMs);
        conn.setReadTimeout(timeoutMs);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36");
        conn.connect();
        int status = conn.getResponseCode();
        if (status < 200 || status >= 300) throw new IOException("HTTP " + status);
        try (InputStream in = conn.getInputStream();
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                if (out.size() > 5 * 1024 * 1024) throw new IOException("cover image too large");
            }
            return out.toByteArray();
        } finally {
            conn.disconnect();
        }
    }

    /** "image/jpeg" / "image/png" from the image magic bytes, else null. */
    private static String detectImageMime(byte[] b) {
        if (b == null || b.length < 4) return null;
        if (b[0] == (byte) 0xFF && b[1] == (byte) 0xD8 && b[2] == (byte) 0xFF) return "image/jpeg";
        if (b.length >= 8 && b[0] == (byte) 0x89 && b[1] == (byte) 0x50
            && b[2] == (byte) 0x4E && b[3] == (byte) 0x47) return "image/png";
        return null;
    }
}
