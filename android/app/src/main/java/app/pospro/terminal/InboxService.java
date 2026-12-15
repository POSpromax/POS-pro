package app.pospro.terminal;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Penerima notifikasi pengajuan karyawan yang TIDAK bergantung pada WebView.
 *
 * Android membekukan JavaScript WebView saat aplikasi di latar belakang, jadi
 * realtime web tidak bisa diandalkan. Layanan ini menanyakan server sendiri
 * tiap 30 detik memakai token perangkat (bukan sesi Supabase), berjalan
 * sebagai foreground service, dan dinyalakan ulang setelah HP restart atau
 * aplikasi diperbarui (InboxBootReceiver).
 */
public class InboxService extends Service {

    static final String PREFS = "pospro_inbox";
    static final String KEY_TOKEN = "token";
    static final String KEY_BASE = "base_url";
    static final String KEY_CURSOR = "cursor";
    static final String KEY_DEVICE = "device_id";

    private static final String CHANNEL_ID = "pospro_inbox_service";
    private static final int NOTIF_ID = 4712;
    private static final long POLL_SECONDS = 30;

    private ScheduledExecutorService executor;

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean isConfigured(Context context) {
        SharedPreferences p = prefs(context);
        return p.getString(KEY_TOKEN, null) != null && p.getString(KEY_BASE, null) != null;
    }

    static void start(Context context) {
        if (!isConfigured(context)) return;
        Intent intent = new Intent(context, InboxService.class);
        try {
            ContextCompat.startForegroundService(context, intent);
        } catch (RuntimeException ignored) {
            // Android 12+ menolak start dari latar belakang di kondisi tertentu;
            // aplikasi dibuka berikutnya akan menyalakannya lagi.
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, InboxService.class));
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!isConfigured(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startInForeground();
        if (executor == null || executor.isShutdown()) {
            executor = Executors.newSingleThreadScheduledExecutor();
            executor.scheduleWithFixedDelay(this::pollSafely, 2, POLL_SECONDS, TimeUnit.SECONDS);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (executor != null) executor.shutdownNow();
        executor = null;
        super.onDestroy();
    }

    private void startInForeground() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "Penerima notifikasi (latar belakang)", NotificationManager.IMPORTANCE_MIN);
                channel.setDescription("Menjaga notifikasi pengajuan karyawan tetap masuk saat aplikasi ditutup");
                channel.setShowBadge(false);
                manager.createNotificationChannel(channel);
            }
        }
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_pospro)
            .setContentTitle("POS-PRO")
            .setContentText("Siap menerima pengajuan karyawan")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setShowWhen(false)
            .setContentIntent(HrNotifier.openApp(this, "inbox-service"))
            .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIF_ID, notification);
        }
    }

    private void pollSafely() {
        try {
            poll();
        } catch (Throwable ignored) {
            // Jaringan putus / server sibuk: coba lagi di putaran berikutnya.
        }
    }

    private void poll() throws Exception {
        SharedPreferences p = prefs(this);
        String token = p.getString(KEY_TOKEN, null);
        String base = p.getString(KEY_BASE, null);
        if (token == null || base == null) {
            stopSelf();
            return;
        }
        String cursor = p.getString(KEY_CURSOR, "");
        Uri.Builder uri = Uri.parse(base).buildUpon().appendEncodedPath("api/hr-notifications/device");
        if (!cursor.isEmpty()) uri.appendQueryParameter("after", cursor);

        HttpURLConnection connection = (HttpURLConnection) new URL(uri.build().toString()).openConnection();
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(15_000);
        connection.setRequestProperty("X-Device-Token", token);
        connection.setRequestProperty("Accept", "application/json");
        try {
            int status = connection.getResponseCode();
            if (status == 401) {
                // Token dicabut (logout di perangkat lain, akun nonaktif): berhenti.
                p.edit().remove(KEY_TOKEN).remove(KEY_CURSOR).apply();
                stopSelf();
                return;
            }
            if (status != 200) return;
            StringBuilder text = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) text.append(line);
            }
            JSONObject json = new JSONObject(text.toString());
            JSONArray items = json.optJSONArray("items");
            String nextCursor = cursor;
            if (items != null) {
                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.getJSONObject(i);
                    HrNotifier.show(this, item.optString("id"), item.optString("title", "Pengajuan baru"), item.optString("body", ""));
                    // Kursor hanya maju mengikuti baris yang sudah tampil
                    // (stempel waktu server apa adanya).
                    nextCursor = item.optString("created_at", nextCursor);
                }
            }
            if (!nextCursor.equals(cursor)) p.edit().putString(KEY_CURSOR, nextCursor).apply();
        } finally {
            connection.disconnect();
        }
    }
}
