package app.pospro.terminal;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.UUID;

/**
 * Notifikasi sistem Android untuk web yang dimuat di WebView.
 *
 * - show(): notifikasi saat WebView hidup (realtime web).
 * - enableInbox()/disableInbox(): penerima native di latar belakang
 *   (InboxService) dengan token perangkat dari /api/hr-notifications/device.
 * - status(), requestPermission(), openBatterySettings(): kesiapan HP.
 *
 * JS: window.Capacitor.Plugins.PosNotify
 */
@CapacitorPlugin(
    name = "PosNotify",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class PosNotifyPlugin extends Plugin {

    @Override
    public void load() {
        OrderVoice.warmUp(getContext());
    }

    @PluginMethod
    public void show(PluginCall call) {
        String key = call.getString("id", String.valueOf(System.currentTimeMillis()));
        boolean shown = HrNotifier.show(getContext(), key, call.getString("title", "POS-PRO"), call.getString("body", ""));
        if (!shown) {
            call.reject("NOTIFICATION_PERMISSION_DENIED");
            return;
        }
        JSObject result = new JSObject();
        result.put("shown", true);
        call.resolve(result);
    }

    /**
     * Pesanan pelanggan masuk: nada alarm nyaring native (stream ALARM) +
     * notifikasi sistem. Tidak butuh sentuhan dan tidak ikut volume media.
     */
    @PluginMethod
    public void orderAlert(PluginCall call) {
        OrderAlarm.ring(getContext());
        String key = call.getString("id", "order-" + System.currentTimeMillis());
        String title = call.getString("title", "Pesanan baru");
        String body = call.getString("body", "");
        boolean shown = HrNotifier.show(getContext(), "order:" + key, title, body);
        JSObject result = new JSObject();
        result.put("rang", true);
        result.put("shown", shown);
        result.put("alarmVolume", OrderAlarm.alarmVolumePercent(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void stopOrderAlert(PluginCall call) {
        OrderAlarm.stop();
        OrderVoice.stop();
        call.resolve();
    }

    /**
     * Suara robot lewat mesin Text-to-Speech HP. Selesai saat ucapan mulai
     * terdengar; status: OK, NO_INDONESIAN, NO_ENGINE, atau FAILED.
     */
    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "").trim();
        if (text.isEmpty()) {
            call.reject("EMPTY_TEXT");
            return;
        }
        if (text.length() > 300) text = text.substring(0, 300);
        int repeat = Math.max(1, Math.min(3, call.getInt("repeat", 1)));
        double volume = Math.max(0d, Math.min(1d, call.getDouble("volume", 1d)));
        OrderVoice.speak(getContext(), text, repeat, (float) volume, (status) -> {
            JSObject result = new JSObject();
            result.put("status", status);
            result.put("alarmVolume", OrderAlarm.alarmVolumePercent(getContext()));
            call.resolve(result);
        });
    }

    /** Setelan Text-to-Speech HP: tempat memasang suara bahasa Indonesia. */
    @PluginMethod
    public void openVoiceSettings(PluginCall call) {
        Intent intent = new Intent("com.android.settings.TTS_SETTINGS");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("VOICE_SETTINGS_UNAVAILABLE");
        }
    }

    /** ID instalasi acak (bukan ID hardware), dipakai server untuk mengganti token lama. */
    @PluginMethod
    public void deviceId(PluginCall call) {
        SharedPreferences prefs = InboxService.prefs(getContext());
        String id = prefs.getString(InboxService.KEY_DEVICE, null);
        if (id == null) {
            id = UUID.randomUUID().toString().replace("-", "");
            prefs.edit().putString(InboxService.KEY_DEVICE, id).apply();
        }
        JSObject result = new JSObject();
        result.put("deviceId", id);
        call.resolve(result);
    }

    @PluginMethod
    public void enableInbox(PluginCall call) {
        String token = call.getString("token");
        String baseUrl = call.getString("baseUrl");
        if (token == null || !token.matches("^[0-9a-f]{64}$") || baseUrl == null || !baseUrl.startsWith("https://")) {
            call.reject("INVALID_INBOX_CONFIG");
            return;
        }
        Context context = getContext();
        SharedPreferences prefs = InboxService.prefs(context);
        String previous = prefs.getString(InboxService.KEY_TOKEN, null);
        String previousBase = prefs.getString(InboxService.KEY_BASE, null);
        prefs.edit()
            .putString(InboxService.KEY_TOKEN, token)
            .putString(InboxService.KEY_BASE, baseUrl)
            .remove(InboxService.KEY_CURSOR)
            .apply();
        if (previous != null && !previous.equals(token) && previousBase != null) revokeAsync(previousBase, previous);
        InboxService.start(context);
        call.resolve(statusObject());
    }

    @PluginMethod
    public void disableInbox(PluginCall call) {
        Context context = getContext();
        SharedPreferences prefs = InboxService.prefs(context);
        String token = prefs.getString(InboxService.KEY_TOKEN, null);
        String base = prefs.getString(InboxService.KEY_BASE, null);
        prefs.edit().remove(InboxService.KEY_TOKEN).remove(InboxService.KEY_CURSOR).apply();
        InboxService.stop(context);
        if (token != null && base != null) revokeAsync(base, token);
        call.resolve(statusObject());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(statusObject());
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState("notifications") == PermissionState.GRANTED) {
            call.resolve(statusObject());
            return;
        }
        requestPermissionForAlias("notifications", call, "permissionCallback");
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        call.resolve(statusObject());
    }

    /** Minta HP tidak membatasi aplikasi ini (Doze / penghemat baterai). */
    @SuppressLint("BatteryLife")
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context context = getContext();
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } catch (RuntimeException error) {
            Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(fallback);
        }
        call.resolve(statusObject());
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Context context = getContext();
        Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
        intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
        call.resolve(statusObject());
    }

    private JSObject statusObject() {
        Context context = getContext();
        JSObject result = new JSObject();
        result.put("notificationsAllowed", HrNotifier.canPost(context));
        PowerManager power = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        result.put("batteryUnrestricted", power != null && power.isIgnoringBatteryOptimizations(context.getPackageName()));
        result.put("inboxEnabled", InboxService.isConfigured(context));
        return result;
    }

    private static void revokeAsync(String baseUrl, String token) {
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(baseUrl.replaceAll("/+$", "") + "/api/hr-notifications/device").openConnection();
                connection.setRequestMethod("DELETE");
                connection.setConnectTimeout(10_000);
                connection.setReadTimeout(10_000);
                connection.setRequestProperty("X-Device-Token", token);
                connection.getResponseCode();
            } catch (Exception ignored) {
                // Token yatim tetap tidak bisa dipakai tanpa perangkat ini.
            } finally {
                if (connection != null) connection.disconnect();
            }
        }).start();
    }
}
