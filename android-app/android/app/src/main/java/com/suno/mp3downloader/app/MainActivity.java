package com.suno.mp3downloader.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * Registers the app's own Mp3Saver plugin with the Capacitor Bridge.
 *
 * Mp3Saver is part of this app (not an npm package), so `npx cap sync`
 * does not list it in capacitor.plugins.json and the Bridge never loads
 * it on its own. Without this explicit registration,
 * window.Capacitor.Plugins.Mp3Saver is undefined in JavaScript and every
 * download fails with "missing its file-saving plugin".
 *
 * registerPlugin must run BEFORE super.onCreate, because the Bridge (and
 * its plugin list) is created inside super.onCreate.
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(Mp3SaverPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
