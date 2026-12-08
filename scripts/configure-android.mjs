import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const androidAppDir = path.resolve(rootDir, 'android', 'app');

if (!fs.existsSync(androidAppDir)) {
  console.error('Android project folder not found. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Patch AndroidManifest.xml with camera, network state, and local Wi-Fi cleartext traffic
const manifestPath = path.join(androidAppDir, 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf-8');

  // Write explicit network_security_config.xml allowing home LAN HTTP and user-installed local HTTPS CA certs
  const xmlDir = path.join(androidAppDir, 'src', 'main', 'res', 'xml');
  if (!fs.existsSync(xmlDir)) fs.mkdirSync(xmlDir, {recursive: true});
  const networkSecurityXml = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors>
            <certificates src="system" />
            <certificates src="user" />
        </trust-anchors>
    </base-config>
</network-security-config>
`;
  fs.writeFileSync(path.join(xmlDir, 'network_security_config.xml'), networkSecurityXml, 'utf-8');

  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"',
    );
  }

  if (!manifest.includes('android:networkSecurityConfig')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:networkSecurityConfig="@xml/network_security_config"',
    );
  }

  if (manifest.includes('android:windowSoftInputMode=')) {
    manifest = manifest.replace(
      /android:windowSoftInputMode="[^"]*"/,
      'android:windowSoftInputMode="adjustNothing"',
    );
  } else {
    manifest = manifest.replace(
      '<activity',
      '<activity\n            android:windowSoftInputMode="adjustNothing"',
    );
  }

  if (!manifest.includes('android:showWhenLocked')) {
    manifest = manifest.replace(
      '<activity',
      '<activity\n            android:showWhenLocked="true"',
    );
  }

  if (!manifest.includes('android:turnScreenOn')) {
    manifest = manifest.replace(
      '<activity',
      '<activity\n            android:turnScreenOn="true"',
    );
  }

  const requiredPermissions = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    '<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />',
    '<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />',
    '<uses-permission android:name="android.permission.CAMERA" />',
    '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
    '<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />',
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    '<uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT" />',
    '<uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />',
    '<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
    '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
    '<uses-permission android:name="android.permission.WAKE_LOCK" />',
    '<uses-permission android:name="android.permission.VIBRATE" />',
    '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />',
  ];

  for (const perm of requiredPermissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace('</manifest>', `    ${perm}\n</manifest>`);
    }
  }

  const receiverDecl =
    '<receiver android:name=".CallActionReceiver" android:exported="false" />';
  if (!manifest.includes('CallActionReceiver')) {
    manifest = manifest.replace('</application>', `        ${receiverDecl}\n    </application>`);
  }

  const bootReceiverDecl = `<receiver android:name=".HowlBootReceiver" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>`;
  if (!manifest.includes('HowlBootReceiver')) {
    manifest = manifest.replace('</application>', `        ${bootReceiverDecl}\n    </application>`);
  }

  const bgServiceDecl = `<service
            android:name=".HowlBackgroundService"
            android:exported="false"
            android:stopWithTask="false"
            android:foregroundServiceType="specialUse">
            <property
                android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="Keep family call and message alerts active while Howl is in background" />
        </service>`;
  if (!manifest.includes('HowlBackgroundService')) {
    manifest = manifest.replace('</application>', `        ${bgServiceDecl}\n    </application>`);
  }

  fs.writeFileSync(manifestPath, manifest, 'utf-8');
  console.log('Updated AndroidManifest.xml with Camera, Microphone, Notifications, Overlay, Boot Recovery, Background Service, CallActionReceiver, adjustNothing, and Home Wi-Fi permissions.');
}

// 2. Copy Howl howling-wolf PNG icons into Android mipmap launcher folders
const icon512 = path.join(rootDir, 'public', 'pwa-512x512.png');
const icon192 = path.join(rootDir, 'public', 'pwa-192x192.png');
const iconMaskable = path.join(rootDir, 'public', 'pwa-maskable-512x512.png');
const resDir = path.join(androidAppDir, 'src', 'main', 'res');

if (fs.existsSync(icon512) && fs.existsSync(resDir)) {
  const mipmapTargets = [
    {dir: 'mipmap-mdpi', src: icon192},
    {dir: 'mipmap-hdpi', src: icon192},
    {dir: 'mipmap-xhdpi', src: icon192},
    {dir: 'mipmap-xxhdpi', src: icon512},
    {dir: 'mipmap-xxxhdpi', src: icon512},
  ];

  for (const {dir, src} of mipmapTargets) {
    const targetDir = path.join(resDir, dir);
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, {recursive: true});
    const sourceFile = fs.existsSync(src) ? src : icon512;
    fs.copyFileSync(sourceFile, path.join(targetDir, 'ic_launcher.png'));
    fs.copyFileSync(sourceFile, path.join(targetDir, 'ic_launcher_round.png'));
    fs.copyFileSync(
      fs.existsSync(iconMaskable) ? iconMaskable : sourceFile,
      path.join(targetDir, 'ic_launcher_foreground.png'),
    );
  }

  // Remove default Capacitor adaptive XML wrappers so our crisp wolf PNG icons render directly
  const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  if (fs.existsSync(anydpiDir)) {
    fs.rmSync(anydpiDir, {recursive: true, force: true});
  }

  console.log('Installed Howl wolf launcher icons across Android mipmap densities.');
}

// 3. Patch MainActivity.java for:
//    - Clean top safe-area inset below status bar/cutout
//    - Auto-hiding bottom Android navigation buttons (sticky immersive mode)
//    - Smooth keyboard (IME) bottom inset so chat stays visible while typing
//    - Native Android notification channel + JS bridge (window.HowlAndroid)
const mainActivityPath = path.join(
  androidAppDir,
  'src',
  'main',
  'java',
  'com',
  'howl',
  'homemessenger',
  'MainActivity.java',
);
if (fs.existsSync(path.dirname(mainActivityPath))) {
  const mainActivityJava = `package com.howl.homemessenger;

import android.Manifest;
import android.app.DownloadManager;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaScannerConnection;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.media.ToneGenerator;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.ProtocolException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
  static final String CHANNEL_ID = "howl_messages_v2";
  static final String CHANNEL_ID_SILENT = "howl_messages_silent_v2";
  static final String CALL_CHANNEL_ID = "howl_call_alerts_v2";
  static final String EXTRA_CHANNEL_ID = "howl_channel_id";
  static final String EXTRA_CALL_ACTION = "howl_call_action";
  static final String EXTRA_CALL_MODE = "howl_call_mode";
  static final String ACTION_DECLINE_CALL = "com.howl.homemessenger.ACTION_DECLINE_CALL";
  static final String ACTION_MUTE_CHANNEL_1H = "com.howl.homemessenger.ACTION_MUTE_CHANNEL_1H";
  static final String ACTION_MUTE_CHANNEL_FOREVER = "com.howl.homemessenger.ACTION_MUTE_CHANNEL_FOREVER";
  static final int CALL_NOTIFICATION_ID = 9001;
  private static final int REQ_POST_NOTIFICATIONS = 1001;
  private static final int REQ_RECORD_AUDIO = 1002;
  private static final int REQ_WEBRTC_MEDIA = 1003;
  static final String PREFS_NAME = "howl_native_prefs";
  private static final String KEY_REQUESTED_NOTIF = "requested_post_notifications_v1";
  static final String KEY_MUTED_CHANNELS = "howl_muted_channels_json";
  static final String KEY_BG_SERVICE_ENABLED = "howl_bg_service_enabled_v1";
  private static final long[] RING_VIBRATION_PATTERN = new long[]{0, 400, 300, 400, 1000};
  private static final long[] MSG_VIBRATION_PATTERN = new long[]{0, 160, 100, 160};
  private static final long MUTE_ONE_HOUR_MS = 60L * 60L * 1000L;

  private static volatile MainActivity activeInstance = null;
  private static volatile String pendingCallActionJson = "";
  private static final Object muteQueueLock = new Object();
  private static JSONArray pendingMuteActions = new JSONArray();

  private final AtomicInteger notificationIdCounter = new AtomicInteger(100);
  private final ExecutorService httpExecutor = Executors.newFixedThreadPool(4);
  private final Handler mainHandler = new Handler(Looper.getMainLooper());
  private volatile String pendingChannelId = "";
  private PermissionRequest pendingWebRtcPermissionRequest = null;
  private boolean imeWasVisible = false;
  private int lastImeBottom = 0;

  private Ringtone activeRingtone = null;
  private ToneGenerator fallbackToneGenerator = null;
  private Runnable ringFallbackLoop = null;
  private boolean isRingingLocally = false;
  private volatile boolean isActivityForeground = false;
  private volatile boolean backgroundServiceEnabled = false;
  private PowerManager.WakeLock callWakeLock = null;

  static int channelNotificationBaseId(String channelId) {
    if (channelId == null || channelId.isEmpty()) return 2000;
    return 2000 + Math.abs(channelId.hashCode() % 5000);
  }

  static String channelNotificationTag(String channelId) {
    return "msg:" + (channelId == null ? "" : channelId.trim());
  }

  static boolean isChannelMutedInPrefs(Context context, String channelId) {
    if (context == null || channelId == null || channelId.trim().isEmpty()) return false;
    try {
      SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
      String raw = prefs.getString(KEY_MUTED_CHANNELS, "{}");
      JSONObject obj = new JSONObject(raw == null || raw.isEmpty() ? "{}" : raw);
      if (!obj.has(channelId)) return false;
      long until = obj.optLong(channelId, 0L);
      return until == -1L || until > System.currentTimeMillis();
    } catch (Throwable ignored) {
      return false;
    }
  }

  static void saveChannelMuteInPrefs(Context context, String channelId, long mutedUntil) {
    if (context == null || channelId == null || channelId.trim().isEmpty()) return;
    try {
      SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
      String raw = prefs.getString(KEY_MUTED_CHANNELS, "{}");
      JSONObject obj = new JSONObject(raw == null || raw.isEmpty() ? "{}" : raw);
      if (mutedUntil == 0L) {
        obj.remove(channelId);
      } else {
        obj.put(channelId, mutedUntil);
      }
      prefs.edit().putString(KEY_MUTED_CHANNELS, obj.toString()).apply();
    } catch (Throwable ignored) {}
  }

  static void cancelChannelNotificationsInternal(Context context, String channelId) {
    if (context == null || channelId == null || channelId.trim().isEmpty()) return;
    String tag = channelNotificationTag(channelId);
    try {
      NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
      if (nm != null) {
        nm.cancel(tag, channelNotificationBaseId(channelId));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          StatusBarNotification[] active = nm.getActiveNotifications();
          if (active != null) {
            for (StatusBarNotification sbn : active) {
              if (sbn != null && tag.equals(sbn.getTag())) {
                nm.cancel(sbn.getTag(), sbn.getId());
              }
            }
          }
        }
      }
    } catch (Throwable ignored) {}
  }

  static void handleMuteFromReceiver(Context context, String channelId, boolean forever) {
    if (context == null) return;
    String cleanCh = channelId == null ? "" : channelId.trim();
    if (cleanCh.isEmpty()) return;

    long mutedUntil = forever ? -1L : (System.currentTimeMillis() + MUTE_ONE_HOUR_MS);
    saveChannelMuteInPrefs(context, cleanCh, mutedUntil);
    cancelChannelNotificationsInternal(context, cleanCh);

    try {
      JSONObject entry = new JSONObject();
      entry.put("channelId", cleanCh);
      entry.put("mutedUntil", mutedUntil);
      synchronized (muteQueueLock) {
        pendingMuteActions.put(entry);
      }
    } catch (Throwable ignored) {}

    final String toastMsg = forever ? "Chat muted" : "Muted for 1 hour";
    new Handler(Looper.getMainLooper()).post(() -> {
      try {
        Toast.makeText(context.getApplicationContext(), toastMsg, Toast.LENGTH_SHORT).show();
      } catch (Throwable ignored) {}
    });

    MainActivity instance = activeInstance;
    if (instance != null && !instance.isFinishing() && !instance.isDestroyed()) {
      instance.runOnUiThread(() -> {
        try {
          if (instance.getBridge() != null && instance.getBridge().getWebView() != null) {
            instance.getBridge().getWebView().evaluateJavascript(
                "window.dispatchEvent(new Event('howl:mute-action'));",
                null
            );
          }
        } catch (Throwable ignored) {}
      });
    }
  }

  static void pulseBackgroundWebView() {
    MainActivity instance = activeInstance;
    if (instance == null || instance.isFinishing() || instance.isDestroyed()) return;
    if (!instance.backgroundServiceEnabled) return;
    instance.runOnUiThread(() -> {
      try {
        if (instance.isFinishing() || instance.isDestroyed() || instance.getBridge() == null) return;
        WebView webView = instance.getBridge().getWebView();
        if (webView == null) return;
        if (!instance.isActivityForeground || instance.isDeviceLockedOrScreenOff()) {
          webView.onResume();
          webView.resumeTimers();
          webView.evaluateJavascript(
              "window.dispatchEvent(new Event('howl:bg-heartbeat'));",
              null
          );
        }
      } catch (Throwable ignored) {}
    });
  }

  static void notifyNetworkRestored() {
    MainActivity instance = activeInstance;
    if (instance == null || instance.isFinishing() || instance.isDestroyed()) return;
    instance.runOnUiThread(() -> {
      try {
        if (instance.isFinishing() || instance.isDestroyed() || instance.getBridge() == null) return;
        WebView webView = instance.getBridge().getWebView();
        if (webView != null) {
          webView.onResume();
          webView.resumeTimers();
          webView.evaluateJavascript(
              "window.dispatchEvent(new Event('howl:bg-network'));",
              null
          );
        }
      } catch (Throwable ignored) {}
    });
  }

  static void handleDeclineFromReceiver(Context context, String channelId, String mode) {
    try {
      NotificationManagerCompat.from(context).cancel(CALL_NOTIFICATION_ID);
    } catch (Throwable ignored) {}

    String cleanCh = channelId == null ? "" : channelId.trim();
    String cleanMode = "video".equals(mode) ? "video" : "audio";
    try {
      JSONObject payload = new JSONObject();
      payload.put("action", "decline");
      payload.put("channelId", cleanCh);
      payload.put("mode", cleanMode);
      pendingCallActionJson = payload.toString();
    } catch (Throwable ignored) {}

    MainActivity instance = activeInstance;
    if (instance != null && !instance.isFinishing() && !instance.isDestroyed()) {
      instance.runOnUiThread(() -> {
        instance.stopNativeRingtoneInternal();
        instance.notifyWebOfPendingChannel();
      });
    }
  }

  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    activeInstance = this;
    try {
      SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
      backgroundServiceEnabled = prefs.getBoolean(KEY_BG_SERVICE_ENABLED, false);
    } catch (Throwable ignored) {}
    createNotificationChannel();
    requestPostNotificationsOnceIfNeeded();
    captureChannelFromIntent(getIntent());
    configureSystemBars();
    neutralizeCapacitorInsets();
    attachNotificationBridge();
  }

  @Override
  public void onDestroy() {
    isActivityForeground = false;
    stopNativeRingtoneInternal();
    try {
      if (callWakeLock != null && callWakeLock.isHeld()) {
        callWakeLock.release();
      }
      callWakeLock = null;
    } catch (Throwable ignored) {}
    // Keep HowlBackgroundService alive if signed in; only stop it on explicit Sign Out
    if (activeInstance == this) {
      activeInstance = null;
    }
    httpExecutor.shutdownNow();
    super.onDestroy();
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    captureChannelFromIntent(intent);
    notifyWebOfPendingChannel();
  }

  @Override
  public void onResume() {
    super.onResume();
    isActivityForeground = true;
    // Never leave a pop-down call notification visible once the app / calling screen is in front
    try {
      NotificationManagerCompat.from(this).cancel(CALL_NOTIFICATION_ID);
    } catch (Throwable ignored) {}
    neutralizeCapacitorInsets();
    if (!imeWasVisible) {
      hideNavigationBar();
    }
    notifyWebOfPendingChannel();
  }

  @Override
  public void onPause() {
    isActivityForeground = false;
    super.onPause();
    keepWebViewAliveInBackground();
  }

  @Override
  public void onStop() {
    isActivityForeground = false;
    super.onStop();
    keepWebViewAliveInBackground();
  }

  private void keepWebViewAliveInBackground() {
    if (!backgroundServiceEnabled || isFinishing() || isDestroyed()) return;
    try {
      if (getBridge() != null) {
        WebView webView = getBridge().getWebView();
        if (webView != null) {
          webView.onResume();
          webView.resumeTimers();
        }
      }
    } catch (Throwable ignored) {}
  }

  private boolean hasOverlayPermissionInternal() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
      return true;
    }
    try {
      return Settings.canDrawOverlays(this);
    } catch (Throwable ignored) {
      return false;
    }
  }

  private boolean isIgnoringBatteryOptimizationsInternal() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
      return true;
    }
    try {
      PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
      return pm == null || pm.isIgnoringBatteryOptimizations(getPackageName());
    } catch (Throwable ignored) {
      return true;
    }
  }

  @SuppressWarnings("deprecation")
  private void applyShowOnLockScreenFlags(boolean active) {
    if (isFinishing() || isDestroyed()) return;
    try {
      if (active) {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
          setShowWhenLocked(true);
          setTurnScreenOn(true);
        } else {
          getWindow().addFlags(
              WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                  | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
          );
        }
      } else {
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
          setShowWhenLocked(false);
          setTurnScreenOn(false);
        } else {
          getWindow().clearFlags(
              WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                  | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
          );
        }
      }
    } catch (Throwable ignored) {}
  }

  @SuppressWarnings("deprecation")
  private void acquireCallScreenWakeLock() {
    try {
      PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
      if (pm == null) return;
      if (callWakeLock != null && callWakeLock.isHeld()) {
        callWakeLock.release();
      }
      callWakeLock = pm.newWakeLock(
          PowerManager.SCREEN_BRIGHT_WAKE_LOCK
              | PowerManager.ACQUIRE_CAUSES_WAKEUP
              | PowerManager.ON_AFTER_RELEASE,
          "Howl:IncomingCallWakeLock"
      );
      callWakeLock.setReferenceCounted(false);
      callWakeLock.acquire(15000L);
    } catch (Throwable ignored) {}
  }

  private boolean isDeviceLockedOrScreenOff() {
    try {
      PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
      if (pm != null && !pm.isInteractive()) {
        return true;
      }
      KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
      if (km != null && km.isKeyguardLocked()) {
        return true;
      }
    } catch (Throwable ignored) {}
    return false;
  }

  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (hasFocus && !imeWasVisible) {
      hideNavigationBar();
    }
  }

  private void requestPostNotificationsOnceIfNeeded() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
    if (hasNotificationPermission()) return;
    try {
      SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
      if (prefs.getBoolean(KEY_REQUESTED_NOTIF, false)) return;
      prefs.edit().putBoolean(KEY_REQUESTED_NOTIF, true).apply();
      ActivityCompat.requestPermissions(
          this,
          new String[]{Manifest.permission.POST_NOTIFICATIONS},
          REQ_POST_NOTIFICATIONS
      );
    } catch (Throwable ignored) {}
  }

  private Vibrator getDeviceVibrator() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
        if (vm != null) return vm.getDefaultVibrator();
      }
      return (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
    } catch (Throwable ignored) {
      return null;
    }
  }

  private void startNativeRingtoneInternal() {
    if (isFinishing() || isDestroyed()) return;
    if (isRingingLocally) return;
    isRingingLocally = true;

    // 1) Repeating vibration waveform [0, 400, 300, 400, 1000]
    try {
      Vibrator vibrator = getDeviceVibrator();
      if (vibrator != null && vibrator.hasVibrator()) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          vibrator.vibrate(VibrationEffect.createWaveform(RING_VIBRATION_PATTERN, 0));
        } else {
          vibrator.vibrate(RING_VIBRATION_PATTERN, 0);
        }
      }
    } catch (Throwable ignored) {}

    // 2) Looping system ringtone (RingtoneManager.TYPE_RINGTONE + USAGE_NOTIFICATION_RINGTONE)
    boolean startedRingtone = false;
    try {
      Uri ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
      if (ringUri != null) {
        Ringtone ringtone = RingtoneManager.getRingtone(getApplicationContext(), ringUri);
        if (ringtone != null) {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            ringtone.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            );
          }
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            ringtone.setLooping(true);
          }
          ringtone.play();
          activeRingtone = ringtone;
          startedRingtone = true;
          if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            ringFallbackLoop = new Runnable() {
              @Override
              public void run() {
                if (!isRingingLocally || activeRingtone == null) return;
                try {
                  if (!activeRingtone.isPlaying()) {
                    activeRingtone.play();
                  }
                } catch (Throwable ignored) {}
                mainHandler.postDelayed(this, 2200);
              }
            };
            mainHandler.postDelayed(ringFallbackLoop, 2200);
          }
        }
      }
    } catch (Throwable ignored) {}

    // 3) Fallback to ToneGenerator(STREAM_RING) if system ringtone could not start
    if (!startedRingtone) {
      try {
        fallbackToneGenerator = new ToneGenerator(AudioManager.STREAM_RING, 85);
        ringFallbackLoop = new Runnable() {
          @Override
          public void run() {
            if (!isRingingLocally || fallbackToneGenerator == null) return;
            try {
              fallbackToneGenerator.startTone(ToneGenerator.TONE_SUP_RINGTONE, 900);
            } catch (Throwable ignored) {}
            mainHandler.postDelayed(this, 2100);
          }
        };
        mainHandler.post(ringFallbackLoop);
      } catch (Throwable ignored) {}
    }
  }

  private void stopNativeRingtoneInternal() {
    isRingingLocally = false;
    if (ringFallbackLoop != null) {
      mainHandler.removeCallbacks(ringFallbackLoop);
      ringFallbackLoop = null;
    }
    if (activeRingtone != null) {
      try {
        activeRingtone.stop();
      } catch (Throwable ignored) {}
      activeRingtone = null;
    }
    if (fallbackToneGenerator != null) {
      try {
        fallbackToneGenerator.stopTone();
        fallbackToneGenerator.release();
      } catch (Throwable ignored) {}
      fallbackToneGenerator = null;
    }
    try {
      Vibrator vibrator = getDeviceVibrator();
      if (vibrator != null) {
        vibrator.cancel();
      }
    } catch (Throwable ignored) {}
  }

  private void createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      NotificationManager manager = getSystemService(NotificationManager.class);
      if (manager != null) {
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Howl Family Messages",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("Alerts for incoming private household messages and photos");
        channel.enableVibration(true);
        channel.setVibrationPattern(MSG_VIBRATION_PATTERN);
        channel.enableLights(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        AudioAttributes msgAudioAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        Uri msgSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        if (msgSoundUri != null) {
          channel.setSound(msgSoundUri, msgAudioAttrs);
        }
        manager.createNotificationChannel(channel);

        NotificationChannel silentChannel = new NotificationChannel(
            CHANNEL_ID_SILENT,
            "Howl Silent Messages",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        silentChannel.setDescription("Visual message alerts when Howl alert sound is turned off");
        silentChannel.setSound(null, null);
        silentChannel.enableVibration(false);
        silentChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(silentChannel);

        NotificationChannel callChannel = new NotificationChannel(
            CALL_CHANNEL_ID,
            "Howl Incoming Calls",
            NotificationManager.IMPORTANCE_HIGH
        );
        callChannel.setDescription("High-priority heads-up alerts with Answer and Decline buttons for incoming voice and video calls");
        callChannel.enableVibration(true);
        callChannel.setVibrationPattern(RING_VIBRATION_PATTERN);
        callChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        try {
          callChannel.setBypassDnd(true);
        } catch (Throwable ignored) {}
        AudioAttributes callAudioAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        if (ringtoneUri != null) {
          callChannel.setSound(ringtoneUri, callAudioAttrs);
        }
        manager.createNotificationChannel(callChannel);
      }
    }
  }

  private void captureChannelFromIntent(Intent intent) {
    if (intent == null) return;
    String chId = intent.getStringExtra(EXTRA_CHANNEL_ID);
    String callAction = intent.getStringExtra(EXTRA_CALL_ACTION);
    String callMode = intent.getStringExtra(EXTRA_CALL_MODE);

    if (callAction != null && !callAction.trim().isEmpty()) {
      String cleanAction = callAction.trim();
      String cleanCh = chId == null ? "" : chId.trim();
      String cleanMode = "video".equals(callMode) ? "video" : "audio";
      if (!"open".equals(cleanAction)) {
        stopNativeRingtoneInternal();
      }
      try {
        NotificationManagerCompat.from(this).cancel(CALL_NOTIFICATION_ID);
      } catch (Throwable ignored) {}
      try {
        JSONObject payload = new JSONObject();
        payload.put("action", cleanAction);
        payload.put("channelId", cleanCh);
        payload.put("mode", cleanMode);
        pendingCallActionJson = payload.toString();
      } catch (Throwable ignored) {}
      if (!"decline".equals(cleanAction) && !cleanCh.isEmpty()) {
        pendingChannelId = cleanCh;
      }
      intent.removeExtra(EXTRA_CALL_ACTION);
      intent.removeExtra(EXTRA_CALL_MODE);
      intent.removeExtra(EXTRA_CHANNEL_ID);
      return;
    }

    if (chId != null && !chId.trim().isEmpty()) {
      pendingChannelId = chId.trim();
      intent.removeExtra(EXTRA_CHANNEL_ID);
    }
  }

  private void notifyWebOfPendingChannel() {
    boolean hasCh = pendingChannelId != null && !pendingChannelId.isEmpty();
    boolean hasCall = pendingCallActionJson != null && !pendingCallActionJson.isEmpty();
    boolean hasMute;
    synchronized (muteQueueLock) {
      hasMute = pendingMuteActions.length() > 0;
    }
    if (!hasCh && !hasCall && !hasMute) return;
    runOnUiThread(() -> {
      if (getBridge() == null) return;
      WebView webView = getBridge().getWebView();
      if (webView != null) {
        if (hasCh) {
          webView.evaluateJavascript(
              "window.dispatchEvent(new Event('howl:pending-channel'));",
              null
          );
        }
        if (hasCall) {
          webView.evaluateJavascript(
              "window.dispatchEvent(new Event('howl:call-action'));",
              null
          );
        }
        if (hasMute) {
          webView.evaluateJavascript(
              "window.dispatchEvent(new Event('howl:mute-action'));",
              null
          );
        }
      }
    });
  }

  private void notifyWebOfImeChange(boolean visible, int heightPx) {
    if (isFinishing() || isDestroyed()) return;
    runOnUiThread(() -> {
      if (isFinishing() || isDestroyed() || getBridge() == null) return;
      WebView webView = getBridge().getWebView();
      if (webView != null) {
        String js = "window.dispatchEvent(new CustomEvent('howl:ime-change', { detail: { visible: "
            + (visible ? "true" : "false")
            + ", height: "
            + heightPx
            + " } }));";
        webView.evaluateJavascript(js, null);
      }
    });
  }

  private void attachNotificationBridge() {
    if (getBridge() == null) return;
    WebView webView = getBridge().getWebView();
    if (webView != null) {
      webView.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
      webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
      webView.addJavascriptInterface(new HowlAndroidBridge(), "HowlAndroid");
      final WebChromeClient existingChrome = webView.getWebChromeClient();
      webView.setWebChromeClient(new WebChromeClient() {
        @Override
        public void onPermissionRequest(final PermissionRequest request) {
          runOnUiThread(() -> {
            if (isFinishing() || isDestroyed() || request == null) return;
            String[] resources = request.getResources();
            java.util.List<String> neededAndroidPerms = new java.util.ArrayList<>();
            for (String res : resources) {
              if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)
                  && ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
                      != PackageManager.PERMISSION_GRANTED) {
                neededAndroidPerms.add(Manifest.permission.RECORD_AUDIO);
              }
              if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)
                  && ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                      != PackageManager.PERMISSION_GRANTED) {
                neededAndroidPerms.add(Manifest.permission.CAMERA);
              }
            }
            if (neededAndroidPerms.isEmpty()) {
              request.grant(resources);
            } else {
              if (pendingWebRtcPermissionRequest != null) {
                try {
                  pendingWebRtcPermissionRequest.deny();
                } catch (Throwable ignored) {}
              }
              pendingWebRtcPermissionRequest = request;
              ActivityCompat.requestPermissions(
                  MainActivity.this,
                  neededAndroidPerms.toArray(new String[0]),
                  REQ_WEBRTC_MEDIA
              );
            }
          });
        }

        @Override
        public boolean onShowFileChooser(
            WebView view,
            android.webkit.ValueCallback<Uri[]> filePathCallback,
            FileChooserParams fileChooserParams
        ) {
          if (existingChrome != null) {
            return existingChrome.onShowFileChooser(view, filePathCallback, fileChooserParams);
          }
          return super.onShowFileChooser(view, filePathCallback, fileChooserParams);
        }
      });
      webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
        try {
          if (url == null || url.isEmpty()) return;
          if (url.startsWith("http://") || url.startsWith("https://")) {
            String guessedName = URLUtil.guessFileName(url, contentDisposition, mimeType);
            enqueueUrlDownload(guessedName, mimeType, url);
          }
        } catch (Throwable ignored) {
          // Never crash on download listener errors
        }
      });
    }
  }

  @Override
  public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    if (requestCode == REQ_WEBRTC_MEDIA && pendingWebRtcPermissionRequest != null) {
      final PermissionRequest req = pendingWebRtcPermissionRequest;
      pendingWebRtcPermissionRequest = null;
      boolean allGranted = grantResults != null && grantResults.length > 0;
      if (allGranted) {
        for (int res : grantResults) {
          if (res != PackageManager.PERMISSION_GRANTED) {
            allGranted = false;
            break;
          }
        }
      }
      final boolean granted = allGranted;
      runOnUiThread(() -> {
        try {
          if (granted) {
            req.grant(req.getResources());
          } else {
            req.deny();
          }
        } catch (Throwable ignored) {
          // Ignore already-settled permission request
        }
      });
    }
  }

  private String sanitizeFileName(String raw) {
    String name = (raw == null || raw.trim().isEmpty()) ? "howl-file" : raw.trim();
    name = name.replaceAll("[/\\\\\\\\:*?\\"<>|\\r\\n]+", "_").trim();
    if (name.isEmpty()) name = "howl-file";
    if (name.length() > 120) name = name.substring(0, 120);
    return name;
  }

  private void showDownloadToast(String message) {
    runOnUiThread(() -> {
      if (!isFinishing() && !isDestroyed()) {
        Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
      }
    });
  }

  private boolean isSafeHttpUrl(String rawUrl) {
    if (rawUrl == null) return false;
    String trimmed = rawUrl.trim();
    return trimmed.startsWith("http://") || trimmed.startsWith("https://");
  }

  private boolean isPrivateLanHost(String host) {
    if (host == null) return false;
    String h = host.trim().toLowerCase();
    if (h.isEmpty()) return false;
    if (h.equals("localhost") || h.startsWith("127.") || h.startsWith("192.168.") || h.startsWith("10.")) {
      return true;
    }
    if (h.endsWith(".local") || h.endsWith(".lan")) {
      return true;
    }
    if (h.startsWith("172.")) {
      String[] parts = h.split("\\\\.");
      if (parts.length == 4) {
        try {
          int second = Integer.parseInt(parts[1]);
          if (second >= 16 && second <= 31) return true;
        } catch (NumberFormatException ignored) {
          // Not a numeric IPv4
        }
      }
    }
    return false;
  }

  @SuppressWarnings("deprecation")
  private Network findActiveWifiNetwork() {
    try {
      ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
      if (cm == null) return null;
      Network[] networks = cm.getAllNetworks();
      if (networks == null) return null;
      Network fallbackWifi = null;
      for (Network net : networks) {
        if (net == null) continue;
        NetworkCapabilities caps = cm.getNetworkCapabilities(net);
        if (caps == null) continue;
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
          if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            return net;
          }
          if (fallbackWifi == null) {
            fallbackWifi = net;
          }
        }
      }
      return fallbackWifi;
    } catch (Throwable ignored) {
      return null;
    }
  }

  private HttpURLConnection openConnectionForUrl(URL url, boolean preferWifiNetwork) throws Exception {
    if (preferWifiNetwork && isPrivateLanHost(url.getHost())) {
      Network wifiNet = findActiveWifiNetwork();
      if (wifiNet != null) {
        return (HttpURLConnection) wifiNet.openConnection(url);
      }
    }
    return (HttpURLConnection) url.openConnection();
  }

  private String readStreamUtf8(InputStream stream) throws Exception {
    if (stream == null) return "";
    try (BufferedInputStream bis = new BufferedInputStream(stream);
         ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
      byte[] buf = new byte[8192];
      int total = 0;
      int maxBytes = 16 * 1024 * 1024;
      int read;
      while ((read = bis.read(buf)) != -1) {
        total += read;
        if (total > maxBytes) break;
        baos.write(buf, 0, read);
      }
      return baos.toString(StandardCharsets.UTF_8.name());
    }
  }

  private void deliverNativeHttpResult(String requestId, JSONObject payload) {
    if (isFinishing() || isDestroyed()) return;
    try {
      final String safeId = JSONObject.quote(requestId == null ? "" : requestId);
      final String safePayload = JSONObject.quote(payload.toString())
          .replace("\\u2028", "\\\\u2028")
          .replace("\\u2029", "\\\\u2029");
      runOnUiThread(() -> {
        try {
          if (isFinishing() || isDestroyed() || getBridge() == null) return;
          WebView webView = getBridge().getWebView();
          if (webView != null) {
            String js = "window.__howlNativeHttpResolve && window.__howlNativeHttpResolve("
                + safeId + ", " + safePayload + ");";
            webView.evaluateJavascript(js, null);
          }
        } catch (Throwable ignored) {
          // Never crash on WebView callback delivery
        }
      });
    } catch (Throwable ignored) {
      // Never crash on payload serialization
    }
  }

  private JSONObject buildHttpErrorPayload(String message) {
    JSONObject obj = new JSONObject();
    try {
      obj.put("ok", false);
      obj.put("status", 0);
      obj.put("contentType", "");
      obj.put("text", "");
      obj.put("error", message == null ? "Network error" : message);
    } catch (Throwable ignored) {
      // Ignore JSON error
    }
    return obj;
  }

  private void deliverDiscoveryResult(String requestId, JSONArray servers) {
    if (isFinishing() || isDestroyed()) return;
    try {
      final String safeId = JSONObject.quote(requestId == null ? "" : requestId);
      final String safePayload = JSONObject.quote(servers.toString())
          .replace("\\u2028", "\\\\u2028")
          .replace("\\u2029", "\\\\u2029");
      runOnUiThread(() -> {
        try {
          if (isFinishing() || isDestroyed() || getBridge() == null) return;
          WebView webView = getBridge().getWebView();
          if (webView != null) {
            String js = "window.__howlDiscoveryResolve && window.__howlDiscoveryResolve("
                + safeId + ", " + safePayload + ");";
            webView.evaluateJavascript(js, null);
          }
        } catch (Throwable ignored) {
          // Never crash on WebView discovery callback delivery
        }
      });
    } catch (Throwable ignored) {
      // Ignore serialization error
    }
  }

  private String getWifiIpv4Prefix() {
    try {
      ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
      Network wifiNet = findActiveWifiNetwork();
      if (cm == null || wifiNet == null) return null;
      LinkProperties props = cm.getLinkProperties(wifiNet);
      if (props == null) return null;
      for (LinkAddress la : props.getLinkAddresses()) {
        InetAddress addr = la.getAddress();
        if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
          String ip = addr.getHostAddress();
          if (ip != null) {
            String[] parts = ip.split("\\\\.");
            if (parts.length == 4) {
              return parts[0] + "." + parts[1] + "." + parts[2];
            }
          }
        }
      }
    } catch (Throwable ignored) {
      // Fall through
    }
    return null;
  }

  private boolean enqueueUrlDownload(String fileName, String mimeType, String url) {
    try {
      String safeName = sanitizeFileName(fileName);
      String safeMime = (mimeType == null || mimeType.trim().isEmpty())
          ? "application/octet-stream"
          : mimeType.trim();
      DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
      request.setTitle(safeName);
      request.setDescription("Downloading from Howl");
      request.setMimeType(safeMime);
      request.setNotificationVisibility(
          DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
      );
      request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName);
      DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
      if (dm != null) {
        dm.enqueue(request);
        showDownloadToast("Saving to Downloads: " + safeName);
        return true;
      }
    } catch (Throwable ignored) {
      // Fall through to failure
    }
    return false;
  }

  private boolean hasNotificationPermission() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      return NotificationManagerCompat.from(this).areNotificationsEnabled();
    }
    return ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
        == PackageManager.PERMISSION_GRANTED;
  }

  private class HowlAndroidBridge {
    @JavascriptInterface
    public String getNotificationStatus() {
      if (hasNotificationPermission()) {
        return "granted";
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        return "prompt";
      }
      return "denied";
    }

    @JavascriptInterface
    public void requestNotificationPermission() {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasNotificationPermission()) {
        runOnUiThread(() -> ActivityCompat.requestPermissions(
            MainActivity.this,
            new String[]{Manifest.permission.POST_NOTIFICATIONS},
            REQ_POST_NOTIFICATIONS
        ));
      }
    }

    @JavascriptInterface
    public String getMicrophoneStatus() {
      return ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
          == PackageManager.PERMISSION_GRANTED
          ? "granted"
          : "prompt";
    }

    @JavascriptInterface
    public void requestMicrophonePermission() {
      if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
          != PackageManager.PERMISSION_GRANTED) {
        runOnUiThread(() -> ActivityCompat.requestPermissions(
            MainActivity.this,
            new String[]{Manifest.permission.RECORD_AUDIO},
            REQ_RECORD_AUDIO
        ));
      }
    }

    @JavascriptInterface
    public String consumePendingChannel() {
      String ch = pendingChannelId;
      pendingChannelId = "";
      return ch == null ? "" : ch;
    }

    @JavascriptInterface
    public String consumePendingCallAction() {
      String payload = pendingCallActionJson;
      pendingCallActionJson = "";
      return payload == null ? "" : payload;
    }

    @JavascriptInterface
    public void setCallWakeLock(boolean active) {
      runOnUiThread(() -> applyShowOnLockScreenFlags(active));
    }

    @JavascriptInterface
    public void startNativeRingtone() {
      runOnUiThread(() -> startNativeRingtoneInternal());
    }

    @JavascriptInterface
    public void stopNativeRingtone() {
      runOnUiThread(() -> stopNativeRingtoneInternal());
    }

    @JavascriptInterface
    public boolean isAppVisibleToUser() {
      return isActivityForeground && !isDeviceLockedOrScreenOff();
    }

    @JavascriptInterface
    public void syncMutedChannels(String mutedChannelsJson) {
      try {
        String safeJson = (mutedChannelsJson == null || mutedChannelsJson.trim().isEmpty())
            ? "{}"
            : mutedChannelsJson.trim();
        new JSONObject(safeJson);
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putString(KEY_MUTED_CHANNELS, safeJson)
            .apply();
      } catch (Throwable ignored) {}
    }

    @JavascriptInterface
    public String consumePendingMuteActions() {
      synchronized (muteQueueLock) {
        if (pendingMuteActions.length() == 0) {
          return "[]";
        }
        String json = pendingMuteActions.toString();
        pendingMuteActions = new JSONArray();
        return json;
      }
    }

    @JavascriptInterface
    public void cancelChannelNotifications(String channelId) {
      cancelChannelNotificationsInternal(MainActivity.this, channelId);
    }

    @JavascriptInterface
    public boolean canDrawOverlays() {
      return hasOverlayPermissionInternal();
    }

    @JavascriptInterface
    public void requestOverlayPermission() {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !hasOverlayPermissionInternal()) {
        runOnUiThread(() -> {
          if (isFinishing() || isDestroyed()) return;
          try {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
          } catch (Throwable ignored) {}
        });
      }
    }

    @JavascriptInterface
    public boolean canUseFullScreenIntent() {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        return true;
      }
      try {
        NotificationManager nm = getSystemService(NotificationManager.class);
        return nm == null || nm.canUseFullScreenIntent();
      } catch (Throwable ignored) {
        return true;
      }
    }

    @JavascriptInterface
    public void requestFullScreenIntentPermission() {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return;
      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        try {
          Intent intent = new Intent(
              Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
              Uri.parse("package:" + getPackageName())
          );
          intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
          startActivity(intent);
        } catch (Throwable err) {
          try {
            Intent fallback = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getPackageName())
            );
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(fallback);
          } catch (Throwable ignored) {}
        }
      });
    }

    @JavascriptInterface
    public boolean isIgnoringBatteryOptimizations() {
      return isIgnoringBatteryOptimizationsInternal();
    }

    @JavascriptInterface
    public void requestIgnoreBatteryOptimizations() {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isIgnoringBatteryOptimizationsInternal()) {
        runOnUiThread(() -> {
          if (isFinishing() || isDestroyed()) return;
          try {
            Intent intent = new Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
          } catch (Throwable err) {
            try {
              Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
              fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
              startActivity(fallback);
            } catch (Throwable ignored) {}
          }
        });
      }
    }

    @JavascriptInterface
    public void openAppBatterySettings() {
      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        try {
          Intent intent = new Intent(
              Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
              Uri.parse("package:" + getPackageName())
          );
          intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
          startActivity(intent);
        } catch (Throwable ignored) {}
      });
    }

    @JavascriptInterface
    public void setBackgroundCallService(boolean active) {
      backgroundServiceEnabled = active;
      try {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_BG_SERVICE_ENABLED, active)
            .apply();
      } catch (Throwable ignored) {}
      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        try {
          Intent serviceIntent = new Intent(MainActivity.this, HowlBackgroundService.class);
          if (active) {
            ContextCompat.startForegroundService(MainActivity.this, serviceIntent);
          } else {
            stopService(serviceIntent);
          }
        } catch (Throwable ignored) {}
      });
    }

    @JavascriptInterface
    public boolean bringToFrontForCall(String channelId, String mode) {
      if (isFinishing() || isDestroyed()) return false;
      final String safeChannel = channelId == null ? "" : channelId.trim();
      final String safeMode = "video".equals(mode) ? "video" : "audio";

      // Clear any lingering call notification so no pop-down overlaps the call screen
      try {
        NotificationManagerCompat.from(MainActivity.this).cancel(CALL_NOTIFICATION_ID);
      } catch (Throwable ignored) {}

      boolean lockedOrScreenOff = isDeviceLockedOrScreenOff();

      // Already visible in foreground AND unlocked — calling screen renders directly on top
      if (isActivityForeground && !lockedOrScreenOff) {
        runOnUiThread(() -> applyShowOnLockScreenFlags(true));
        return true;
      }

      // Howl was the top activity when the screen turned off/locked — wake screen directly over lock screen
      if (isActivityForeground && lockedOrScreenOff) {
        acquireCallScreenWakeLock();
        runOnUiThread(() -> applyShowOnLockScreenFlags(true));
        return true;
      }

      // Backgrounded (another app, home screen, or screen off):
      // Direct background launch requires SYSTEM_ALERT_WINDOW on Android 10+.
      // If not granted yet, return false so FullScreenIntent wakes a locked/off screen cleanly.
      if (!hasOverlayPermissionInternal()) {
        return false;
      }

      acquireCallScreenWakeLock();

      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        try {
          applyShowOnLockScreenFlags(true);

          // Do NOT force requestDismissKeyguard() here so PIN/pattern keypad never covers Answer/Decline
          Intent launchIntent = new Intent(MainActivity.this, MainActivity.class);
          launchIntent.addFlags(
              Intent.FLAG_ACTIVITY_NEW_TASK
                  | Intent.FLAG_ACTIVITY_SINGLE_TOP
                  | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                  | Intent.FLAG_ACTIVITY_CLEAR_TOP
          );
          if (!safeChannel.isEmpty()) {
            launchIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
          }
          launchIntent.putExtra(EXTRA_CALL_ACTION, "open");
          launchIntent.putExtra(EXTRA_CALL_MODE, safeMode);
          startActivity(launchIntent);
        } catch (Throwable ignored) {}
      });
      return true;
    }

    @JavascriptInterface
    public boolean saveFileFromUrl(String fileName, String mimeType, String url) {
      if (isFinishing() || isDestroyed() || url == null || url.trim().isEmpty()) {
        return false;
      }
      return enqueueUrlDownload(fileName, mimeType, url.trim());
    }

    @JavascriptInterface
    public boolean saveFileFromBase64(String fileName, String mimeType, String base64Data) {
      if (isFinishing() || isDestroyed() || base64Data == null || base64Data.isEmpty()) {
        return false;
      }
      final String safeName = sanitizeFileName(fileName);
      final String safeMime = (mimeType == null || mimeType.trim().isEmpty())
          ? "application/octet-stream"
          : mimeType.trim();

      new Thread(() -> {
        try {
          byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
            values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (itemUri == null) {
              showDownloadToast("Could not save " + safeName);
              return;
            }
            try (OutputStream out = resolver.openOutputStream(itemUri)) {
              if (out != null) {
                out.write(bytes);
                out.flush();
              }
            }
            ContentValues ready = new ContentValues();
            ready.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(itemUri, ready, null, null);
            showDownloadToast("Saved to Downloads: " + safeName);
          } else {
            File downloadsDir = Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_DOWNLOADS
            );
            if (!downloadsDir.exists()) {
              downloadsDir.mkdirs();
            }
            File target = new File(downloadsDir, safeName);
            int counter = 1;
            int dot = safeName.lastIndexOf('.');
            String base = dot > 0 ? safeName.substring(0, dot) : safeName;
            String ext = dot > 0 ? safeName.substring(dot) : "";
            while (target.exists() && counter < 999) {
              target = new File(downloadsDir, base + " (" + counter + ")" + ext);
              counter++;
            }
            try (FileOutputStream fos = new FileOutputStream(target)) {
              fos.write(bytes);
              fos.flush();
            }
            MediaScannerConnection.scanFile(
                MainActivity.this,
                new String[]{target.getAbsolutePath()},
                new String[]{safeMime},
                null
            );
            showDownloadToast("Saved to Downloads: " + target.getName());
          }
        } catch (Throwable err) {
          showDownloadToast("Failed to save " + safeName);
        }
      }).start();
      return true;
    }

    @JavascriptInterface
    public void httpRequestAsync(
        String requestId,
        String method,
        String urlStr,
        String headersJson,
        String bodyText,
        int timeoutMs
    ) {
      if (isFinishing() || isDestroyed()) return;
      final String reqId = requestId == null ? "" : requestId;
      final String safeUrl = urlStr == null ? "" : urlStr.trim();
      final String safeMethod = (method == null || method.trim().isEmpty())
          ? "GET"
          : method.trim().toUpperCase();
      final int safeTimeout = Math.max(2000, Math.min(timeoutMs > 0 ? timeoutMs : 12000, 45000));

      try {
        httpExecutor.execute(() -> {
          if (!isSafeHttpUrl(safeUrl)) {
            deliverNativeHttpResult(reqId, buildHttpErrorPayload("Invalid URL"));
            return;
          }
          Throwable lastErr = null;
          try {
            URL url = new URL(safeUrl);
            boolean lanHost = isPrivateLanHost(url.getHost());
            boolean hasWifiNet = lanHost && findActiveWifiNetwork() != null;
            boolean[] attemptModes = hasWifiNet ? new boolean[]{true, false} : new boolean[]{false};

            for (int i = 0; i < attemptModes.length; i++) {
              boolean useWifi = attemptModes[i];
              int attemptConnectTimeout = attemptModes.length > 1
                  ? Math.max(2200, Math.min(safeTimeout / 2, 4000))
                  : Math.min(safeTimeout, 8000);
              HttpURLConnection conn = null;
              try {
                conn = openConnectionForUrl(url, useWifi);
                conn.setConnectTimeout(attemptConnectTimeout);
                conn.setReadTimeout(safeTimeout);
                conn.setInstanceFollowRedirects(true);
                conn.setUseCaches(false);
                conn.setRequestProperty("Connection", "close");
                try {
                  conn.setRequestMethod(safeMethod);
                } catch (ProtocolException pe) {
                  if ("PATCH".equals(safeMethod)) {
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("X-HTTP-Method-Override", "PATCH");
                  } else {
                    throw pe;
                  }
                }

                if (headersJson != null && !headersJson.trim().isEmpty()) {
                  JSONObject hdrs = new JSONObject(headersJson);
                  Iterator<String> keys = hdrs.keys();
                  while (keys.hasNext()) {
                    String key = keys.next();
                    String val = hdrs.optString(key, "");
                    if (!key.isEmpty() && !val.isEmpty()) {
                      conn.setRequestProperty(key, val);
                    }
                  }
                }

                boolean hasBody = bodyText != null && !bodyText.isEmpty()
                    && ("POST".equals(safeMethod) || "PUT".equals(safeMethod) || "PATCH".equals(safeMethod));
                if (hasBody) {
                  byte[] payloadBytes = bodyText.getBytes(StandardCharsets.UTF_8);
                  conn.setDoOutput(true);
                  conn.setFixedLengthStreamingMode(payloadBytes.length);
                  try (OutputStream out = conn.getOutputStream()) {
                    out.write(payloadBytes);
                    out.flush();
                  }
                }

                int status = conn.getResponseCode();
                String contentType = conn.getContentType();
                InputStream respStream = (status >= 200 && status < 400)
                    ? conn.getInputStream()
                    : conn.getErrorStream();
                String respText = readStreamUtf8(respStream);

                JSONObject result = new JSONObject();
                result.put("ok", status >= 200 && status < 300);
                result.put("status", status);
                result.put("contentType", contentType == null ? "" : contentType);
                result.put("text", respText);
                result.put("error", "");
                deliverNativeHttpResult(reqId, result);
                return;
              } catch (Throwable err) {
                lastErr = err;
              } finally {
                if (conn != null) {
                  conn.disconnect();
                }
              }
            }
          } catch (Throwable err) {
            lastErr = err;
          }

          String detail = lastErr == null
              ? "Network error"
              : (lastErr.getClass().getSimpleName()
                  + (lastErr.getMessage() != null ? ": " + lastErr.getMessage() : ""));
          deliverNativeHttpResult(reqId, buildHttpErrorPayload(detail));
        });
      } catch (Throwable submitErr) {
        String detail = submitErr.getClass().getSimpleName()
            + (submitErr.getMessage() != null ? ": " + submitErr.getMessage() : "");
        deliverNativeHttpResult(reqId, buildHttpErrorPayload(detail));
      }
    }

    @JavascriptInterface
    public void uploadMultipartAsync(
        String requestId,
        String urlStr,
        String authHeader,
        String fileName,
        String mimeType,
        String base64Data,
        String textField,
        String ttlSeconds,
        String replyToId,
        int timeoutMs
    ) {
      if (isFinishing() || isDestroyed()) return;
      final String reqId = requestId == null ? "" : requestId;
      final String safeUrl = urlStr == null ? "" : urlStr.trim();
      final String safeName = sanitizeFileName(fileName);
      final String safeMime = (mimeType == null || mimeType.trim().isEmpty())
          ? "application/octet-stream"
          : mimeType.trim();
      final int safeTimeout = Math.max(10000, Math.min(timeoutMs > 0 ? timeoutMs : 45000, 120000));

      try {
        httpExecutor.execute(() -> {
          if (!isSafeHttpUrl(safeUrl) || base64Data == null || base64Data.isEmpty()) {
            deliverNativeHttpResult(reqId, buildHttpErrorPayload("Invalid upload parameters"));
            return;
          }
          HttpURLConnection conn = null;
          try {
            byte[] fileBytes = Base64.decode(base64Data, Base64.DEFAULT);
            String boundary = "----HowlNativeBoundary" + System.currentTimeMillis();
            String crlf = "\\r\\n";

            ByteArrayOutputStream multipart = new ByteArrayOutputStream();
            if (textField != null && !textField.trim().isEmpty()) {
              multipart.write(("--" + boundary + crlf).getBytes(StandardCharsets.UTF_8));
              multipart.write(("Content-Disposition: form-data; name=\\"text\\"" + crlf + crlf)
                  .getBytes(StandardCharsets.UTF_8));
              multipart.write(textField.trim().getBytes(StandardCharsets.UTF_8));
              multipart.write(crlf.getBytes(StandardCharsets.UTF_8));
            }
            if (ttlSeconds != null && !ttlSeconds.trim().isEmpty()) {
              multipart.write(("--" + boundary + crlf).getBytes(StandardCharsets.UTF_8));
              multipart.write(("Content-Disposition: form-data; name=\\"ttlSeconds\\"" + crlf + crlf)
                  .getBytes(StandardCharsets.UTF_8));
              multipart.write(ttlSeconds.trim().getBytes(StandardCharsets.UTF_8));
              multipart.write(crlf.getBytes(StandardCharsets.UTF_8));
            }
            if (replyToId != null && !replyToId.trim().isEmpty()) {
              multipart.write(("--" + boundary + crlf).getBytes(StandardCharsets.UTF_8));
              multipart.write(("Content-Disposition: form-data; name=\\"replyToId\\"" + crlf + crlf)
                  .getBytes(StandardCharsets.UTF_8));
              multipart.write(replyToId.trim().getBytes(StandardCharsets.UTF_8));
              multipart.write(crlf.getBytes(StandardCharsets.UTF_8));
            }

            multipart.write(("--" + boundary + crlf).getBytes(StandardCharsets.UTF_8));
            multipart.write((
                "Content-Disposition: form-data; name=\\"file\\"; filename=\\""
                + safeName.replace("\\"", "_")
                + "\\"" + crlf
            ).getBytes(StandardCharsets.UTF_8));
            multipart.write(("Content-Type: " + safeMime + crlf + crlf).getBytes(StandardCharsets.UTF_8));
            multipart.write(fileBytes);
            multipart.write(crlf.getBytes(StandardCharsets.UTF_8));
            multipart.write(("--" + boundary + "--" + crlf).getBytes(StandardCharsets.UTF_8));

            byte[] bodyBytes = multipart.toByteArray();

            URL url = new URL(safeUrl);
            conn = openConnectionForUrl(url, true);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(safeTimeout);
            conn.setUseCaches(false);
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Connection", "close");
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
            if (authHeader != null && !authHeader.trim().isEmpty()) {
              conn.setRequestProperty("Authorization", authHeader.trim());
            }
            conn.setDoOutput(true);
            conn.setFixedLengthStreamingMode(bodyBytes.length);
            try (OutputStream out = conn.getOutputStream()) {
              out.write(bodyBytes);
              out.flush();
            }

            int status = conn.getResponseCode();
            String contentType = conn.getContentType();
            InputStream respStream = (status >= 200 && status < 400)
                ? conn.getInputStream()
                : conn.getErrorStream();
            String respText = readStreamUtf8(respStream);

            JSONObject result = new JSONObject();
            result.put("ok", status >= 200 && status < 300);
            result.put("status", status);
            result.put("contentType", contentType == null ? "" : contentType);
            result.put("text", respText);
            result.put("error", "");
            deliverNativeHttpResult(reqId, result);
          } catch (Throwable err) {
            String detail = err.getClass().getSimpleName()
                + (err.getMessage() != null ? ": " + err.getMessage() : "");
            deliverNativeHttpResult(reqId, buildHttpErrorPayload(detail));
          } finally {
            if (conn != null) {
              conn.disconnect();
            }
          }
        });
      } catch (Throwable submitErr) {
        String detail = submitErr.getClass().getSimpleName()
            + (submitErr.getMessage() != null ? ": " + submitErr.getMessage() : "");
        deliverNativeHttpResult(reqId, buildHttpErrorPayload(detail));
      }
    }

    @JavascriptInterface
    public void discoverServersAsync(String requestId, int timeoutMs) {
      if (isFinishing() || isDestroyed()) return;
      final String reqId = requestId == null ? "" : requestId;
      final int udpWindowMs = Math.max(1200, Math.min(timeoutMs > 0 ? timeoutMs : 2400, 4500));

      httpExecutor.execute(() -> {
        final Map<String, JSONObject> found = new LinkedHashMap<>();
        WifiManager.MulticastLock multicastLock = null;
        DatagramSocket socket = null;

        try {
          try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
              multicastLock = wm.createMulticastLock("howl_lan_discovery");
              multicastLock.setReferenceCounted(true);
              multicastLock.acquire();
            }
          } catch (Throwable ignored) {
            // MulticastLock is best-effort
          }

          String prefix = getWifiIpv4Prefix();

          // Phase 1: UDP broadcast discovery on port 41234
          try {
            socket = new DatagramSocket();
            socket.setBroadcast(true);
            socket.setSoTimeout(350);

            byte[] probe = "HOWL_DISCOVER".getBytes(StandardCharsets.UTF_8);
            try {
              InetAddress globalBcast = InetAddress.getByName("255.255.255.255");
              socket.send(new DatagramPacket(probe, probe.length, globalBcast, 41234));
            } catch (Throwable ignored) {
              // Ignore global broadcast send failure
            }
            if (prefix != null) {
              try {
                InetAddress subnetBcast = InetAddress.getByName(prefix + ".255");
                socket.send(new DatagramPacket(probe, probe.length, subnetBcast, 41234));
              } catch (Throwable ignored) {
                // Ignore subnet broadcast send failure
              }
            }

            long deadline = System.currentTimeMillis() + udpWindowMs;
            byte[] buf = new byte[4096];
            while (System.currentTimeMillis() < deadline) {
              try {
                DatagramPacket packet = new DatagramPacket(buf, buf.length);
                socket.receive(packet);
                String body = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8).trim();
                JSONObject json = new JSONObject(body);
                if (!"howl-server".equals(json.optString("type"))) continue;

                String proto = "https".equalsIgnoreCase(json.optString("protocol")) ? "https" : "http";
                int port = json.optInt("port", 3000);
                String senderIp = packet.getAddress() != null ? packet.getAddress().getHostAddress() : "";
                String url = (senderIp != null && !senderIp.isEmpty())
                    ? (proto + "://" + senderIp + ":" + port)
                    : json.optString("url", "");
                if (url.isEmpty()) continue;

                JSONObject entry = new JSONObject();
                entry.put("url", url);
                entry.put("householdName", json.optString("householdName", "Our Home"));
                entry.put("protocol", proto);
                entry.put("port", port);
                entry.put("discoveredVia", "udp");
                synchronized (found) {
                  found.put(url, entry);
                }
              } catch (SocketTimeoutException ignored) {
                // Loop until deadline
              } catch (Throwable ignored) {
                // Ignore malformed UDP replies
              }
            }
          } catch (Throwable ignored) {
            // Fall through to subnet HTTP probe if UDP blocked
          } finally {
            if (socket != null) {
              try {
                socket.close();
              } catch (Throwable ignored) {
                // Ignore close error
              }
            }
          }

          // Phase 2: Fast parallel /24 Wi-Fi HTTP fallback probe if UDP returned no server
          if (found.isEmpty() && prefix != null) {
            ExecutorService probePool = Executors.newFixedThreadPool(32);
            CountDownLatch latch = new CountDownLatch(254);
            try {
              for (int host = 1; host <= 254; host++) {
                final String targetIp = prefix + "." + host;
                probePool.execute(() -> {
                  HttpURLConnection conn = null;
                  try {
                    String candidateBase = "http://" + targetIp + ":3000";
                    URL probeUrl = new URL(candidateBase + "/api/auth/status");
                    conn = openConnectionForUrl(probeUrl, true);
                    conn.setConnectTimeout(420);
                    conn.setReadTimeout(650);
                    conn.setUseCaches(false);
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("Connection", "close");
                    int code = conn.getResponseCode();
                    if (code == 200) {
                      String text = readStreamUtf8(conn.getInputStream());
                      JSONObject statusJson = new JSONObject(text);
                      if (statusJson.has("setupRequired") && statusJson.has("householdName")) {
                        JSONObject entry = new JSONObject();
                        entry.put("url", candidateBase);
                        entry.put("householdName", statusJson.optString("householdName", "Our Home"));
                        entry.put("protocol", "http");
                        entry.put("port", 3000);
                        entry.put("discoveredVia", "subnet");
                        synchronized (found) {
                          found.put(candidateBase, entry);
                        }
                      }
                    }
                  } catch (Throwable ignored) {
                    // Host not running Howl
                  } finally {
                    if (conn != null) {
                      conn.disconnect();
                    }
                    latch.countDown();
                  }
                });
              }
              latch.await(4200, TimeUnit.MILLISECONDS);
            } catch (Throwable ignored) {
              // Interrupted or failed probe
            } finally {
              probePool.shutdownNow();
            }
          }
        } finally {
          if (multicastLock != null && multicastLock.isHeld()) {
            try {
              multicastLock.release();
            } catch (Throwable ignored) {
              // Ignore release error
            }
          }
        }

        JSONArray result = new JSONArray();
        synchronized (found) {
          for (JSONObject item : found.values()) {
            result.put(item);
          }
        }
        deliverDiscoveryResult(reqId, result);
      });
    }

    private void postMessageNotification(String title, String body, String channelId, boolean sound) {
      if (isFinishing() || isDestroyed()) return;
      if (!hasNotificationPermission()) return;
      final String safeTitle = (title == null || title.trim().isEmpty()) ? "Howl" : title.trim();
      final String safeBody = (body == null || body.trim().isEmpty()) ? "New family message" : body.trim();
      final String safeChannel = channelId == null ? "" : channelId.trim();
      if (!safeChannel.isEmpty() && isChannelMutedInPrefs(MainActivity.this, safeChannel)) {
        return;
      }

      // Brief partial wake lock so Samsung One UI / Doze delivers the alert cleanly when screen is off
      try {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null && !pm.isInteractive()) {
          PowerManager.WakeLock msgWake = pm.newWakeLock(
              PowerManager.PARTIAL_WAKE_LOCK,
              "Howl:MessageAlertDelivery"
          );
          msgWake.setReferenceCounted(false);
          msgWake.acquire(3000L);
        }
      } catch (Throwable ignored) {}

      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        try {
          Intent openIntent = new Intent(MainActivity.this, MainActivity.class);
          openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
          if (!safeChannel.isEmpty()) {
            openIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
          }

          int requestCode = notificationIdCounter.incrementAndGet();
          int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
          PendingIntent pendingIntent = PendingIntent.getActivity(
              MainActivity.this,
              requestCode,
              openIntent,
              pendingFlags
          );

          String notifChannelId = sound ? CHANNEL_ID : CHANNEL_ID_SILENT;
          NotificationCompat.Builder builder = new NotificationCompat.Builder(MainActivity.this, notifChannelId)
              .setSmallIcon(android.R.drawable.stat_notify_chat)
              .setContentTitle(safeTitle)
              .setContentText(safeBody)
              .setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody))
              .setPriority(sound ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_DEFAULT)
              .setCategory(NotificationCompat.CATEGORY_MESSAGE)
              .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
              .setSilent(!sound)
              .setAutoCancel(true)
              .setContentIntent(pendingIntent);

          if (sound) {
            builder.setDefaults(NotificationCompat.DEFAULT_SOUND | NotificationCompat.DEFAULT_LIGHTS);
            builder.setVibrate(MSG_VIBRATION_PATTERN);
          }

          if (!safeChannel.isEmpty()) {
            int muteBaseCode = Math.abs(safeChannel.hashCode() % 10000);
            Intent mute1hIntent = new Intent(MainActivity.this, CallActionReceiver.class);
            mute1hIntent.setAction(ACTION_MUTE_CHANNEL_1H);
            mute1hIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
            PendingIntent mute1hPending = PendingIntent.getBroadcast(
                MainActivity.this,
                30000 + muteBaseCode,
                mute1hIntent,
                pendingFlags
            );

            Intent muteForeverIntent = new Intent(MainActivity.this, CallActionReceiver.class);
            muteForeverIntent.setAction(ACTION_MUTE_CHANNEL_FOREVER);
            muteForeverIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
            PendingIntent muteForeverPending = PendingIntent.getBroadcast(
                MainActivity.this,
                40000 + muteBaseCode,
                muteForeverIntent,
                pendingFlags
            );

            builder.addAction(android.R.drawable.ic_lock_silent_mode, "Mute 1h", mute1hPending);
            builder.addAction(android.R.drawable.ic_lock_silent_mode_off, "Mute", muteForeverPending);
          }

          String tag = safeChannel.isEmpty() ? null : channelNotificationTag(safeChannel);
          NotificationManagerCompat.from(MainActivity.this).notify(tag, requestCode, builder.build());
        } catch (Throwable ignored) {
          // Never allow notification posting errors to interrupt chat
        }
      });
    }

    @JavascriptInterface
    public void notify(String title, String body, String channelId) {
      postMessageNotification(title, body, channelId, true);
    }

    @JavascriptInterface
    public void notifyWithSound(String title, String body, String channelId, boolean sound) {
      postMessageNotification(title, body, channelId, sound);
    }

    @JavascriptInterface
    public void notifyCall(String title, String body, String channelId) {
      notifyCall(title, body, channelId, "audio");
    }

    @JavascriptInterface
    public void notifyCall(String title, String body, String channelId, String mode) {
      if (isFinishing() || isDestroyed()) return;
      if (isActivityForeground && !isDeviceLockedOrScreenOff()) return;
      if (!hasNotificationPermission()) return;
      final String safeTitle = (title == null || title.trim().isEmpty()) ? "Incoming Howl Call" : title.trim();
      final String safeBody = (body == null || body.trim().isEmpty()) ? "Tap to answer" : body.trim();
      final String safeChannel = channelId == null ? "" : channelId.trim();
      final String safeMode = "video".equals(mode) ? "video" : "audio";
      final String answerLabel = "video".equals(safeMode) ? "Answer Video" : "Answer";

      if (isDeviceLockedOrScreenOff()) {
        acquireCallScreenWakeLock();
      }

      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        try {
          applyShowOnLockScreenFlags(true);

          int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

          Intent openIntent = new Intent(MainActivity.this, MainActivity.class);
          openIntent.setFlags(
              Intent.FLAG_ACTIVITY_SINGLE_TOP
                  | Intent.FLAG_ACTIVITY_CLEAR_TOP
                  | Intent.FLAG_ACTIVITY_NEW_TASK
          );
          openIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
          openIntent.putExtra(EXTRA_CALL_ACTION, "open");
          openIntent.putExtra(EXTRA_CALL_MODE, safeMode);
          PendingIntent openPendingIntent = PendingIntent.getActivity(
              MainActivity.this,
              9010,
              openIntent,
              pendingFlags
          );

          Intent answerIntent = new Intent(MainActivity.this, MainActivity.class);
          answerIntent.setFlags(
              Intent.FLAG_ACTIVITY_SINGLE_TOP
                  | Intent.FLAG_ACTIVITY_CLEAR_TOP
                  | Intent.FLAG_ACTIVITY_NEW_TASK
          );
          answerIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
          answerIntent.putExtra(EXTRA_CALL_ACTION, "answer");
          answerIntent.putExtra(EXTRA_CALL_MODE, safeMode);
          PendingIntent answerPendingIntent = PendingIntent.getActivity(
              MainActivity.this,
              9011,
              answerIntent,
              pendingFlags
          );

          Intent declineIntent = new Intent(MainActivity.this, CallActionReceiver.class);
          declineIntent.setAction(ACTION_DECLINE_CALL);
          declineIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
          declineIntent.putExtra(EXTRA_CALL_MODE, safeMode);
          PendingIntent declinePendingIntent = PendingIntent.getBroadcast(
              MainActivity.this,
              9012,
              declineIntent,
              pendingFlags
          );

          NotificationCompat.Builder builder = new NotificationCompat.Builder(MainActivity.this, CALL_CHANNEL_ID)
              .setSmallIcon(android.R.drawable.sym_call_incoming)
              .setContentTitle(safeTitle)
              .setContentText(safeBody)
              .setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody))
              .setPriority(NotificationCompat.PRIORITY_MAX)
              .setCategory(NotificationCompat.CATEGORY_CALL)
              .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
              .setOngoing(true)
              .setAutoCancel(false)
              .setOnlyAlertOnce(true)
              .setTimeoutAfter(90000)
              .setVibrate(RING_VIBRATION_PATTERN)
              .setContentIntent(openPendingIntent)
              .setFullScreenIntent(openPendingIntent, true)
              .addAction(android.R.drawable.ic_menu_call, answerLabel, answerPendingIntent)
              .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Decline", declinePendingIntent);

          Notification notif = builder.build();
          notif.flags |= Notification.FLAG_INSISTENT;
          NotificationManagerCompat.from(MainActivity.this).notify(CALL_NOTIFICATION_ID, notif);
        } catch (Throwable ignored) {
          // Never allow call notification errors to crash the activity
        }
      });
    }

    @JavascriptInterface
    public void cancelCallNotification() {
      runOnUiThread(() -> {
        stopNativeRingtoneInternal();
        try {
          NotificationManagerCompat.from(MainActivity.this).cancel(CALL_NOTIFICATION_ID);
        } catch (Throwable ignored) {}
      });
    }

    @JavascriptInterface
    public void notifyMissedCall(String title, String body, String channelId) {
      if (isFinishing() || isDestroyed()) return;
      if (!hasNotificationPermission()) return;
      final String safeTitle = (title == null || title.trim().isEmpty()) ? "Missed Howl Call" : title.trim();
      final String safeBody = (body == null || body.trim().isEmpty()) ? "Tap to open chat" : body.trim();
      final String safeChannel = channelId == null ? "" : channelId.trim();

      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed()) return;
        try {
          NotificationManagerCompat.from(MainActivity.this).cancel(CALL_NOTIFICATION_ID);
          Intent openIntent = new Intent(MainActivity.this, MainActivity.class);
          openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
          if (!safeChannel.isEmpty()) {
            openIntent.putExtra(EXTRA_CHANNEL_ID, safeChannel);
          }
          int requestCode = notificationIdCounter.incrementAndGet();
          int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
          PendingIntent pendingIntent = PendingIntent.getActivity(
              MainActivity.this,
              requestCode,
              openIntent,
              pendingFlags
          );
          NotificationCompat.Builder builder = new NotificationCompat.Builder(MainActivity.this, CHANNEL_ID)
              .setSmallIcon(android.R.drawable.sym_call_missed)
              .setContentTitle(safeTitle)
              .setContentText(safeBody)
              .setPriority(NotificationCompat.PRIORITY_HIGH)
              .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
              .setAutoCancel(true)
              .setContentIntent(pendingIntent);
          NotificationManagerCompat.from(MainActivity.this).notify(requestCode, builder.build());
        } catch (Throwable ignored) {}
      });
    }
  }

  private void neutralizeCapacitorInsets() {
    if (isFinishing() || isDestroyed() || getBridge() == null) return;
    WebView webView = getBridge().getWebView();
    if (webView == null) return;

    webView.post(() -> {
      if (isFinishing() || isDestroyed()) return;
      View contentView = findViewById(android.R.id.content);
      View current = webView;
      while (current != null && current != contentView) {
        if (current.getPaddingLeft() != 0
            || current.getPaddingTop() != 0
            || current.getPaddingRight() != 0
            || current.getPaddingBottom() != 0) {
          current.setPadding(0, 0, 0, 0);
        }
        ViewGroup.LayoutParams rawLp = current.getLayoutParams();
        if (rawLp instanceof ViewGroup.MarginLayoutParams) {
          ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) rawLp;
          if (lp.leftMargin != 0 || lp.topMargin != 0 || lp.rightMargin != 0 || lp.bottomMargin != 0) {
            lp.setMargins(0, 0, 0, 0);
            current.setLayoutParams(lp);
          }
        }
        if (current != webView && !"howl_insets_neutralized".equals(current.getTag())) {
          current.setTag("howl_insets_neutralized");
          ViewCompat.setOnApplyWindowInsetsListener(current, (v, insets) -> {
            if (v.getPaddingLeft() != 0
                || v.getPaddingTop() != 0
                || v.getPaddingRight() != 0
                || v.getPaddingBottom() != 0) {
              v.setPadding(0, 0, 0, 0);
            }
            return WindowInsetsCompat.CONSUMED;
          });
        }
        ViewParent parent = current.getParent();
        current = (parent instanceof View) ? (View) parent : null;
      }
    });
  }

  private void configureSystemBars() {
    Window window = getWindow();
    WindowCompat.setDecorFitsSystemWindows(window, false);
    window.setStatusBarColor(Color.parseColor("#0E1311"));
    window.setNavigationBarColor(Color.TRANSPARENT);

    View contentView = findViewById(android.R.id.content);
    if (contentView != null) {
      contentView.setBackgroundColor(Color.parseColor("#0E1311"));
      ViewCompat.setOnApplyWindowInsetsListener(contentView, (view, windowInsets) -> {
        Insets statusBars = windowInsets.getInsets(WindowInsetsCompat.Type.statusBars());
        Insets cutout = windowInsets.getInsets(WindowInsetsCompat.Type.displayCutout());
        Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());

        int topInset = Math.max(statusBars.top, cutout.top);
        int leftInset = Math.max(statusBars.left, cutout.left);
        int rightInset = Math.max(statusBars.right, cutout.right);
        boolean imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime()) && ime.bottom > 0;
        int bottomInset = imeVisible ? ime.bottom : 0;

        boolean wasVisible = imeWasVisible;
        int prevImeBottom = lastImeBottom;
        imeWasVisible = imeVisible;
        lastImeBottom = bottomInset;

        if (view.getPaddingLeft() != leftInset
            || view.getPaddingTop() != topInset
            || view.getPaddingRight() != rightInset
            || view.getPaddingBottom() != bottomInset) {
          view.setPadding(leftInset, topInset, rightInset, bottomInset);
        }

        neutralizeCapacitorInsets();

        if (wasVisible != imeVisible || prevImeBottom != bottomInset) {
          notifyWebOfImeChange(imeVisible, bottomInset);
        }

        if (wasVisible && !imeVisible) {
          view.post(this::hideNavigationBar);
          view.postDelayed(this::hideNavigationBar, 180);
        }

        return WindowInsetsCompat.CONSUMED;
      });

      ViewCompat.requestApplyInsets(contentView);
    }

    hideNavigationBar();
  }

  private void hideNavigationBar() {
    Window window = getWindow();
    WindowInsetsControllerCompat controller =
        WindowCompat.getInsetsController(window, window.getDecorView());
    if (controller != null) {
      controller.setAppearanceLightStatusBars(false);
      controller.setAppearanceLightNavigationBars(false);
      controller.setSystemBarsBehavior(
          WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      );
      controller.hide(WindowInsetsCompat.Type.navigationBars());
    }
  }
}
`;
  fs.writeFileSync(mainActivityPath, mainActivityJava, 'utf-8');

  const callActionReceiverPath = path.join(path.dirname(mainActivityPath), 'CallActionReceiver.java');
  const callActionReceiverJava = `package com.howl.homemessenger;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class CallActionReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context context, Intent intent) {
    if (intent == null || intent.getAction() == null) return;
    String action = intent.getAction();
    if (MainActivity.ACTION_DECLINE_CALL.equals(action)) {
      String chId = intent.getStringExtra(MainActivity.EXTRA_CHANNEL_ID);
      String mode = intent.getStringExtra(MainActivity.EXTRA_CALL_MODE);
      MainActivity.handleDeclineFromReceiver(context, chId, mode);
    } else if (MainActivity.ACTION_MUTE_CHANNEL_1H.equals(action)) {
      String chId = intent.getStringExtra(MainActivity.EXTRA_CHANNEL_ID);
      MainActivity.handleMuteFromReceiver(context, chId, false);
    } else if (MainActivity.ACTION_MUTE_CHANNEL_FOREVER.equals(action)) {
      String chId = intent.getStringExtra(MainActivity.EXTRA_CHANNEL_ID);
      MainActivity.handleMuteFromReceiver(context, chId, true);
    }
  }
}
`;
  fs.writeFileSync(callActionReceiverPath, callActionReceiverJava, 'utf-8');

  const bootReceiverPath = path.join(path.dirname(mainActivityPath), 'HowlBootReceiver.java');
  const bootReceiverJava = `package com.howl.homemessenger;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.core.content.ContextCompat;

public class HowlBootReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context context, Intent intent) {
    if (context == null || intent == null) return;
    String action = intent.getAction();
    if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
        && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
      return;
    }
    try {
      SharedPreferences prefs = context.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE);
      if (prefs.getBoolean(MainActivity.KEY_BG_SERVICE_ENABLED, false)) {
        Intent serviceIntent = new Intent(context, HowlBackgroundService.class);
        ContextCompat.startForegroundService(context, serviceIntent);
      }
    } catch (Throwable ignored) {}
  }
}
`;
  fs.writeFileSync(bootReceiverPath, bootReceiverJava, 'utf-8');

  const bgServicePath = path.join(path.dirname(mainActivityPath), 'HowlBackgroundService.java');
  const bgServiceJava = `package com.howl.homemessenger;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;

public class HowlBackgroundService extends Service {
  static final String BG_CHANNEL_ID = "howl_background_service_v2";
  static final int BG_NOTIFICATION_ID = 9002;
  private static final long HEARTBEAT_INTERVAL_MS = 15000L;

  private PowerManager.WakeLock cpuWakeLock = null;
  private WifiManager.WifiLock wifiLock = null;
  private final Handler keepAliveHandler = new Handler(Looper.getMainLooper());
  private boolean keepAliveRunning = false;
  private ConnectivityManager.NetworkCallback networkCallback = null;

  private final Runnable keepAliveRunnable = new Runnable() {
    @Override
    public void run() {
      if (!keepAliveRunning) return;
      try {
        MainActivity.pulseBackgroundWebView();
      } catch (Throwable ignored) {}
      keepAliveHandler.postDelayed(this, HEARTBEAT_INTERVAL_MS);
    }
  };

  @Override
  public void onCreate() {
    super.onCreate();
    createSilentChannel();
    registerNetworkWatcher();
  }

  private void createSilentChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      NotificationManager manager = getSystemService(NotificationManager.class);
      if (manager != null) {
        NotificationChannel ch = new NotificationChannel(
            BG_CHANNEL_ID,
            "Howl Background Connection",
            NotificationManager.IMPORTANCE_LOW
        );
        ch.setDescription("Keeps Howl ready for family messages and calls while running in the background or when the screen is off");
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        manager.createNotificationChannel(ch);
      }
    }
  }

  private void registerNetworkWatcher() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
    try {
      ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
      if (cm == null) return;
      networkCallback = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onAvailable(Network network) {
          MainActivity.notifyNetworkRestored();
        }
      };
      cm.registerDefaultNetworkCallback(networkCallback);
    } catch (Throwable ignored) {
      networkCallback = null;
    }
  }

  private void unregisterNetworkWatcher() {
    if (networkCallback == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
    try {
      ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
      if (cm != null) {
        cm.unregisterNetworkCallback(networkCallback);
      }
    } catch (Throwable ignored) {}
    networkCallback = null;
  }

  @SuppressWarnings("deprecation")
  private void acquireBackgroundLocks() {
    try {
      PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
      if (pm != null && (cpuWakeLock == null || !cpuWakeLock.isHeld())) {
        cpuWakeLock = pm.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "Howl:BackgroundCallListener"
        );
        cpuWakeLock.setReferenceCounted(false);
        cpuWakeLock.acquire();
      }
    } catch (Throwable ignored) {}

    try {
      WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
      if (wm != null && (wifiLock == null || !wifiLock.isHeld())) {
        int lockMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
        wifiLock = wm.createWifiLock(lockMode, "Howl:BackgroundCallWifi");
        wifiLock.setReferenceCounted(false);
        wifiLock.acquire();
      }
    } catch (Throwable ignored) {}
  }

  private void releaseBackgroundLocks() {
    try {
      if (cpuWakeLock != null && cpuWakeLock.isHeld()) {
        cpuWakeLock.release();
      }
      cpuWakeLock = null;
    } catch (Throwable ignored) {}
    try {
      if (wifiLock != null && wifiLock.isHeld()) {
        wifiLock.release();
      }
      wifiLock = null;
    } catch (Throwable ignored) {}
  }

  private void startKeepAliveLoop() {
    if (keepAliveRunning) return;
    keepAliveRunning = true;
    keepAliveHandler.removeCallbacks(keepAliveRunnable);
    keepAliveHandler.postDelayed(keepAliveRunnable, HEARTBEAT_INTERVAL_MS);
  }

  private void stopKeepAliveLoop() {
    keepAliveRunning = false;
    keepAliveHandler.removeCallbacks(keepAliveRunnable);
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    try {
      Intent openIntent = new Intent(this, MainActivity.class);
      openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
      int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
      PendingIntent pendingIntent = PendingIntent.getActivity(this, 9020, openIntent, pendingFlags);

      Notification notification = new NotificationCompat.Builder(this, BG_CHANNEL_ID)
          .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
          .setContentTitle("Howl")
          .setContentText("Ready for family messages & calls")
          .setPriority(NotificationCompat.PRIORITY_LOW)
          .setCategory(NotificationCompat.CATEGORY_SERVICE)
          .setSilent(true)
          .setOngoing(true)
          .setShowWhen(false)
          .setContentIntent(pendingIntent)
          .build();

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(
            BG_NOTIFICATION_ID,
            notification,
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        );
      } else {
        startForeground(BG_NOTIFICATION_ID, notification);
      }
      acquireBackgroundLocks();
      startKeepAliveLoop();
    } catch (Throwable err) {
      stopKeepAliveLoop();
      releaseBackgroundLocks();
      stopSelf();
      return START_NOT_STICKY;
    }
    return START_STICKY;
  }

  @Override
  public void onTaskRemoved(Intent rootIntent) {
    super.onTaskRemoved(rootIntent);
    try {
      SharedPreferences prefs = getSharedPreferences(MainActivity.PREFS_NAME, MODE_PRIVATE);
      if (!prefs.getBoolean(MainActivity.KEY_BG_SERVICE_ENABLED, false)) return;
      Intent restartIntent = new Intent(getApplicationContext(), HowlBackgroundService.class);
      int pendingFlags = PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE;
      PendingIntent pendingIntent = PendingIntent.getService(
          getApplicationContext(),
          9021,
          restartIntent,
          pendingFlags
      );
      AlarmManager alarmManager = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
      if (alarmManager != null) {
        long triggerAt = SystemClock.elapsedRealtime() + 2000L;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          alarmManager.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pendingIntent);
        } else {
          alarmManager.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pendingIntent);
        }
      }
    } catch (Throwable ignored) {}
  }

  @Override
  public void onDestroy() {
    stopKeepAliveLoop();
    unregisterNetworkWatcher();
    releaseBackgroundLocks();
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE);
      } else {
        stopForeground(true);
      }
    } catch (Throwable ignored) {}
    super.onDestroy();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }
}
`;
  fs.writeFileSync(bgServicePath, bgServiceJava, 'utf-8');

  console.log('Configured MainActivity.java, CallActionReceiver.java, HowlBootReceiver.java, and HowlBackgroundService.java with tap-to-mute notifications, screen-off/Samsung background keep-alive, network recovery, boot restore, and zero-overlap call alerts.');
}





