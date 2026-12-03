#!/bin/bash
# Manual Suno MP3 Downloader APK build (no Gradle, no GitHub).
# Reproducible: aapt2 + javac + kotlinc + d8 + zipalign + apksigner.
# Usage: ./build-apk.sh   (run from anywhere; paths are absolute)
set -e
export JAVA_HOME=~/jdk21
export PATH=$JAVA_HOME/bin:$PATH:~/android-tools/platform-tools

PKG="com.suno.mp3downloader.app"
VERSION_CODE=7
VERSION_NAME="1.6"
ROOT=~/workspace/suno-manual-build
APP=~/workspace/suno-mp3-downloader/android-app
BUILD=$ROOT/build
STAGE=$ROOT/stage
DEPS=$ROOT/deps
AAPT=~/android-tools/build-tools/36.0.0/aapt2
BT=~/android-tools/build-tools/36.0.0
ANDROID_JAR=~/android-tools/platforms/android-36/android.jar

echo "== 1. merged manifest (package $PKG) =="
mkdir -p $BUILD/merged-manifest $BUILD/flat $BUILD/rjava $BUILD/symbols $BUILD/classes $BUILD/kotlin-classes $BUILD/dex
cat > $BUILD/merged-manifest/AndroidManifest.xml << EOF
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="$PKG">
    <uses-sdk android:minSdkVersion="23" android:targetSdkVersion="35" />
    <uses-permission android:name="android.permission.INTERNET" />
    <permission
        android:name="$PKG.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"
        android:protectionLevel="signature" />
    <uses-permission android:name="$PKG.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" />
    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:supportsRtl="true"
        android:theme="@style/AppTheme"
        android:appComponentFactory="androidx.core.app.CoreComponentFactory">
        <activity
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation"
            android:name=".MainActivity"
            android:label="@string/title_activity_main"
            android:theme="@style/AppTheme.NoActionBarLaunch"
            android:launchMode="singleTask"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="$PKG.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>
        <provider
            android:name="androidx.startup.InitializationProvider"
            android:authorities="$PKG.androidx-startup"
            android:exported="false">
            <meta-data android:name="androidx.emoji2.text.EmojiCompatInitializer" android:value="androidx.startup" />
            <meta-data android:name="androidx.lifecycle.ProcessLifecycleInitializer" android:value="androidx.startup" />
            <meta-data android:name="androidx.profileinstaller.ProfileInstallerInitializer" android:value="androidx.startup" />
        </provider>
        <receiver
            android:name="androidx.profileinstaller.ProfileInstallReceiver"
            android:directBootAware="false"
            android:enabled="true"
            android:exported="true"
            android:permission="android.permission.DUMP">
            <intent-filter><action android:name="androidx.profileinstaller.action.INSTALL_PROFILE" /></intent-filter>
            <intent-filter><action android:name="androidx.profileinstaller.action.SKIP_FILE" /></intent-filter>
            <intent-filter><action android:name="androidx.profileinstaller.action.SAVE_PROFILE" /></intent-filter>
            <intent-filter><action android:name="androidx.profileinstaller.action.BENCHMARK_OPERATION" /></intent-filter>
        </receiver>
    </application>
</manifest>
EOF

echo "== 2b. stage assets (app assets + library assets) =="
# Gradle merges library assets into the APK automatically; aapt2 does not.
# Capacitor's native-bridge.js MUST be in assets/ or the bridge is never
# injected, window.Capacitor stays undefined and the app falls back to the
# web path (this broke v1/v2: "Network error — could not reach the server").
STAGE_ASSETS=$BUILD/stage-assets
rm -rf $STAGE_ASSETS && mkdir -p $STAGE_ASSETS
cp -r $APP/android/app/src/main/assets/* $STAGE_ASSETS/
for libassets in $(find $APP/node_modules/@capacitor -type d -path "*/src/main/assets" 2>/dev/null); do
  cp -r "$libassets"/* $STAGE_ASSETS/ 2>/dev/null
done
echo "staged assets:"; find $STAGE_ASSETS -type f | sed 's|.*/stage-assets/||' | sort | head -20
test -f $STAGE_ASSETS/native-bridge.js || { echo "FATAL: native-bridge.js missing from staged assets"; exit 1; }

echo "== 2. compile resources =="
rm -rf $BUILD/flat && mkdir -p $BUILD/flat
compile_dir() {
  local dir="$1" name="$2"
  if [ -d "$dir" ]; then
    mkdir -p "$BUILD/flat/$name"
    $AAPT compile --dir "$dir" -o "$BUILD/flat/$name/" 2>&1 | head -3
  fi
}
compile_dir "$APP/android/app/src/main/res" "app"
compile_dir "$APP/node_modules/@capacitor/android/capacitor/src/main/res" "capacitor"
for d in $STAGE/*/; do
  if [ -d "${d}res" ]; then compile_dir "${d}res" "$(basename "$d")"; fi
done
echo "flat files: $(find $BUILD/flat -name '*.flat' | wc -l)"

echo "== 3. link resources -> base.apk + R.txt + R.java =="
R_ARGS=""
for f in $(find $BUILD/flat -name "*.flat" | grep -v "/app/" | sort); do R_ARGS="$R_ARGS -R $f"; done
APP_FLATS=$(find $BUILD/flat/app -name "*.flat" | sort)
$AAPT link -o $BUILD/base.apk \
  --manifest $BUILD/merged-manifest/AndroidManifest.xml \
  -I $ANDROID_JAR \
  -A $STAGE_ASSETS \
  --auto-add-overlay \
  --java $BUILD/rjava \
  --output-text-symbols $BUILD/symbols/R.txt \
  --min-sdk-version 23 --target-sdk-version 35 \
  --version-code $VERSION_CODE --version-name "$VERSION_NAME" \
  $R_ARGS $APP_FLATS
echo "base.apk: $(stat -c%s $BUILD/base.apk) bytes"

echo "== 4. generate R.java for all packages =="
python3 ~/workspace/suno-manual-build/gen-rjava.py

echo "== 5. javac (app + capacitor + R) =="
CP=$(find $STAGE -name "classes.jar" | tr '\n' ':')
CP="$CP$(find $DEPS -name "*.jar" ! -name "*sources*" ! -name "*javadoc*" | grep -v "kotlin-compiler" | tr '\n' ':')"
CP="$ANDROID_JAR:$CP"
rm -rf $BUILD/classes && mkdir -p $BUILD/classes
find $APP/android/app/src/main/java -name "*.java" > /tmp/sources.txt
find $APP/node_modules/@capacitor/android/capacitor/src/main/java -name "*.java" >> /tmp/sources.txt
find $BUILD/rjava -name "R.java" >> /tmp/sources.txt
$JAVA_HOME/bin/javac --release 21 -cp "$CP" -d $BUILD/classes @/tmp/sources.txt
echo "javac classes: $(find $BUILD/classes -name '*.class' | wc -l)"

echo "== 6. kotlinc (filesystem plugin) =="
CP2="$BUILD/classes:$(find $STAGE -name 'classes.jar' | tr '\n' ':')$(find $DEPS -name '*.jar' ! -name '*sources*' ! -name '*javadoc*' | grep -v 'kotlin-compiler' | grep -v 'kotlin-reflect' | grep -v 'kotlin-script-runtime' | tr '\n' ':')$ANDROID_JAR"
rm -rf $BUILD/kotlin-classes && mkdir -p $BUILD/kotlin-classes
KT=$APP/node_modules/@capacitor/filesystem/android/src/main/kotlin/com/capacitorjs/plugins/filesystem
T=$ROOT/tools
LAUNCHER=$T/kotlin-compiler-embeddable-1.9.25.jar:$DEPS/org.jetbrains.kotlin/kotlin-stdlib/1.9.25/kotlin-stdlib-1.9.25.jar:$T/kotlin-reflect-1.9.25.jar:$T/kotlin-script-runtime-1.9.25.jar:$T/trove4j-1.0.20200330.jar:$T/kotlin-daemon-embeddable-1.9.25.jar:$DEPS/org.jetbrains/annotations/23.0.0/annotations-23.0.0.jar
$JAVA_HOME/bin/java -cp "$LAUNCHER" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -cp "$CP2" -d $BUILD/kotlin-classes -jvm-target 21 -no-stdlib -no-reflect -nowarn $KT/*.kt
echo "kotlinc classes: $(find $BUILD/kotlin-classes -name '*.class' | wc -l)"

echo "== 7. d8 dex =="
cd $BUILD/classes && $JAVA_HOME/bin/jar --create --file $BUILD/app-classes.jar . 
cd $BUILD/kotlin-classes && $JAVA_HOME/bin/jar --create --file $BUILD/plugin-classes.jar .
rm -rf $BUILD/dex && mkdir -p $BUILD/dex
INPUTS="$BUILD/app-classes.jar $BUILD/plugin-classes.jar"
INPUTS="$INPUTS $(find $STAGE -name 'classes.jar')"
INPUTS="$INPUTS $(find $DEPS -name '*.jar' ! -name '*sources*' ! -name '*javadoc*' | grep -v 'kotlin-compiler')"
$BT/d8 --lib "$ANDROID_JAR" --min-api 23 --output $BUILD/dex $INPUTS 2>&1 | grep -v "^Info" | head -5
echo "dex: $(ls $BUILD/dex/)"

echo "== 8. package + align + sign (release key) =="
cp $BUILD/base.apk $BUILD/unsigned.apk
cd $BUILD/dex && zip -0 -q $BUILD/unsigned.apk classes.dex classes2.dex
$BT/zipalign -f 4 $BUILD/unsigned.apk $BUILD/aligned.apk
$BT/apksigner sign --ks $BUILD/release.keystore --ks-pass pass:suno-release-2026 --key-pass pass:suno-release-2026 \
  --out $BUILD/Suno-MP3-Downloader-v7.apk $BUILD/aligned.apk
echo "APK: $(stat -c%s $BUILD/Suno-MP3-Downloader-v7.apk) bytes"

echo "== 9. verify =="
$BT/apksigner verify $BUILD/Suno-MP3-Downloader-v7.apk && echo "apksigner VERIFY OK"
$AAPT dump badging $BUILD/Suno-MP3-Downloader-v7.apk | grep -E "^package:|^launchable-activity|sdkVersion"
unzip -l $BUILD/Suno-MP3-Downloader-v7.apk | grep -E "assets/native-bridge.js|assets/capacitor.config.json" 
$BT/dexdump $BUILD/dex/classes.dex $BUILD/dex/classes2.dex 2>/dev/null | grep -E "Class descriptor  : 'L(com/suno/mp3downloader/app/(MainActivity|Mp3SaverPlugin)|com/getcapacitor/(Bridge|BridgeActivity));" | sort -u
echo "BUILD DONE: $BUILD/Suno-MP3-Downloader-v7.apk"
