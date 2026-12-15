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

/**
 * Satu pintu untuk notifikasi pengajuan karyawan, dipakai plugin (WebView
 * hidup) dan InboxService (latar belakang). ID notifikasi = hash ID baris
 * hr_notifications, jadi kiriman ganda dari dua jalur hanya menimpa kartu yang
 * sama dan berbunyi sekali (setOnlyAlertOnce).
 */
final class HrNotifier {

    static final String CHANNEL_ID = "hr_requests";

    private HrNotifier() {}

    static boolean canPost(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled();
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, "Pengajuan karyawan", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Izin, kasbon, dan tukar shift yang perlu ditinjau");
        channel.enableVibration(true);
        channel.enableLights(true);
        manager.createNotificationChannel(channel);
    }

    static PendingIntent openApp(Context context, String key) {
        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        open.putExtra("notificationId", key);
        return PendingIntent.getActivity(
            context, key.hashCode(), open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** @return false bila izin notifikasi tidak ada. */
    static boolean show(Context context, String key, String title, String body) {
        if (!canPost(context)) return false;
        ensureChannel(context);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_pospro)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(openApp(context, key));
        try {
            NotificationManagerCompat.from(context).notify(key.hashCode(), builder.build());
            return true;
        } catch (SecurityException error) {
            return false;
        }
    }
}
