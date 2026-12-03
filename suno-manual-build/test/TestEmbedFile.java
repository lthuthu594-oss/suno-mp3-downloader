package com.suno.mp3downloader.app;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
/** Like TestEmbedCover, but reads title/artist from UTF-8 files. */
public class TestEmbedFile {
    public static void main(String[] args) throws Exception {
        File in = new File(args[0]); File out = new File(args[1]);
        byte[] imageBytes = Files.readAllBytes(new File(args[2]).toPath());
        String title = new String(Files.readAllBytes(new File(args[3]).toPath()), StandardCharsets.UTF_8);
        String artist = new String(Files.readAllBytes(new File(args[4]).toPath()), StandardCharsets.UTF_8);
        Files.copy(in.toPath(), out.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        boolean ok = Id3CoverEmbedder.embedCoverArtBytes(out, imageBytes, title, artist);
        System.out.println("embedCoverArt returned: " + ok);
        System.exit(ok ? 0 : 2);
    }
}
