package app.pospro.terminal;

import android.content.Context;
import android.media.AudioAttributes;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import java.util.Locale;

/**
 * Suara robot yang membacakan pesanan ("Pesanan masuk. Meja 5.").
 *
 * WebView Android tidak punya speechSynthesis, jadi ucapan dari web selalu
 * diam di APK. Di sini dipakai mesin Text-to-Speech milik HP pada stream ALARM,
 * sama seperti OrderAlarm: tidak butuh sentuhan dan tidak ikut volume media.
 *
 * Seluruh status hanya disentuh dari main thread.
 */
final class OrderVoice {

    static final String OK = "OK";
    /** Tetap diucapkan, tetapi dengan logat bahasa lain. */
    static final String NO_INDONESIAN = "NO_INDONESIAN";
    static final String NO_ENGINE = "NO_ENGINE";
    static final String FAILED = "FAILED";

    interface Callback { void done(String status); }

    private static final long START_TIMEOUT_MS = 10_000L;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static TextToSpeech tts;
    private static boolean ready;
    private static boolean indonesian;
    private static int engineGeneration;
    private static Request current;

    private static final class Request {
        final String text;
        final int repeat;
        final float volume;
        final String id = "order-voice-" + System.nanoTime();
        boolean retried;
        private Callback callback;

        Request(String text, int repeat, float volume, Callback callback) {
            this.text = text;
            this.repeat = repeat;
            this.volume = volume;
            this.callback = callback;
        }

        void finish(String status) {
            Callback cb = callback;
            callback = null;
            if (cb != null) cb.done(status);
        }
    }

    private OrderVoice() {}

    /** Siapkan mesin lebih awal supaya pesanan pertama tidak menunggu. */
    static void warmUp(Context context) {
        Context app = context.getApplicationContext();
        MAIN.post(() -> ensureEngine(app));
    }

    static void speak(Context context, String text, int repeat, float volume, Callback callback) {
        Context app = context.getApplicationContext();
        Request request = new Request(text, repeat, volume, callback);
        MAIN.post(() -> {
            if (current != null) current.finish(OK);
            current = request;
            MAIN.postDelayed(() -> request.finish(ready ? FAILED : NO_ENGINE), START_TIMEOUT_MS);
            ensureEngine(app);
            if (ready) utter(app, request);
        });
    }

    static void stop() {
        MAIN.post(() -> {
            if (current != null) current.finish(OK);
            current = null;
            if (tts != null && ready) tts.stop();
        });
    }

    private static void ensureEngine(Context app) {
        if (tts != null) return;
        int generation = ++engineGeneration;
        // onInit bisa terpanggil sebelum konstruktor selesai; post() menjamin
        // variabel tts sudah terisi.
        tts = new TextToSpeech(app, status -> MAIN.post(() -> onReady(app, generation, status)));
    }

    private static void onReady(Context app, int generation, int status) {
        if (generation != engineGeneration || tts == null) return;
        if (status != TextToSpeech.SUCCESS) {
            release();
            if (current != null) current.finish(NO_ENGINE);
            current = null;
            return;
        }
        ready = true;
        tts.setAudioAttributes(new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build());
        tts.setSpeechRate(0.92f);
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                MAIN.post(() -> {
                    if (current == null || !utteranceId.equals(current.id)) return;
                    // Alarm baru dimatikan setelah suara benar-benar mulai; bila
                    // mesin suara gagal, alarm tetap berbunyi penuh.
                    OrderAlarm.stop();
                    current.finish(indonesian ? OK : NO_INDONESIAN);
                });
            }

            @Override
            public void onDone(String utteranceId) { }

            @Override
            public void onError(String utteranceId) {
                MAIN.post(() -> {
                    if (current != null && utteranceId.equals(current.id)) current.finish(FAILED);
                });
            }
        });
        if (current != null) utter(app, current);
    }

    private static void utter(Context app, Request request) {
        // Diperiksa tiap kali: data suara Indonesia bisa baru dipasang.
        indonesian = tts.setLanguage(new Locale("id", "ID")) >= TextToSpeech.LANG_AVAILABLE;
        if (!indonesian) tts.setLanguage(Locale.getDefault());
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, request.volume);
        int result = tts.speak(request.text, TextToSpeech.QUEUE_FLUSH, params, request.id);
        if (result != TextToSpeech.SUCCESS) {
            // Layanan suara dimatikan sistem: sambungkan ulang satu kali.
            release();
            if (request.retried) {
                request.finish(FAILED);
                return;
            }
            request.retried = true;
            ensureEngine(app);
            return;
        }
        for (int i = 1; i < request.repeat; i++) {
            tts.speak(request.text, TextToSpeech.QUEUE_ADD, params, request.id + "-" + i);
        }
    }

    private static void release() {
        ready = false;
        engineGeneration++;
        if (tts != null) {
            try { tts.shutdown(); } catch (RuntimeException ignored) { }
            tts = null;
        }
    }
}
