/**
 * Synthesizes audio notification chimes for POS / KDS / Self-Order events.
 * Uses native Web Audio API with safe autoplay gesture unlock and singleton AudioContext.
 */

let sharedAudioCtx: AudioContext | null = null;
let audioUnlockedByGesture = false;

const hasUserGesture = (): boolean => {
  if (typeof window === 'undefined') return false;
  if (audioUnlockedByGesture) return true;
  if ('userActivation' in navigator && (navigator as any).userActivation) {
    return (navigator as any).userActivation.hasBeenActive;
  }
  // Browser lama tanpa UserActivation API tetap harus menunggu listener
  // pointer/keyboard di bawah, jangan menganggap autoplay sudah diizinkan.
  return false;
};

const getAudioContext = (): AudioContext | null => {
  if (typeof window === 'undefined') return null;
  const AudioContextClass =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return null;

  // Membuat AudioContext saja sudah cukup untuk memicu warning autoplay di
  // Chrome. Jangan pernah membuatnya saat initial render/realtime bootstrap.
  if (!sharedAudioCtx && !hasUserGesture()) return null;

  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new AudioContextClass();
    } catch {
      return null;
    }
  }

  if (sharedAudioCtx.state === 'suspended' && hasUserGesture()) {
    sharedAudioCtx.resume().catch(() => {
      // Quietly ignore if browser autoplay blocks resume
    });
  }

  return sharedAudioCtx;
};

// Rantai keluaran bersama: penguat sesuai setelan volume + limiter. Dulu boost
// tetap 2.6 membuat chime memekakkan telinga di speaker tablet; sekarang kasir
// mengatur sendiri (bawaan 60%) dan limiter menjaga puncak tetap tanpa pecah.
let masterOutput: AudioNode | null = null;
let masterGain: GainNode | null = null;
let masterCtx: AudioContext | null = null;
/** Penguatan puncak pada volume 100%; 1.9 masih di bawah ambang limiter. */
const MAX_BOOST = 1.9;
const DEFAULT_VOLUME_PERCENT = 60;
let notificationVolume = DEFAULT_VOLUME_PERCENT / 100;

/** Batasi persen volume ke 0–100; nilai rusak/kosong kembali ke bawaan 60. */
export const clampVolumePercent = (value: unknown): number => {
  if (value === null || value === undefined || value === '') return DEFAULT_VOLUME_PERCENT;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_VOLUME_PERCENT;
  return Math.min(100, Math.max(0, Math.round(numeric)));
};

/** Nama preset rusak (null/angka) tidak boleh membuat chime hilang diam-diam. */
export const normalizeSoundPreset = (value: unknown, fallback = 'Customer Order'): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || fallback;
};

export const getNotificationVolumePercent = (): number => Math.round(notificationVolume * 100);

/**
 * Setel kenyaringan seluruh chime (0–100). Aman dipanggil kapan saja: node
 * penguat yang sudah ada langsung diikuti tanpa perlu membuat AudioContext baru.
 */
export const setNotificationVolume = (percent: unknown): number => {
  const clamped = clampVolumePercent(percent);
  notificationVolume = clamped / 100;
  if (masterGain && masterCtx) {
    try {
      masterGain.gain.setTargetAtTime(Math.max(0.0001, notificationVolume * MAX_BOOST), masterCtx.currentTime, 0.02);
    } catch {
      masterGain.gain.value = Math.max(0.0001, notificationVolume * MAX_BOOST);
    }
  }
  return clamped;
};

const getOutput = (ctx: AudioContext): AudioNode => {
  if (masterOutput && masterCtx === ctx) return masterOutput;
  const boost = ctx.createGain();
  boost.gain.value = Math.max(0.0001, notificationVolume * MAX_BOOST);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.knee.value = 6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  boost.connect(limiter);
  limiter.connect(ctx.destination);
  masterOutput = boost;
  masterGain = boost;
  masterCtx = ctx;
  return boost;
};

/**
 * Tablet kasir yang lama diam sering men-suspend AudioContext; dulu bunyi
 * langsung dilewati sehingga pesanan masuk tanpa suara. Sekarang dicoba
 * resume dulu (sudah pernah ada sentuhan), lalu baru dimainkan.
 */
// Bunyi yang tertahan karena browser belum mengizinkan audio (tablet baru
// dimuat ulang/deploy dan belum disentuh). Dulu bunyi ini HILANG diam-diam;
// sekarang disimpan dan diputar begitu layar disentuh pertama kali.
let pendingSounds: Array<{ at: number; run: () => void }> = [];
const PENDING_TTL_MS = 10 * 60 * 1000;
const audioReadyListeners = new Set<(ready: boolean) => void>();
const emitAudioReady = () => audioReadyListeners.forEach((cb) => cb(isAudioReady()));

export const isAudioReady = (): boolean => Boolean(sharedAudioCtx && sharedAudioCtx.state === 'running');
export const subscribeAudioReady = (cb: (ready: boolean) => void) => {
  audioReadyListeners.add(cb);
  return () => { audioReadyListeners.delete(cb); };
};
const flushPendingSounds = () => {
  const now = Date.now();
  const due = pendingSounds.filter((p) => now - p.at < PENDING_TTL_MS);
  pendingSounds = [];
  due.slice(-3).forEach((p, i) => window.setTimeout(p.run, i * 2500));
};

const withRunningContext = (play: (ctx: AudioContext) => void, retry?: () => void) => {
  const ctx = getAudioContext();
  const queue = () => {
    if (retry) {
      pendingSounds.push({ at: Date.now(), run: retry });
      emitAudioReady();
    }
  };
  if (!ctx) { queue(); return; }
  if (ctx.state === 'running') { play(ctx); return; }
  if (!hasUserGesture()) { queue(); return; }
  ctx.resume().then(() => {
    if (ctx.state === 'running') play(ctx); else queue();
    emitAudioReady();
  }).catch(queue);
};

/** Dipanggil dari tombol "Aktifkan suara": membuka audio & suara robot sekaligus. */
export const unlockAudioNow = () => {
  audioUnlockedByGesture = true;
  const ctx = getAudioContext();
  const done = () => { emitAudioReady(); flushPendingSounds(); };
  if (ctx && ctx.state !== 'running') ctx.resume().then(done).catch(done); else done();
  try {
    // Chrome hanya mengizinkan speechSynthesis setelah aktivasi pengguna;
    // ucapan kosong di dalam gesture "membuka" mesin suara.
    if ('speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(' '));
  } catch { /* abaikan */ }
};

const pickIndonesianVoice = (): SpeechSynthesisVoice | null => {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  return voices.find((v) => v.lang?.toLowerCase() === 'id-id')
    || voices.find((v) => v.lang?.toLowerCase().startsWith('id'))
    || null;
};

/**
 * OK: diucapkan. NO_INDONESIAN: diucapkan dengan logat bahasa lain.
 * NO_ENGINE/FAILED: mesin suara HP tidak ada/gagal. ALARM_MUTED: volume alarm HP nol.
 * APK_OUTDATED: APK lama tanpa suara native. UNSUPPORTED: browser tanpa suara.
 */
export type VoiceStatus = 'OK' | 'NO_INDONESIAN' | 'NO_ENGINE' | 'FAILED' | 'ALARM_MUTED' | 'APK_OUTDATED' | 'UNSUPPORTED';

type NativeVoice = {
  speak?: (options: { text: string; repeat: number; volume: number }) => Promise<{ status: VoiceStatus; alarmVolume: number }>;
  openVoiceSettings?: () => Promise<void>;
};

// WebView Android tidak pernah mendukung speechSynthesis, jadi di APK suara
// robot harus lewat plugin native PosNotify.speak (APK 1.5+).
const getNativeVoice = (): NativeVoice | undefined => {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Capacitor?: { Plugins?: { PosNotify?: NativeVoice } } }).Capacitor?.Plugins?.PosNotify;
};

/** Berjalan di APK lama yang belum punya suara robot native. */
export const isVoiceApkOutdated = (): boolean => {
  const native = getNativeVoice();
  return Boolean(native && !native.speak);
};

export const canOpenVoiceSettings = (): boolean => Boolean(getNativeVoice()?.openVoiceSettings);
export const openVoiceSettings = async (): Promise<boolean> => {
  try {
    const native = getNativeVoice();
    if (!native?.openVoiceSettings) return false;
    await native.openVoiceSettings();
    return true;
  } catch { return false; }
};

/** Suara robot: membacakan teks dalam bahasa Indonesia (mis. "Pesanan masuk, meja lima"). */
export const speakAnnouncement = async (text: string, repeat = 2): Promise<VoiceStatus> => {
  if (typeof window === 'undefined' || !text.trim()) return 'UNSUPPORTED';
  const native = getNativeVoice();
  if (native?.speak) {
    try {
      const result = await native.speak({ text, repeat, volume: Math.max(0, Math.min(1, notificationVolume)) });
      if (result.alarmVolume === 0 && (result.status === 'OK' || result.status === 'NO_INDONESIAN')) return 'ALARM_MUTED';
      return result.status;
    } catch { return 'FAILED'; }
  }
  if (!('speechSynthesis' in window)) return native ? 'APK_OUTDATED' : 'UNSUPPORTED';
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const voice = pickIndonesianVoice();
    for (let i = 0; i < repeat; i += 1) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'id-ID';
      if (voice) u.voice = voice;
      // Ikuti setelan volume yang sama supaya robot tidak lebih nyaring dari chime.
      u.volume = Math.max(0, Math.min(1, notificationVolume));
      u.rate = 0.92;
      u.pitch = 1;
      synth.speak(u);
    }
    return 'OK';
  } catch { return 'FAILED'; /* perangkat tanpa TTS: cukup bunyi */ }
};

/**
 * Pengumuman pesanan pelanggan: bunyi alarm nyaring lalu suara robot
 * menyebut nomor meja / platform. Bila audio belum diizinkan browser,
 * seluruh pengumuman diantrekan dan diputar saat layar disentuh. Suara native
 * di APK tidak butuh sentuhan, jadi tidak ikut diantrekan.
 */
export const announceCustomerOrder = (
  text: string,
  preset = 'Customer Order',
  voiceEnabled = true,
  onVoiceResult?: (status: VoiceStatus) => void,
) => {
  // Nama preset dari database bisa null/rusak. Tanpa normalisasi ini,
  // playSelfOrderAlertSound melempar galat dan pesanan masuk tanpa suara sama
  // sekali — sementara tombol "Test" di Pengaturan tetap berbunyi karena sudah
  // dinormalisasi lebih dulu.
  const chimePreset = normalizeSoundPreset(preset, 'Customer Order');
  const speak = () => window.setTimeout(() => {
    void speakAnnouncement(text).then((status) => onVoiceResult?.(status));
  }, 1900);
  const nativeVoice = Boolean(getNativeVoice()?.speak);
  if (voiceEnabled && nativeVoice) speak();
  const run = () => {
    // Tanpa suara robot, chime diulang agar tidak tertelan ramainya resto.
    // Dengan suara robot, chime sekali saja supaya kalimatnya tidak tertimpa.
    playSelfOrderAlertSound(chimePreset, !voiceEnabled);
    if (voiceEnabled && !nativeVoice) speak();
  };
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'running') { run(); return; }
  withRunningContext(() => run(), run);
};

// Pembuka audio PERMANEN. Dulu listener ini sekali pakai (`once`): setelah
// sentuhan pertama ia dilepas, sehingga bila browser/WebView menangguhkan
// AudioContext (layar terkunci, aplikasi ke latar belakang, tab tersembunyi)
// tidak ada lagi yang menyalakannya kembali — pesanan berikutnya masuk antrean
// diam-diam dan kasir tidak mendengar apa pun. Sekarang setiap sentuhan dan
// setiap kali layar kembali terlihat mencoba menyalakan ulang audio serta
// memutar pesanan yang tertunda.
if (typeof window !== 'undefined') {
  let watchedCtx: AudioContext | null = null;
  const watchState = () => {
    if (!sharedAudioCtx || watchedCtx === sharedAudioCtx) return;
    watchedCtx = sharedAudioCtx;
    sharedAudioCtx.addEventListener('statechange', () => {
      emitAudioReady();
      if (sharedAudioCtx?.state === 'running') flushPendingSounds();
    });
  };
  const wakeAudio = (fromGesture: boolean) => {
    if (fromGesture) audioUnlockedByGesture = true;
    const ctx = getAudioContext();
    watchState();
    const done = () => { emitAudioReady(); if (ctx?.state === 'running') flushPendingSounds(); };
    if (ctx && ctx.state !== 'running') {
      ctx.resume().then(done).catch(() => emitAudioReady());
    } else if (ctx) {
      done();
    }
  };
  const onGesture = () => wakeAudio(true);
  window.addEventListener('pointerdown', onGesture, { passive: true, capture: true });
  window.addEventListener('keydown', onGesture, { passive: true });
  window.addEventListener('touchstart', onGesture, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && hasUserGesture()) wakeAudio(false);
  });
  window.addEventListener('focus', () => { if (hasUserGesture()) wakeAudio(false); });
}

/**
 * Synthesizes named UI notification presets. Preset names shown in Settings
 * intentionally have different patterns so the Test button reflects the real
 * operational event instead of several labels producing the same chime.
 */
export const playNewOrderSound = (preset = 'Kitchen Order') => {
  try {
    withRunningContext((ctx) => {

    const normalized = String(preset || '').trim().toLocaleLowerCase('id-ID');
    const isSiren = normalized.includes('alarm') || normalized.includes('siren');
    const isWarning = normalized.includes('warning') || normalized.includes('beep');
    const isCash = normalized.includes('cash register') || normalized.includes('register');
    const isSuccess = normalized.includes('success');
    const isKitchen = normalized.includes('kitchen');

    type Tone = { freq: number; time: number; duration: number; wave?: OscillatorType; gain?: number };
    let notes: Tone[];

    if (isSiren) {
      notes = [
        { freq: 920, time: 0, duration: 0.16, wave: 'square', gain: 0.32 },
        { freq: 1320, time: 0.2, duration: 0.16, wave: 'square', gain: 0.32 },
        { freq: 920, time: 0.4, duration: 0.16, wave: 'square', gain: 0.32 },
        { freq: 1480, time: 0.6, duration: 0.3, wave: 'square', gain: 0.34 },
      ];
    } else if (isWarning) {
      notes = [
        { freq: 880, time: 0, duration: 0.13, wave: 'square', gain: 0.22 },
        { freq: 880, time: 0.2, duration: 0.2, wave: 'square', gain: 0.22 },
      ];
    } else if (isCash) {
      // Short high-low metallic register cue; intentionally distinct from success.
      notes = [
        { freq: 1567.98, time: 0, duration: 0.08, wave: 'triangle', gain: 0.18 },
        { freq: 1174.66, time: 0.07, duration: 0.09, wave: 'triangle', gain: 0.17 },
        { freq: 1975.53, time: 0.16, duration: 0.2, wave: 'sine', gain: 0.19 },
      ];
    } else if (isSuccess) {
      // Warm ascending confirmation.
      notes = [
        { freq: 523.25, time: 0, duration: 0.13, wave: 'sine', gain: 0.2 },
        { freq: 659.25, time: 0.11, duration: 0.14, wave: 'sine', gain: 0.21 },
        { freq: 783.99, time: 0.23, duration: 0.32, wave: 'sine', gain: 0.2 },
      ];
    } else if (isKitchen) {
      // Crisp double-call that cuts through kitchen noise without sounding urgent.
      notes = [
        { freq: 659.25, time: 0, duration: 0.12, wave: 'triangle', gain: 0.23 },
        { freq: 987.77, time: 0.14, duration: 0.18, wave: 'triangle', gain: 0.24 },
        { freq: 783.99, time: 0.38, duration: 0.12, wave: 'triangle', gain: 0.22 },
        { freq: 1174.66, time: 0.52, duration: 0.24, wave: 'triangle', gain: 0.24 },
      ];
    } else {
      notes = [
        { freq: 659.25, time: 0, duration: 0.15, wave: 'sine', gain: 0.22 },
        { freq: 783.99, time: 0.12, duration: 0.15, wave: 'sine', gain: 0.22 },
        { freq: 1046.5, time: 0.24, duration: 0.36, wave: 'sine', gain: 0.22 },
      ];
    }

    notes.forEach((note) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const startAt = ctx.currentTime + note.time;
      const peak = note.gain ?? 0.22;

      osc.type = note.wave ?? 'sine';
      osc.frequency.setValueAtTime(note.freq, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.linearRampToValueAtTime(peak, startAt + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + note.duration);

      osc.connect(gain);
      gain.connect(getOutput(ctx));
      osc.start(startAt);
      osc.stop(startAt + note.duration + 0.02);
    });
    });
  } catch {
    // Browser autoplay / unavailable audio should never break POS workflow.
  }
};

/**
 * Urgent 2-tone warning alarm sound for overdue kitchen orders (> 15 mins).
 */
export const playWarningAlarmSound = () => {
  try {
    withRunningContext((ctx) => {

    const notes = [
      { freq: 880, time: 0, duration: 0.12 },     // A5
      { freq: 880, time: 0.18, duration: 0.18 }    // A5 beep
    ];

    notes.forEach((note) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'square';
      osc.frequency.setValueAtTime(note.freq, ctx.currentTime + note.time);

      gain.gain.setValueAtTime(0, ctx.currentTime + note.time);
      gain.gain.linearRampToValueAtTime(0.2, ctx.currentTime + note.time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + note.time + note.duration);

      osc.connect(gain);
      gain.connect(getOutput(ctx));

      osc.start(ctx.currentTime + note.time);
      osc.stop(ctx.currentTime + note.time + note.duration);
    });
    });
  } catch (err) {
    // Suppress console warning for autoplay restriction
  }
};

/**
 * LOUD, attention-grabbing alert sound for incoming Self-Order from customer phone.
 * `repeat` default true: satu kali bunyi mudah tertelan ramainya resto.
 */
export const playSelfOrderAlertSound = (preset = 'Customer Order', repeat = true) => {
  try {
    withRunningContext((ctx) => {

    const warningOnly = normalizeSoundPreset(preset, 'Customer Order').toLocaleLowerCase('id-ID').includes('warning');
    const bursts = warningOnly ? [
      { freq: 1000, time: 0, duration: 0.18 },
      { freq: 1000, time: 0.24, duration: 0.24 },
    ] : [
      { freq: 1200, time: 0, duration: 0.12 },
      { freq: 800, time: 0.14, duration: 0.12 },
      { freq: 1200, time: 0.28, duration: 0.15 },
      { freq: 1400, time: 0.55, duration: 0.12 },
      { freq: 900, time: 0.69, duration: 0.12 },
      { freq: 1400, time: 0.83, duration: 0.15 },
      { freq: 1600, time: 1.1, duration: 0.14 },
      { freq: 1000, time: 1.26, duration: 0.14 },
      { freq: 1600, time: 1.42, duration: 0.35 },
    ];
    // Ulang pola sekali lagi: satu kali bunyi mudah tertelan ramainya resto.
    if (!warningOnly && repeat) bursts.push(...bursts.map((n) => ({ ...n, time: n.time + 2.0 })));

    bursts.forEach((note) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'square';
      osc.frequency.setValueAtTime(note.freq, ctx.currentTime + note.time);

      gain.gain.setValueAtTime(0, ctx.currentTime + note.time);
      gain.gain.linearRampToValueAtTime(warningOnly ? 0.26 : 0.4, ctx.currentTime + note.time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + note.time + note.duration);

      osc.connect(gain);
      gain.connect(getOutput(ctx));

      osc.start(ctx.currentTime + note.time);
      osc.stop(ctx.currentTime + note.time + note.duration);
    });
    });
  } catch (err) {
    // Suppress console warning for autoplay restriction
  }
};
