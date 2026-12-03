package com.suno.mp3downloader.app;

import java.io.File;

/**
 * Standalone test for Id3CoverEmbedder (the real code, not a copy).
 * Usage: TestEmbedCover <mp3-in> <mp3-out> <cover-file> [title] [artist]
 * Copies <mp3-in> to <mp3-out>, embeds the cover from <cover-file> (a
 * local image file), and prints whether the artwork was embedded.
 * The URL fetch itself is the same HttpURLConnection GET the MP3
 * download already uses on the phone; this test covers the ID3 tag
 * build + file rewrite with real data.
 */
public class TestEmbedCover {
    public static void main(String[] args) throws Exception {
        if (args.length < 3) {
            System.out.println("usage: TestEmbedCover <mp3-in> <mp3-out> <cover-url> [title] [artist]");
            System.exit(1);
        }
        File in = new File(args[0]);
        File out = new File(args[1]);
        String coverFile = args[2];
        String title = args.length > 3 ? args[3] : null;
        String artist = args.length > 4 ? args[4] : null;
        // copy input to output so the original is untouched
        java.nio.file.Files.copy(in.toPath(), out.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        long before = out.length();
        byte[] imageBytes = java.nio.file.Files.readAllBytes(new File(coverFile).toPath());
        boolean ok = Id3CoverEmbedder.embedCoverArtBytes(out, imageBytes, title, artist);
        System.out.println("embedCoverArt returned: " + ok);
        System.out.println("size before: " + before + " after: " + out.length() + " (delta " + (out.length() - before) + ")");
        System.exit(ok ? 0 : 2);
    }
}
