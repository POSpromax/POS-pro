package app.pospro.terminal;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * Bunyi pesanan masuk yang NYARING, diputar native lewat jalur alarm.
 *
 * Audio web (Web Audio/speech) di WebView butuh sentuhan dulu dan ikut volume
 * media yang sering dikecilkan, sehingga di tablet kasir pesanan self-order
 * bisa masuk tanpa suara. Di sini nada alarm bawaan HP diputar pada stream
 * ALARM (tidak bergantung pada sentuhan, mode senyap-media, atau volume
 * media), sekitar 4 detik, plus getar.
 */
final class OrderAlarm {

    private static final long PLAY_MS = 4000L;
    private static MediaPlayer player;
    private static final Handler HANDLER = new Handler(Looper.getMainLooper());
    private static final Runnable STOP = OrderAlarm::stop;

    private OrderAlarm() {}

    static synchronized void ring(Context context) {
        stop();
        Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        try {
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
            mp.setDataSource(context.getApplicationContext(), uri);
            mp.setLooping(true);
            mp.prepare();
            mp.start();
            player = mp;
            HANDLER.postDelayed(STOP, PLAY_MS);
        } catch (Exception ignored) {
            stop();
        }
        vibrate(context);
    }

    static synchronized void stop() {
        HANDLER.removeCallbacks(STOP);
        if (player != null) {
            try { player.stop(); } catch (Exception ignored) { }
            try { player.release(); } catch (Exception ignored) { }
            player = null;
        }
    }

    /** Volume alarm HP dalam persen (0 = alarm dimatikan di HP). */
    static int alarmVolumePercent(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return -1;
        int max = audio.getStreamMaxVolume(AudioManager.STREAM_ALARM);
        if (max <= 0) return -1;
        return Math.round(audio.getStreamVolume(AudioManager.STREAM_ALARM) * 100f / max);
    }

    private static void vibrate(Context context) {
        Vibrator vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        if (vibrator == null || !vibrator.hasVibrator()) return;
        long[] pattern = { 0, 400, 200, 400, 200, 600 };
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1));
        } else {
            vibrator.vibrate(pattern, -1);
        }
    }
}
