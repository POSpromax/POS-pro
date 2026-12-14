package app.pospro.terminal;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Notifikasi sistem Android untuk web yang dimuat di WebView.
 *
 * WebView tidak mendukung Notification API web, jadi pengajuan izin/kasbon/
 * tukar shift yang diterima lewat realtime ditampilkan lewat plugin ini:
 * muncul di status bar, berbunyi, dan bergetar walau layar sedang di aplikasi
 * lain (selama proses aplikasi hidup — foreground service printer menjaganya).
 *
 * JS: window.Capacitor.Plugins.PosNotify.show({ id, title, body })
 */
@CapacitorPlugin(name = "PosNotify")
public class PosNotifyPlugin extends Plugin {

    private static final String CHANNEL_ID = "hr_requests";

    private void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, "Pengajuan karyawan", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Izin, kasbon, dan tukar shift yang perlu ditinjau");
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }

    @PluginMethod
    public void show(PluginCall call) {
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("NOTIFICATION_PERMISSION_DENIED");
            return;
        }
        ensureChannel(context);

        String title = call.getString("title", "POS-PRO");
        String body = call.getString("body", "");
        String key = call.getString("id", String.valueOf(System.currentTimeMillis()));

        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("notificationId", key);
        PendingIntent pending = PendingIntent.getActivity(
            context, key.hashCode(), open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(pending);

        try {
            NotificationManagerCompat.from(context).notify(key.hashCode(), builder.build());
            JSObject result = new JSObject();
            result.put("shown", true);
            call.resolve(result);
        } catch (SecurityException error) {
            call.reject("NOTIFICATION_PERMISSION_DENIED");
        }
    }
}
