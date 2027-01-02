import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { Award, Camera, MapPin, UserCheck, Delete, CheckCircle2, Clock, Video, ShieldCheck, XCircle, Loader2, Circle } from 'lucide-react';
import { AttendanceRecord, Branch, RestaurantProfile, UserAccount } from '../../types/pos';
import { cloudReadiness } from '../../lib/runtimeEnv';
import { uploadImage, type UploadedMedia } from '../../services/cloudinaryMedia';
import { optimizeCloudinaryImage } from '../../utils/imageUrl';
import { DBStorage } from '../../services/dbStorage';
import { AttendanceHrPanel } from './AttendanceHrPanel';
import { AttendanceConflictError, fetchAttendanceContext, type AttendanceContext } from '../../services/attendanceService';
import { loadHrData, type HrPenaltyRecord, type HrPerformanceReviewRecord } from '../../services/hrService';
import { gradeBadgeStyle } from '../../utils/hrPerformance';
import { acquireBestGeoPosition, geoDistanceMeters, type GeoPositionSample } from '../../utils/geolocation';

interface AttendanceViewProps {
  attendanceRecords: AttendanceRecord[];
  onSaveAttendance: (record: AttendanceRecord) => void | Promise<void>;
  activeUser: UserAccount;
  staffAccounts: UserAccount[];
  profile: RestaurantProfile;
  currentBranch: Branch;
  terminalMode?: boolean;
  configReady?: boolean;
  /** Disematkan di dalam tab Absensi & Matriks pada menu SDM, Absensi & Payroll (tanpa nested scroll & tanpa tab bar ganda). */
  embedded?: boolean;
  onShowToast: (title: string, message: string) => void;
}

type AttendanceStep = 'PIN' | 'SELFIE_GPS' | 'SUCCESS';
type VerifiedGpsPosition = GeoPositionSample & { distance: number; effectiveDistance: number };
type GpsVerification = { valid: boolean; sample?: VerifiedGpsPosition; pointId?: string };
/** Layar absen bisa terbuka semalaman; status lebih tua dari ini dibaca ulang. */
const CONTEXT_MAX_AGE_MS = 3 * 60_000;
const UPLOAD_TIMEOUT_MS = 60_000;

const withTimeout = <T,>(task: Promise<T>, ms: number, message: string): Promise<T> => new Promise((resolve, reject) => {
  const timer = window.setTimeout(() => reject(new Error(message)), ms);
  task.then(resolve, reject).finally(() => window.clearTimeout(timer));
});

const WEEK_DAYS = [
  { day: 1, short: 'Sen', label: 'Senin' },
  { day: 2, short: 'Sel', label: 'Selasa' },
  { day: 3, short: 'Rab', label: 'Rabu' },
  { day: 4, short: 'Kam', label: 'Kamis' },
  { day: 5, short: 'Jum', label: 'Jumat' },
  { day: 6, short: 'Sab', label: 'Sabtu' },
  { day: 0, short: 'Min', label: 'Minggu' },
] as const;

const effectiveWorkDays = (staff: UserAccount, profile: RestaurantProfile): number[] => {
  if (Array.isArray(staff.workDays) && staff.workDays.length > 0) {
    return [...new Set(staff.workDays)].filter((day) => day >= 0 && day <= 6);
  }
  const offDays = new Set((profile.weeklyOffDays || []).filter((day) => day >= 0 && day <= 6));
  return WEEK_DAYS.map((day) => day.day).filter((day) => !offDays.has(day));
};

/**
 * Jam berjalan dipisahkan ke komponen memo sendiri supaya detak 1 detik TIDAK
 * me-rerender seluruh halaman Presensi & matriks ribuan sel saat sedang di-scroll.
 * Formatter di-cache sekali agar tidak membuat Intl baru setiap detik.
 */
const liveClockTimeFormatter = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const liveClockDateFormatter = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'short' });

const LiveAttendanceClock = React.memo(({ branchName }: { branchName: string }) => {
  const [nowTs, setNowTs] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNowTs(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="flex w-full items-center gap-3 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-[var(--card-shadow)] sm:w-auto">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
        <Clock className="h-4 w-4" />
      </span>
      <div className="ml-auto text-right sm:ml-0">
        <p className="font-mono text-base font-extrabold leading-none tracking-tight text-[var(--text-primary)] tabular-nums sm:text-lg">
          {liveClockTimeFormatter.format(nowTs)}
        </p>
        <p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">
          {liveClockDateFormatter.format(nowTs)} · {branchName}
        </p>
      </div>
    </div>
  );
});

export const AttendanceView: React.FC<AttendanceViewProps> = ({
  attendanceRecords,
  onSaveAttendance,
  activeUser,
  staffAccounts,
  profile,
  currentBranch,
  terminalMode = false,
  configReady = true,
  embedded = false,
  onShowToast,
}) => {
  const eligibleStaff = useMemo(
    () => staffAccounts.filter(
      (staff) => staff.isActive !== false && staff.role !== 'OWNER' && staff.role !== 'SUPER_OWNER' && (!staff.branchIds?.length || staff.branchIds.includes(currentBranch.id)),
    ),
    [staffAccounts, currentBranch.id],
  );
  const eligibleStaffRef = useRef(eligibleStaff);
  eligibleStaffRef.current = eligibleStaff;
  const ownerManagementOnly = !terminalMode && (activeUser.role === 'OWNER' || activeUser.role === 'SUPER_OWNER');

  const [step, setStep] = useState<AttendanceStep>(terminalMode || cloudReadiness.supabase ? 'SELFIE_GPS' : 'PIN');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [selectedStaff, setSelectedStaff] = useState<UserAccount>(
    terminalMode
      ? (eligibleStaff.find((s) => s.id === activeUser.id) || activeUser)
      : cloudReadiness.supabase ? activeUser : eligibleStaff[0] || activeUser,
  );

  const [selfiePreview, setSelfiePreview] = useState('');
  const [selfieFile, setSelfieFile] = useState<File | null>(null);
  const [gpsMessage, setGpsMessage] = useState('GPS belum diverifikasi');
  const [uploadMessage, setUploadMessage] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [gpsPosition, setGpsPosition] = useState<VerifiedGpsPosition | null>(null);
  const [isGpsValid, setIsGpsValid] = useState(!profile.requireGpsActive);
  const [isVerifyingGps, setIsVerifyingGps] = useState(false);
  // Konteks absensi server: titik absen cabang + sesi OPEN lintas cabang.
  const [attendanceContext, setAttendanceContext] = useState<AttendanceContext | null>(null);
  const [myPerformanceReview, setMyPerformanceReview] = useState<HrPerformanceReviewRecord | null>(null);
  const [myActivePenalties, setMyActivePenalties] = useState<HrPenaltyRecord[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [contextStatus, setContextStatus] = useState<'loading' | 'ready' | 'error'>(
    cloudReadiness.supabase ? 'loading' : 'ready',
  );
  const contextLoadedAtRef = useRef(0);
  const contextSequenceRef = useRef(0);
  // Sesi > 14 jam dari hari sebelumnya: staf boleh memilih mulai shift baru.
  const [startNewShift, setStartNewShift] = useState(false);
  const [detectedPointId, setDetectedPointId] = useState('');
  // Percobaan yang belum terkonfirmasi memakai requestId yang sama, sehingga
  // ketukan ulang setelah sinyal putus tidak pernah menjadi absen kedua.
  const pendingAttemptRef = useRef<{ key: string; requestId: string } | null>(null);
  const uploadedSelfieRef = useRef<{ file: File; media: UploadedMedia } | null>(null);

  // Ringkasan presensi terakhir untuk layar sukses + kontrol daftar harian tanpa nested scroll.
  const [lastSaved, setLastSaved] = useState<AttendanceRecord | null>(null);
  const [successWorkMinutes, setSuccessWorkMinutes] = useState<number | null>(null);
  const [showAllTodayActivity, setShowAllTodayActivity] = useState(false);

  // Live WebCam Streaming States & Refs
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const permissionRequestKeyRef = useRef('');

  const stopCameraStream = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setIsCameraActive(false);
    setIsCameraReady(false);
  }, []);

  const startCameraStream = useCallback(async () => {
    setCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Browser ini tidak bisa membuka kamera. Buka absen lewat aplikasi POS-PRO atau Chrome terbaru.');
      return;
    }
    setIsStartingCamera(true);
    try {
      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      });
      mediaStreamRef.current = stream;
      setIsCameraActive(true);
    } catch (err) {
      console.warn('Gagal membuka kamera langsung:', err);
      const name = (err as { name?: string })?.name || '';
      setCameraError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Izin kamera ditolak. Buka pengaturan aplikasi/browser → izinkan Kamera, lalu ketuk Buka Kamera lagi.'
          : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? 'Kamera depan tidak ditemukan di perangkat ini.'
          : name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError'
          ? 'Kamera sedang dipakai aplikasi lain. Tutup aplikasi kamera/video call, lalu coba lagi.'
          : 'Kamera belum bisa dibuka. Ketuk Buka Kamera sekali lagi.',
      );
      setIsCameraActive(false);
    } finally {
      setIsStartingCamera(false);
    }
  }, [stopCameraStream]);

  useEffect(() => {
    const video = videoRef.current;
    const stream = mediaStreamRef.current;
    if (!isCameraActive || !video || !stream) return;
    video.srcObject = stream;
    void video.play().catch(() => {
      setCameraError('Preview kamera belum dapat diputar. Tekan coba ulang kamera.');
    });
  }, [isCameraActive]);

  const captureLiveSnapshot = useCallback(() => {
    if (!videoRef.current || !isCameraReady || videoRef.current.videoWidth === 0) {
      setCameraError('Kamera belum siap. Tunggu sampai preview terlihat lalu coba lagi.');
      return;
    }
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Mirror image for natural selfie feel
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    setSelfiePreview(dataUrl);

    canvas.toBlob(
      (blob) => {
        if (blob) {
          const file = new File([blob], `selfie-${Date.now()}.jpg`, { type: 'image/jpeg' });
          setSelfieFile(file);
        }
      },
      'image/jpeg',
      0.85
    );

    stopCameraStream();
  }, [isCameraReady, stopCameraStream]);

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, [stopCameraStream]);

  useEffect(() => {
    setStep(terminalMode || cloudReadiness.supabase ? 'SELFIE_GPS' : 'PIN');
    setPinInput('');
    setPinError('');
    setSelfiePreview('');
    setSelfieFile(null);
    setGpsMessage('GPS belum diverifikasi');
    setGpsPosition(null);
    setIsGpsValid(!profile.requireGpsActive);
    setIsVerifyingGps(false);
    setUploadMessage('');
    setSubmitError('');
    setAttendanceContext(null);
    setMyPerformanceReview(null);
    setMyActivePenalties([]);
    contextLoadedAtRef.current = 0;
    setStartNewShift(false);
    setDetectedPointId('');
    pendingAttemptRef.current = null;
    uploadedSelfieRef.current = null;
    stopCameraStream();

    if (terminalMode || cloudReadiness.supabase) {
      setSelectedStaff(eligibleStaffRef.current.find((s) => s.id === activeUser.id) || activeUser);
    }
  // Reset HANYA saat cabang/akun berganti. Dulu `eligibleStaff` ikut jadi
  // pemicu; karena daftar staf dibuat ulang tiap render aplikasi, layar absen
  // mengulang sendiri berkali-kali: kamera mati, selfie & GPS terhapus, dan
  // tombol "Buka Kamera"/"Konfirmasi GPS" terasa tidak bisa ditekan.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBranch.id, activeUser.id, terminalMode, stopCameraStream]);

  const todayRecords = useMemo(() => {
    const today = new Date().toDateString();
    return attendanceRecords
      .filter((record) => record.staffId === selectedStaff.id && new Date(record.timestamp).toDateString() === today)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  }, [attendanceRecords, selectedStaff.id]);

  const lastAttendance = todayRecords[todayRecords.length - 1];
  const openSession = attendanceContext?.openSession || null;
  const staleSession = attendanceContext?.staleSession || null;
  const resolveClockType = (context: AttendanceContext | null): 'CLOCK_IN' | 'CLOCK_OUT' => {
    if (context?.openSession) return context.openSession.overdue && startNewShift ? 'CLOCK_IN' : 'CLOCK_OUT';
    // Server sudah memastikan tidak ada sesi terbuka; riwayat lokal hanya
    // cadangan ketika status server tidak tersedia.
    if (context?.sessionsReady) return 'CLOCK_IN';
    return lastAttendance?.type === 'CLOCK_IN' ? 'CLOCK_OUT' : 'CLOCK_IN';
  };
  const clockType = resolveClockType(attendanceContext);
  const hasEligibleIdentity = terminalMode ? activeUser.isActive !== false : eligibleStaff.length > 0;
  const isAttendanceDisabled = profile.isAttendanceEnabled === false;
  // Karyawan yang sudah terlanjur masuk (sesi OPEN) tetap boleh clock-out agar
  // shift tidak menggantung walau tombol absensi outlet sedang dinonaktifkan.
  const isAttendanceBlocked = isAttendanceDisabled && clockType !== 'CLOCK_OUT';
  // Semua titik yang boleh dipakai karyawan ini, lintas cabang anggota.
  // Pilihan kosong = otomatis: titik terdekat yang masuk radius.
  const attendancePoints = useMemo(() => {
    if (attendanceContext?.memberLocations?.length) return attendanceContext.memberLocations;
    return (attendanceContext?.locations || []).map((item) => ({ ...item, branchId: currentBranch.id, branchName: currentBranch.name }));
  }, [attendanceContext, currentBranch.id, currentBranch.name]);
  const activeLocation = attendancePoints.find((item) => item.id === (selectedLocationId || detectedPointId))
    || (attendancePoints.length === 1 ? attendancePoints[0] : null)
    || null;
  const scheduledAssignment = attendanceContext?.assignment || null;
  const dayPlans = attendanceContext?.dayPlans || [];
  const todaySessions = attendanceContext?.todaySessions || [];
  const todayWorkedMinutes = attendanceContext?.todayMinutes || 0;
  const clockLabel = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const shortTime = (time: string) => String(time || '').slice(0, 5);

  // Titik absen & sesi terbuka dimuat per cabang. Bila tabel migrasi 068 belum
  // ada, server mengembalikan konteks kosong dan layar memakai titik lama.
  const loadAttendanceContext = useCallback(async (attempts = 1): Promise<AttendanceContext | null> => {
    const sequence = contextSequenceRef.current + 1;
    contextSequenceRef.current = sequence;
    const isCurrent = () => contextSequenceRef.current === sequence;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const context = await fetchAttendanceContext(currentBranch.id);
        if (!isCurrent()) return null;
        contextLoadedAtRef.current = Date.now();
        setAttendanceContext(context);
        setContextStatus('ready');
        // Tetap otomatis (titik terdekat) kecuali karyawan memilih titik sendiri.
        setSelectedLocationId((current) => (current && (context.memberLocations || context.locations || []).some((item) => item.id === current) ? current : ''));
        return context;
      } catch {
        if (!isCurrent()) return null;
        if (attempt < attempts) await new Promise((resolve) => window.setTimeout(resolve, attempt * 1_500));
        if (!isCurrent()) return null;
      }
    }
    setContextStatus('error');
    return null;
  }, [currentBranch.id]);

  useEffect(() => {
    if (!cloudReadiness.supabase || ownerManagementOnly) return undefined;
    setContextStatus((current) => (current === 'ready' && contextLoadedAtRef.current ? current : 'loading'));
    void loadAttendanceContext(3);
    const refreshIfOld = () => {
      if (document.visibilityState === 'visible' && Date.now() - contextLoadedAtRef.current > CONTEXT_MAX_AGE_MS) {
        void loadAttendanceContext(2);
      }
    };
    window.addEventListener('focus', refreshIfOld);
    document.addEventListener('visibilitychange', refreshIfOld);
    return () => {
      contextSequenceRef.current += 1;
      window.removeEventListener('focus', refreshIfOld);
      document.removeEventListener('visibilitychange', refreshIfOld);
    };
  }, [loadAttendanceContext, ownerManagementOnly, step, activeUser.id]);

  // Muat notifikasi kinerja (Grade Disiplin, Budaya Kerja & Penalti aktif) milik karyawan ini
  // untuk ditampilkan langsung di layar absen masing-masing.
  useEffect(() => {
    if (!cloudReadiness.supabase || ownerManagementOnly || !currentBranch.id || !selectedStaff.id) return undefined;
    let cancelled = false;
    const currentPeriod = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }).slice(0, 7);
    void loadHrData(currentBranch.id)
      .then((hr) => {
        if (cancelled) return;
        const ownReviews = (hr.performanceReviews || [])
          .filter((r) => r.user_id === selectedStaff.id)
          .sort((a, b) => String(b.period).localeCompare(String(a.period)));
        setMyPerformanceReview(ownReviews[0] || null);
        setMyActivePenalties(
          (hr.penalties || []).filter(
            (p) => p.user_id === selectedStaff.id && p.status === 'ACTIVE' && p.period === currentPeriod,
          ),
        );
      })
      .catch(() => {
        /* non-blocking: absen tetap berjalan walau ringkasan kinerja belum terbaca */
      });
    return () => { cancelled = true; };
  }, [ownerManagementOnly, currentBranch.id, selectedStaff.id]);

  const getScheduledStart = () => {
    if (scheduledAssignment?.starts_at) return String(scheduledAssignment.starts_at).slice(0, 5);
    if (selectedStaff.shiftStart) return selectedStaff.shiftStart;
    if (selectedStaff.role === 'KITCHEN') return profile.shiftScheduleKitchen || '07:00';
    if (selectedStaff.role === 'KASIR') return profile.shiftScheduleCashier || '08:00';
    if (selectedStaff.role === 'ADMIN' || selectedStaff.role === 'MANAGER') return profile.shiftScheduleAdmin || '08:00';
    return profile.shiftScheduleStaff || '09:00';
  };

  const verifyGps = async (useRecentValid = false): Promise<GpsVerification> => {
    if (!profile.requireGpsActive) {
      setIsGpsValid(true);
      return { valid: true, sample: gpsPosition || undefined };
    }
    // Titik absen cabang menang bila server sudah menyediakannya (migrasi 068).
    // Bila belum ada, pakai konfigurasi lama (tenant default + override cabang)
    // agar browser dan server menilai titik yang sama.
    const manualPoint = selectedLocationId ? attendancePoints.find((item) => item.id === selectedLocationId) || null : null;
    const autoCandidates = manualPoint ? [manualPoint] : attendancePoints;
    if (autoCandidates.length > 1) {
      // Mode otomatis lintas cabang: nilai setiap titik, pilih yang paling dekat.
      if (!navigator.geolocation) {
        setGpsMessage('GPS tidak tersedia di perangkat ini');
        setIsGpsValid(false);
        return { valid: false };
      }
      if (useRecentValid && isGpsValid && gpsPosition && detectedPointId && Date.now() - gpsPosition.capturedAt <= 60_000) {
        return { valid: true, sample: gpsPosition, pointId: detectedPointId };
      }
      const evaluateAll = (sample: GeoPositionSample) => {
        let best: { point: typeof autoCandidates[number]; distance: number; effective: number } | null = null;
        for (const point of autoCandidates) {
          const distance = geoDistanceMeters(point.latitude, point.longitude, sample.latitude, sample.longitude);
          const effective = Math.max(0, distance - Math.min(sample.accuracy, Math.max(5, point.maxAccuracyMeters || 80)));
          const inside = effective <= point.radiusMeters;
          const bestInside = best ? best.effective <= best.point.radiusMeters : false;
          if (!best || (inside && !bestInside) || (inside === bestInside && effective < best.effective)) best = { point, distance, effective };
        }
        return best!;
      };
      setIsVerifyingGps(true);
      setGpsMessage('Mencari titik GPS paling akurat…');
      try {
        const loosest = Math.max(...autoCandidates.map((point) => Math.max(5, point.maxAccuracyMeters || 80)));
        const best = await acquireBestGeoPosition({
          targetAccuracyMeters: loosest,
          timeoutMs: 15_000,
          accept: (sample) => {
            const candidate = evaluateAll(sample);
            return candidate.effective <= candidate.point.radiusMeters;
          },
          onSample: (sample, sampleCount) => {
            const progress = evaluateAll(sample);
            setGpsPosition({ ...sample, distance: progress.distance, effectiveDistance: progress.effective });
            setGpsMessage(`Meningkatkan akurasi GPS · sampel ${sampleCount} · terbaik ±${Math.round(sample.accuracy)} m`);
          },
        });
        const match = evaluateAll(best);
        const valid = match.effective <= match.point.radiusMeters;
        const sample = { ...best, distance: match.distance, effectiveDistance: match.effective };
        setGpsPosition(sample);
        setIsGpsValid(valid);
        setDetectedPointId(valid ? match.point.id : '');
        const where = match.point.branchId !== currentBranch.id ? ` (${match.point.branchName})` : '';
        setGpsMessage(valid
          ? `GPS valid · ${Math.round(match.distance)} m dari ${match.point.label}${where} · akurasi ±${Math.round(best.accuracy)} m`
          : `Di luar area · titik terdekat ${match.point.label}${where} ${Math.round(match.distance).toLocaleString('id-ID')} m (batas ${Math.round(match.point.radiusMeters)} m)`);
        return { valid, sample, pointId: valid ? match.point.id : undefined };
      } catch (error) {
        setGpsMessage(error instanceof Error ? error.message : 'GPS gagal diverifikasi');
        setIsGpsValid(false);
        return { valid: false };
      } finally {
        setIsVerifyingGps(false);
      }
    }
    const outletLatitude = activeLocation?.latitude ?? profile.gpsLatitude ?? currentBranch.gpsLatitude;
    const outletLongitude = activeLocation?.longitude ?? profile.gpsLongitude ?? currentBranch.gpsLongitude;
    const outletRadius = activeLocation?.radiusMeters ?? profile.gpsRadiusMeters ?? currentBranch.gpsRadiusMeters ?? 50;
    const maxAccuracy = Math.max(5, Number(activeLocation?.maxAccuracyMeters || profile.maxGpsAccuracyMeters || 80));
    const pointLabel = activeLocation?.label || 'outlet';
    if (!navigator.geolocation || outletLatitude === undefined || outletLongitude === undefined) {
      setGpsMessage('Konfigurasi GPS outlet belum lengkap');
      setIsGpsValid(false);
      return { valid: false };
    }

    if (
      useRecentValid
      && isGpsValid
      && gpsPosition
      && Date.now() - gpsPosition.capturedAt <= 60_000
    ) return { valid: true, sample: gpsPosition, pointId: activeLocation?.id };

    const evaluate = (sample: GeoPositionSample): GpsVerification => {
      const distance = geoDistanceMeters(outletLatitude, outletLongitude, sample.latitude, sample.longitude);
      // Akurasi TIDAK boleh menjadi gerbang tersendiri. Staf dapur berdiri paling
      // dalam di dalam bangunan sehingga akurasinya rutin di atas 100 m; menolak
      // mentah-mentah membuat mereka tidak pernah bisa absen sama sekali, sementara
      // kasir di dekat pintu selalu lolos. Sebaliknya akurasi juga tidak boleh jadi
      // kredit jarak tanpa batas: akurasi +/-2 km akan meloloskan absen dari rumah.
      // Karena itu akurasi memberi KELONGGARAN yang dibatasi maxAccuracy.
      const slack = Math.min(sample.accuracy, maxAccuracy);
      const effectiveDistance = Math.max(0, distance - slack);
      const evaluated = { ...sample, distance, effectiveDistance };
      return { valid: effectiveDistance <= outletRadius, sample: evaluated, pointId: activeLocation?.id };
    };

    setIsVerifyingGps(true);
    setGpsMessage('Mencari titik GPS paling akurat…');
    try {
      const best = await acquireBestGeoPosition({
        targetAccuracyMeters: maxAccuracy,
        timeoutMs: 15_000,
        accept: (sample) => evaluate(sample).valid,
        onSample: (sample, sampleCount) => {
          const progress = evaluate(sample);
          setGpsPosition(progress.sample || null);
          setGpsMessage(`Meningkatkan akurasi GPS · sampel ${sampleCount} · terbaik ±${Math.round(sample.accuracy)} m`);
        },
      });
      const result = evaluate(best);
      const sample = result.sample!;
      setGpsPosition(sample);
      setIsGpsValid(result.valid);
      // Jarak yang sangat jauh lebih informatif daripada sekadar akurasi buruk.
      // Ini langsung membedakan titik outlet salah dari sinyal indoor lemah.
      setGpsMessage(
        sample.effectiveDistance > outletRadius
          ? `Di luar area · ${Math.round(sample.distance).toLocaleString('id-ID')} m dari ${pointLabel} (batas ${Math.round(outletRadius)} m + toleransi akurasi ${Math.round(maxAccuracy)} m)`
          : `GPS valid · ${Math.round(sample.distance)} m dari ${pointLabel} · akurasi ±${Math.round(sample.accuracy)} m`,
      );
      return result;
    } catch (error) {
      setGpsMessage(error instanceof Error ? error.message : 'GPS gagal diverifikasi');
      setIsGpsValid(false);
      return { valid: false };
    } finally {
      setIsVerifyingGps(false);
    }
  };

  useEffect(() => {
    // Mode owner (hanya memantau dashboard presensi) TIDAK boleh menyalakan
    // kamera/GPS — owner tidak melakukan clock in/out. Bila sempat aktif, matikan.
    if (ownerManagementOnly) {
      stopCameraStream();
      return;
    }
    if (step !== 'SELFIE_GPS' || isAttendanceBlocked) return;
    const requestKey = `${currentBranch.id}:${selectedStaff.id}`;
    if (permissionRequestKeyRef.current === requestKey) return;
    permissionRequestKeyRef.current = requestKey;
    setGpsMessage(profile.requireGpsActive ? 'Meminta izin lokasi...' : 'GPS tidak diwajibkan');
    if (profile.requireGpsActive) void verifyGps();
    if (profile.requireSelfiePhoto) void startCameraStream();
  // Permission requests intentionally run once after a verified identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerManagementOnly, step, currentBranch.id, selectedStaff.id, isAttendanceBlocked, profile.requireGpsActive, profile.requireSelfiePhoto]);

  const verifyPin = useCallback((pin: string) => {
    setIsVerifying(true);
    const result = DBStorage.authenticateByPin(currentBranch.id, pin);
    if (result.success && result.user) {
      const found = staffAccounts.find((s) => s.id === result.user!.id);
      if (found) {
        setSelectedStaff(found);
        setPinInput('');
        setStep('SELFIE_GPS');
        setIsVerifying(false);
        return;
      }
    }
    setPinError(result.message || 'PIN tidak cocok. Coba lagi.');
    setPinInput('');
    setIsVerifying(false);
  }, [currentBranch.id, staffAccounts]);

  const handlePinKey = useCallback((digit: string) => {
    if (isVerifying) return;
    setPinInput((prev) => {
      const next = (prev + digit).slice(0, 6);
      if (next.length === 6) {
        setTimeout(() => verifyPin(next), 50);
      }
      return next;
    });
    setPinError('');
  }, [isVerifying, verifyPin]);

  const handleClockAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (isAttendanceBlocked) {
      onShowToast('Fitur Nonaktif', 'Fitur absensi sedang dinonaktifkan oleh Owner. Aktifkan di Pengaturan → Karyawan & Shift.');
      return;
    }
    setIsSubmitting(true);
    setSubmitError('');
    setUploadMessage('');
    if (profile.requireSelfiePhoto && !selfiePreview) {
      onShowToast('Selfie Diperlukan', 'Ambil foto selfie terbaru sebelum menyimpan absensi.');
      setIsSubmitting(false);
      return;
    }
    // Status absen bisa berubah di HP lain atau berganti hari saat layar terbuka.
    if (cloudReadiness.supabase && Date.now() - contextLoadedAtRef.current > CONTEXT_MAX_AGE_MS) {
      const fresh = await loadAttendanceContext();
      if (fresh && resolveClockType(fresh) !== clockType) {
        setSubmitError('Status absen Anda baru saja diperbarui. Periksa tombol di bawah lalu ketuk sekali lagi.');
        setIsSubmitting(false);
        return;
      }
    }
    const gpsVerification = await verifyGps(true);
    if (profile.requireGpsActive && !gpsVerification.valid) {
      onShowToast('Lokasi Gagal', 'Absensi ditolak karena lokasi belum terverifikasi.');
      setIsSubmitting(false);
      return;
    }
    const verifiedGps = gpsVerification.sample || gpsPosition;
    const now = new Date();
    const scheduledStart = getScheduledStart();
    const [hour, minute] = scheduledStart.split(':').map(Number);
    const scheduledDate = new Date(now);
    scheduledDate.setHours(hour, minute, 0, 0);
    const minutesLate = clockType === 'CLOCK_IN' ? Math.max(0, Math.floor((now.getTime() - scheduledDate.getTime()) / 60_000)) : 0;
    const tolerance = profile.latenessToleranceMinutes || 0;
    let photoUrl = selfiePreview || selectedStaff.avatar || '';
    let photoPublicId = '';
    if (selfieFile) {
      try {
        // Selfie yang sudah terunggah dipakai lagi saat mencoba ulang.
        let uploaded = uploadedSelfieRef.current?.file === selfieFile ? uploadedSelfieRef.current.media : null;
        if (!uploaded) {
          setUploadMessage('Mengunggah bukti selfie ke cloud...');
          uploaded = await withTimeout(
            uploadImage(selfieFile, 'attendance', currentBranch.id),
            UPLOAD_TIMEOUT_MS,
            'Koneksi terlalu lambat. Periksa internet lalu coba lagi.',
          );
          uploadedSelfieRef.current = { file: selfieFile, media: uploaded };
        }
        setUploadMessage('');
        photoUrl = uploaded.secureUrl;
        photoPublicId = uploaded.publicId;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Upload selfie gagal.';
        onShowToast('Upload Gagal', message);
        setSubmitError(`Upload selfie gagal: ${message}`);
        setUploadMessage('');
        setIsSubmitting(false);
        return;
      }
    }
    // Titik dari verifikasi TERAKHIR, bukan dari render sebelumnya: titik lama
    // dengan koordinat baru membuat server menolak "di luar area".
    const recordPoint = attendancePoints.find((item) => item.id === gpsVerification.pointId) || activeLocation;
    const attemptKey = `${selectedStaff.id}:${clockType}`;
    if (pendingAttemptRef.current?.key !== attemptKey) {
      pendingAttemptRef.current = { key: attemptKey, requestId: crypto.randomUUID() };
    }
    const record: AttendanceRecord = {
      id: crypto.randomUUID(),
      requestId: pendingAttemptRef.current.requestId,
      staffId: selectedStaff.id,
      staffName: selectedStaff.name,
      role: selectedStaff.role,
      type: clockType,
      timestamp: new Date().toISOString(),
      location: recordPoint?.branchName || currentBranch.name,
      photoUrl,
      photoPublicId,
      status: minutesLate > tolerance ? 'LATE' : 'ON_TIME',
      branchId: recordPoint?.branchId || currentBranch.id,
      branchName: recordPoint?.branchName || currentBranch.name,
      scheduledStart,
      minutesLate,
      verificationMethod: profile.requireSelfiePhoto ? 'PIN_GPS_SELFIE' : profile.requireGpsActive ? 'PIN_GPS' : 'PIN',
      gpsValidated: gpsVerification.valid,
      selfieValidated: !!selfiePreview,
      latitude: verifiedGps?.latitude,
      longitude: verifiedGps?.longitude,
      accuracyMeters: verifiedGps?.accuracy,
      locationId: recordPoint?.id,
      locationName: recordPoint?.label,
    };
    try {
      await onSaveAttendance(record);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Absensi tidak dapat disimpan.';
      onShowToast('Absensi Gagal', message);
      setSubmitError(message);
      // Ditolak karena status berubah: muat ulang agar tombol berikutnya benar.
      if (error instanceof AttendanceConflictError) {
        pendingAttemptRef.current = null;
        setStartNewShift(false);
        await loadAttendanceContext();
      }
      setUploadMessage('');
      setIsSubmitting(false);
      return;
    }
    pendingAttemptRef.current = null;
    uploadedSelfieRef.current = null;
    setStartNewShift(false);
    setSelfiePreview('');
    setSelfieFile(null);
    permissionRequestKeyRef.current = '';
    setUploadMessage('');
    setIsSubmitting(false);
    stopCameraStream();
    // Ringkasan untuk layar sukses: durasi kerja bila ini CLOCK OUT.
    let workMinutes: number | null = null;
    if (clockType === 'CLOCK_OUT') {
      const startIso = openSession?.clock_in_at
        || [...todayRecords].reverse().find((record) => record.type === 'CLOCK_IN')?.timestamp;
      if (startIso) workMinutes = Math.max(0, Math.round((Date.now() - new Date(startIso).getTime()) / 60000));
    }
    // Status lama sudah tidak berlaku; tombol berikutnya menunggu status baru.
    if (cloudReadiness.supabase) {
      contextLoadedAtRef.current = 0;
      setAttendanceContext(null);
      setContextStatus('loading');
    }
    setLastSaved(record);
    setSuccessWorkMinutes(workMinutes);
    setStep('SUCCESS');
    setTimeout(() => {
      setStep(terminalMode || cloudReadiness.supabase ? 'SELFIE_GPS' : 'PIN');
      if (!terminalMode && !cloudReadiness.supabase) setSelectedStaff(eligibleStaff[0] || activeUser);
    }, 3000);
    onShowToast('Presensi Tersimpan', `${clockType === 'CLOCK_IN' ? 'CLOCK IN' : 'CLOCK OUT'} berhasil untuk ${selectedStaff.name}!`);
  };

  const canViewAllBranchesToday = useMemo(
    () => ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role) && !terminalMode,
    [activeUser.role, terminalMode],
  );
  const visibleTodayActivity = useMemo(() => {
    const today = new Date().toDateString();
    return attendanceRecords
      .filter((record) =>
        new Date(record.timestamp).toDateString() === today
        && record.role !== 'OWNER'
        && record.role !== 'SUPER_OWNER'
        && (canViewAllBranchesToday || record.staffId === activeUser.id),
      )
      .slice()
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [attendanceRecords, canViewAllBranchesToday, activeUser.id]);
  const todayPresentStaffCount = useMemo(
    () => new Set(visibleTodayActivity.filter((r) => r.type === 'CLOCK_IN').map((r) => r.staffId)).size,
    [visibleTodayActivity],
  );
  const displayedTodayActivity = showAllTodayActivity ? visibleTodayActivity : visibleTodayActivity.slice(0, 8);

  return (
    <div className={embedded
      ? 'space-y-5 font-sans select-none text-[var(--text-primary)]'
      : 'ui-surface flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] font-sans select-none md:px-6 md:pt-5 text-[var(--text-primary)]'
    }>
      <div className={embedded ? 'w-full' : 'mx-auto w-full max-w-[1600px]'}>
      {embedded ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--text-tertiary)]">Monitoring Real-Time</p>
            <h2 className="text-base font-extrabold tracking-tight text-[var(--text-primary)]">Presensi Hari Ini & Matriks Kehadiran</h2>
          </div>
          <LiveAttendanceClock branchName={currentBranch.name} />
        </div>
      ) : (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 md:mb-6 md:gap-4">
          <div>
            <h1 className="flex items-center gap-2.5 text-xl font-extrabold tracking-tight text-[var(--text-primary)] md:text-2xl">
              <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--primary-soft)] text-[var(--primary)]">
                <UserCheck className="h-5 w-5" />
              </span>
              Presensi Karyawan
            </h1>
            <p className="mt-1 text-xs font-semibold text-[var(--text-secondary)]">
              {terminalMode ? 'Terminal absensi aktif.' : ownerManagementOnly ? 'Mode manajemen — akun Owner memantau kehadiran lintas cabang.' : 'Masukkan PIN 6-digit — sistem otomatis mengenali identitas Anda.'}
            </p>
          </div>
          <LiveAttendanceClock branchName={currentBranch.name} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:gap-5 lg:grid-cols-3">
        <div className="flex flex-col gap-4">
          {ownerManagementOnly ? (
            <div className="ui-panel relative overflow-hidden p-5">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
                  <ShieldCheck className="h-4.5 w-4.5" />
                </span>
                <div>
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--primary-text)]">Mode Pemantauan Owner</p>
                  <h2 className="text-sm font-extrabold text-[var(--text-primary)]">Akun Owner bebas absensi operasional</h2>
                </div>
              </div>
              <p className="mt-3 text-xs font-medium leading-relaxed text-[var(--text-secondary)]">
                Pantau kehadiran real-time, matriks bulanan, pengajuan izin, kasbon, serta rekap payroll seluruh cabang dari satu layar terpadu.
              </p>
              <div className="mt-4 grid grid-cols-2 gap-2.5 border-t border-[var(--panel-border-light)] pt-3.5">
                <div className="rounded-xl bg-[var(--surface-secondary)] px-3 py-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">Hadir Hari Ini</p>
                  <p className="mt-1 text-lg font-extrabold tabular-nums text-[var(--primary-text)]">{todayPresentStaffCount} <span className="text-xs font-semibold text-[var(--text-secondary)]">staff</span></p>
                </div>
                <div className="rounded-xl bg-[var(--surface-secondary)] px-3 py-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">Aktivitas</p>
                  <p className="mt-1 text-lg font-extrabold tabular-nums text-[var(--text-primary)]">{visibleTodayActivity.length} <span className="text-xs font-semibold text-[var(--text-secondary)]">log</span></p>
                </div>
              </div>
            </div>
          ) : (
            <>

          {step === 'PIN' && (
            <div className="rounded-2xl border border-[var(--panel-border)] bg-white p-6 shadow-sm space-y-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-tertiary)] mb-1">Verifikasi Identitas</p>
                <h2 className="text-base font-extrabold text-[var(--text-primary)]">Masukkan PIN Anda</h2>
                <p className="text-[11px] font-medium text-[var(--text-secondary)]">PIN unik per karyawan — otomatis teridentifikasi</p>
              </div>

              <div className="flex items-center justify-center gap-3 py-2">
                {Array.from({ length: 6 }, (_, i) => (
                  <span
                    key={i}
                    className={`h-4 w-4 rounded-full border-2 transition-all ${
                      i < pinInput.length ? 'border-[var(--primary)] bg-[var(--primary)] scale-110' : 'border-[var(--panel-border-strong)] bg-[var(--surface-secondary)]'
                    }`}
                  />
                ))}
              </div>

              {pinError && (
                <p className="text-center text-xs font-bold text-[var(--accent-red)] bg-[var(--danger-soft)] rounded-2xl py-2 px-3 border border-[var(--danger-soft)]">{pinError}</p>
              )}
              {isVerifying && (
                <p className="text-center text-xs font-bold text-[var(--primary)] bg-[var(--primary-soft)] rounded-2xl py-2 px-3 border border-[var(--primary-border)]">Memverifikasi PIN...</p>
              )}

              <div className="grid grid-cols-3 gap-2">
                {['1','2','3','4','5','6','7','8','9'].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => handlePinKey(d)}
                    disabled={isVerifying}
                    className="h-14 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-main)] text-xl font-bold sm:h-12 sm:text-lg text-[var(--text-primary)] transition hover:border-[var(--primary-border)] hover:bg-[var(--primary-soft)] active:bg-[var(--primary)] active:text-white disabled:opacity-40 cursor-pointer"
                  >{d}</button>
                ))}
                <button type="button" onClick={() => { setPinInput(''); setPinError(''); }} disabled={isVerifying}
                  className="h-14 rounded-2xl bg-[var(--surface-secondary)] text-[13px] font-bold text-[var(--text-tertiary)] sm:h-12 disabled:opacity-40 cursor-pointer hover:bg-[var(--panel-border)]">Hapus</button>
                <button type="button" onClick={() => handlePinKey('0')} disabled={isVerifying}
                  className="h-14 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-main)] text-xl font-bold sm:h-12 sm:text-lg text-[var(--text-primary)] transition hover:border-[var(--primary-border)] hover:bg-[var(--primary-soft)] active:bg-[var(--primary)] active:text-white disabled:opacity-40 cursor-pointer">0</button>
                <button type="button" onClick={() => { setPinInput((v) => v.slice(0, -1)); setPinError(''); }} disabled={isVerifying}
                  className="h-14 sm:h-12 rounded-2xl bg-[var(--primary)] text-white flex items-center justify-center disabled:opacity-40 cursor-pointer hover:bg-[var(--primary-pressed)]">
                  <Delete className="w-5 h-5" />
                </button>
              </div>
              <p className="text-center text-[11px] font-bold text-[var(--text-tertiary)]">PIN bersifat unik per karyawan</p>
            </div>
          )}

          {step === 'SELFIE_GPS' && (
            <div className="rounded-2xl border border-[var(--panel-border)] bg-white p-6 shadow-sm space-y-4">
              <div className="flex items-center gap-3 rounded-2xl border border-[var(--primary-border)] bg-[var(--primary-soft)] p-3.5">
                <div className="h-12 w-12 overflow-hidden rounded-full border-2 border-[var(--primary)] shrink-0">
                  {selfiePreview || selectedStaff.avatar ? (
                    <img src={selfiePreview || selectedStaff.avatar} alt={selectedStaff.name} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[var(--primary)] text-xs font-bold text-white">{selectedStaff.name.slice(0, 2).toUpperCase()}</div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-[var(--text-primary)] truncate">{selectedStaff.name}</p>
                  <p className="text-[11px] font-bold text-[var(--primary-text)]">{selectedStaff.role} - {currentBranch.code}</p>
                  <p className="text-[11px] font-bold text-[var(--text-tertiary)]">Jadwal {getScheduledStart()}--{selectedStaff.shiftEnd || '-'}</p>
                </div>
                {!terminalMode && (
                  <button type="button" onClick={() => { stopCameraStream(); setStep('PIN'); setPinInput(''); setPinError(''); }}
                    className="ml-auto text-[11px] font-bold text-[var(--text-tertiary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer">Ganti</button>
                )}
              </div>

              <div className={`rounded-2xl border p-3.5 ${!isAttendanceDisabled ? 'border-[var(--primary-border)] bg-[var(--primary-soft)]' : isAttendanceBlocked ? 'border-rose-200 bg-rose-50' : 'border-amber-200 bg-amber-50'}`}>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">Aksi Berikutnya</p>
                <p className="mt-1 text-sm font-bold text-[var(--text-primary)]">{clockType === 'CLOCK_IN' ? 'Clock in · masuk kerja' : 'Clock out · selesai kerja'}</p>
                <p className="mt-0.5 text-[11px] font-bold text-[var(--text-secondary)]">Toleransi {profile.latenessToleranceMinutes || 0} menit keterlambatan</p>
                {isAttendanceDisabled && (
                  <p className={`mt-2 rounded-xl border px-2.5 py-2 text-[11.5px] font-bold leading-snug ${isAttendanceBlocked ? 'border-rose-200 bg-white text-rose-700' : 'border-amber-200 bg-white text-amber-800'}`}>
                    {isAttendanceBlocked
                      ? 'Absensi outlet sedang NONAKTIF. Aktifkan "Status Absensi Outlet" di menu SDM, Absensi & Payroll → Karyawan & Shift untuk membuka Clock In.'
                      : 'Absensi outlet sedang NONAKTIF, tetapi Anda tetap dapat Clock Out untuk menutup shift yang sedang berjalan.'}
                  </p>
                )}
              </div>

              {(myPerformanceReview || myActivePenalties.length > 0) && (
                <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Award className="h-4 w-4 text-indigo-600" />
                      <p className="text-[11px] font-black uppercase tracking-wider text-indigo-900">Notifikasi Kinerja & Grade Anda</p>
                    </div>
                    {myPerformanceReview && (
                      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${gradeBadgeStyle(myPerformanceReview.discipline_grade)}`}>
                        Grade {myPerformanceReview.discipline_grade} · {myPerformanceReview.total_score}/100 ({myPerformanceReview.period})
                      </span>
                    )}
                  </div>
                  {myPerformanceReview && (
                    <div className="grid grid-cols-5 gap-1.5 text-center">
                      {[
                        { label: 'Hadir', val: myPerformanceReview.attendance_score },
                        { label: 'Bersih', val: myPerformanceReview.cleanliness_score },
                        { label: 'Rapih', val: myPerformanceReview.neatness_score },
                        { label: 'Ramah', val: myPerformanceReview.hospitality_score },
                        { label: 'SOP', val: myPerformanceReview.sop_score },
                      ].map((m) => (
                        <div key={m.label} className="rounded-xl border border-indigo-100 bg-white px-1 py-1.5">
                          <p className="text-[9px] font-bold text-slate-400">{m.label}</p>
                          <p className="font-mono text-xs font-black text-slate-800">{m.val}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {myPerformanceReview?.notes && (
                    <p className="rounded-xl border border-indigo-100 bg-white px-2.5 py-2 text-[11px] font-semibold text-slate-700">
                      Catatan Manajemen: {myPerformanceReview.notes}
                    </p>
                  )}
                  {myActivePenalties.length > 0 && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] font-bold text-rose-800 space-y-1">
                      <p className="text-[10px] font-black uppercase tracking-wider text-rose-700">
                        Catatan Penalti Bulan Ini ({myActivePenalties.length}x)
                      </p>
                      {myActivePenalties.slice(0, 3).map((p) => (
                        <p key={p.id} className="text-[11px] font-semibold">
                          • {p.occurred_date}: {p.label}{p.amount > 0 ? ` (-Rp ${p.amount.toLocaleString('id-ID')})` : ''}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Titik absen per cabang + status sesi lintas cabang */}
              {((attendanceContext?.locations?.length || 0) > 0 || openSession || staleSession || dayPlans.length > 0 || todaySessions.length > 0) && (
                <div className="space-y-2 rounded-2xl border border-[var(--panel-border)] bg-white p-3.5">
                  {openSession && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] font-bold leading-relaxed text-amber-800">
                      Masih tercatat masuk{openSession.branchName ? ` di ${openSession.branchName}` : ''} pukul{' '}
                      {new Date(openSession.clock_in_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}.
                      {openSession.branch_in && openSession.branch_in !== currentBranch.id
                        ? ' Clock-out di cabang ini akan menutup sesi lintas cabang.'
                        : ' Lakukan clock-out untuk menutup sesi.'}
                      {openSession.overdue && (
                        <button
                          type="button"
                          onClick={() => setStartNewShift((current) => !current)}
                          className="mt-2 block min-h-11 w-full rounded-xl border border-amber-300 bg-white px-3 text-[12px] font-extrabold text-amber-900"
                        >
                          {startNewShift ? 'Batal, saya mau clock out' : 'Lupa clock out kemarin? Mulai shift baru'}
                        </button>
                      )}
                    </div>
                  )}
                  {staleSession && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] font-bold leading-relaxed text-amber-800">
                      Clock out untuk shift {new Date(staleSession.clock_in_at).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short' })} tidak tercatat. Anda tetap bisa clock in hari ini; laporkan jam pulangnya ke manajer.
                    </div>
                  )}

                  {dayPlans.length > 0 && (
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">
                        Rencana hari ini · {dayPlans.length} lokasi
                      </p>
                      <div className="mt-1.5 space-y-1">
                        {dayPlans.map((plan) => (
                          <div key={plan.id} className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${plan.branchId === currentBranch.id ? 'border-[var(--primary)] bg-[var(--primary-soft)]' : 'border-[var(--panel-border)] bg-white'}`}>
                            <span className="truncate text-[11px] font-bold text-[var(--text-primary)]">
                              {plan.branchName || 'Cabang'}{plan.branchId === currentBranch.id ? ' · di sini' : ''}
                            </span>
                            <span className="shrink-0 text-[11px] font-black text-[var(--primary-text)]">{shortTime(plan.startsAt)}–{shortTime(plan.endsAt)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {todaySessions.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Sesi hari ini</p>
                        <span className="rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] font-black text-[var(--text-secondary)]">
                          Total {Math.floor(todayWorkedMinutes / 60)}j {todayWorkedMinutes % 60}m
                        </span>
                      </div>
                      <div className="mt-1.5 space-y-1">
                        {todaySessions.map((session) => (
                          <div key={session.id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--panel-border)] bg-white px-2.5 py-1.5 text-[11px]">
                            <span className="min-w-0 truncate font-bold text-[var(--text-primary)]">
                              {session.branchInName || 'Cabang'}{session.branchOutName && session.branchOutName !== session.branchInName ? ` → ${session.branchOutName}` : ''}
                            </span>
                            <span className="shrink-0 font-black text-[var(--text-secondary)]">
                              {clockLabel(session.clockInAt)}–{session.clockOutAt ? clockLabel(session.clockOutAt) : session.status === 'OPEN' ? 'berjalan' : 'tanpa clock out'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {dayPlans.length === 0 && (
                    <p className="rounded-lg border border-dashed border-[var(--panel-border)] px-2.5 py-1.5 text-[10px] font-semibold text-[var(--text-tertiary)]">
                      Tidak ada jadwal di cabang ini hari ini. Absensi tetap dicatat sebagai kerja aktual.
                    </p>
                  )}

                  {attendancePoints.length > 0 && (
                    <>
                      <p className="text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Titik absen</p>
                      {activeLocation && activeLocation.branchId !== currentBranch.id && (
                        <p className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11.5px] font-bold text-sky-800">
                          Absen akan dicatat di {activeLocation.branchName} · {activeLocation.label}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        {attendancePoints.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedLocationId('');
                              setGpsPosition(null);
                              setIsGpsValid(false);
                              setGpsMessage('Mode otomatis — verifikasi GPS untuk mencari titik terdekat.');
                            }}
                            className={`min-h-10 rounded-full border px-3.5 py-2 text-[12px] font-bold transition active:scale-[.97] ${!selectedLocationId ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'border-[var(--panel-border)] bg-white text-[var(--text-secondary)]'}`}
                          >
                            Otomatis (terdekat)
                          </button>
                        )}
                        {attendancePoints.map((location) => (
                          <button
                            key={location.id}
                            type="button"
                            onClick={() => {
                              setSelectedLocationId(location.id);
                              setGpsPosition(null);
                              setIsGpsValid(false);
                              setGpsMessage('Titik absen diganti — verifikasi ulang GPS.');
                            }}
                            className={`min-h-10 rounded-full border px-3.5 py-2 text-[12px] font-bold transition active:scale-[.97] ${selectedLocationId === location.id ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'border-[var(--panel-border)] bg-white text-[var(--text-secondary)]'}`}
                          >
                            <MapPin className="mr-1 inline h-3 w-3" />{location.label}{location.branchId !== currentBranch.id ? ` · ${location.branchName}` : ''} · {location.radiusMeters} m
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {(() => {
                const dayIdx = new Date().getDay();
                const workDays = effectiveWorkDays(selectedStaff, profile);
                const isOff = !workDays.includes(dayIdx);
                const dayName = WEEK_DAYS.find((day) => day.day === dayIdx)?.label || 'Hari ini';
                return (
                  <div className="rounded-2xl border border-[var(--panel-border)] bg-white p-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Jadwal Mingguan</p>
                        <p className={`mt-1 text-xs font-black ${isOff ? 'text-rose-700' : 'text-emerald-700'}`}>{isOff ? `LIBUR RUTIN · ${dayName}` : `HARI KERJA · ${dayName}`}</p>
                      </div>
                      <span className={`rounded-full px-2.5 py-1 text-[9px] font-black ${isOff ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>{isOff ? 'OFF' : `${getScheduledStart()}–${selectedStaff.shiftEnd || '-'}`}</span>
                    </div>
                    <div className="mt-3 grid grid-cols-7 gap-1">
                      {WEEK_DAYS.map((day) => {
                        const working = workDays.includes(day.day);
                        const today = day.day === dayIdx;
                        return <div key={day.day} className={`rounded-lg border px-1 py-2 text-center ${today ? 'ring-2 ring-[var(--primary)]/20' : ''} ${working ? 'border-emerald-100 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-slate-50 text-slate-400'}`}><p className="text-[8px] font-black">{day.short}</p><p className="mt-0.5 text-[7px] font-bold">{working ? 'Masuk' : 'Libur'}</p></div>;
                      })}
                    </div>
                    {isOff && <p className="mt-2 text-[10px] font-semibold leading-snug text-rose-600">Jika tetap bekerja hari ini, presensi akan tercatat sebagai ekstra shift dan perlu ditinjau manajemen.</p>}
                  </div>
                );
              })()}

              {/* LIVE WEBCAM CAMERA CONTAINER */}
              <div className="flex flex-col items-center rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center gap-3">
                {isCameraActive ? (
                  <div className="relative h-44 w-44 overflow-hidden rounded-full border-4 border-[var(--primary-border)] shadow-md bg-[var(--surface-secondary)]">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      onCanPlay={() => setIsCameraReady(true)}
                      onLoadedMetadata={() => setIsCameraReady(true)}
                      className="h-full w-full object-cover scale-x-[-1]"
                    />
                  </div>
                ) : selfiePreview ? (
                  <div className="h-32 w-32 overflow-hidden rounded-full border-4 border-[var(--primary)] shadow-md">
                    <img src={selfiePreview} alt="selfie preview" className="h-full w-full object-cover" />
                  </div>
                ) : (
                  <div className="h-32 w-32 rounded-full border-4 border-dashed border-slate-300 flex items-center justify-center bg-white shadow-inner">
                    <Camera className="w-10 h-10 text-slate-400" />
                  </div>
                )}

                {cameraError && (
                  <p className="text-[11px] font-bold text-rose-600 bg-rose-50 px-3 py-1 rounded-full border border-rose-200">{cameraError}</p>
                )}

                {/* Camera Buttons Control */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {isCameraActive ? (
                    <button
                      type="button"
                      onClick={captureLiveSnapshot}
                      disabled={!isCameraReady}
                      className="flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[var(--primary-solid)] to-[var(--primary-light)] hover:from-[var(--primary-solid)] hover:to-[var(--primary-light)] px-5 py-2.5 text-xs font-bold text-white shadow-md transition-all active:scale-95 cursor-pointer disabled:cursor-wait disabled:opacity-50"
                    >
                      <Camera className="h-4 w-4" />
                      {isCameraReady ? 'Potret Live Selfie' : 'Menyiapkan Kamera...'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startCameraStream()}
                      disabled={isStartingCamera}
                      className="flex min-h-11 items-center gap-2 rounded-full bg-[var(--primary)] hover:bg-[var(--brand-800)] px-5 py-2.5 text-[13px] font-bold text-white shadow-sm transition-all active:scale-95 cursor-pointer disabled:cursor-wait disabled:opacity-70"
                    >
                      {isStartingCamera ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />}
                      {isStartingCamera ? 'Membuka kamera…' : selfiePreview ? 'Ambil Selfie Ulang' : 'Buka Kamera Live'}
                    </button>
                  )}

                </div>

                <p className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--text-tertiary)]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--primary-text)]" />
                  Bukti presensi hanya dapat diambil langsung dari kamera perangkat.
                </p>

                <div className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                  <div className="flex items-start gap-2 text-[11px] font-bold text-[var(--text-secondary)]">
                    <MapPin className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${isGpsValid ? 'text-emerald-600' : 'text-amber-600'}`} />
                    <div className="min-w-0 flex-1"><span>{gpsMessage}</span>{gpsPosition && <div className="mt-1.5 flex flex-wrap gap-1.5"><span className={`rounded-full px-2 py-0.5 text-[8px] font-black ${gpsPosition.accuracy <= Math.max(5, Number(profile.maxGpsAccuracyMeters || 80)) ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>AKURASI ±{Math.round(gpsPosition.accuracy)} M</span><span className="rounded-full bg-sky-50 px-2 py-0.5 text-[8px] font-black text-sky-700">JARAK {Math.round(gpsPosition.distance).toLocaleString('id-ID')} M</span><span className={`rounded-full px-2 py-0.5 text-[8px] font-black ${isGpsValid ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{isGpsValid ? 'DALAM AREA' : 'BELUM VALID'}</span></div>}</div>
                  </div>
                </div>
                {profile.requireGpsActive && (
                  <div className="w-full space-y-1.5">
                    <button
                      type="button"
                      onClick={() => void verifyGps()}
                      disabled={isVerifyingGps || isSubmitting}
                      className={`w-full rounded-xl px-3 py-2.5 text-[11px] font-bold transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60 ${isGpsValid ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-[var(--primary)] text-white"}`}
                    >
                      {isVerifyingGps ? 'Mencari Sinyal GPS Terbaik…' : isGpsValid ? "Lokasi Terkonfirmasi - Cek Ulang" : "Aktifkan & Konfirmasi Titik GPS Saya"}
                    </button>
                    {gpsPosition && (
                      <p className="text-center text-[10px] font-semibold text-[var(--text-tertiary)]">
                        Titik Anda: {gpsPosition.latitude.toFixed(6)}, {gpsPosition.longitude.toFixed(6)}
                      </p>
                    )}
                    {!isGpsValid && (
                      <p className="text-center text-[10px] font-semibold leading-snug text-amber-700">
                        Belum terkonfirmasi. Aktifkan lokasi presisi dan matikan mode hemat baterai. Jika jarak masih sangat jauh, periksa titik outlet di Pengaturan; jika jarak dekat tetapi akurasi buruk, dekat pintu/jendela lalu coba lagi.
                      </p>
                    )}
                  </div>
                )}
                {uploadMessage && <p className="text-[11px] font-extrabold text-[var(--primary-text)]">{uploadMessage}</p>}
              </div>

              {(() => {
                type RowState = 'ok' | 'fail' | 'busy' | 'todo';
                const rows: Array<{ key: string; label: string; state: RowState; detail: string }> = [];
                if (isAttendanceBlocked) {
                  rows.push({
                    key: 'policy',
                    label: 'Absensi outlet nonaktif',
                    state: 'fail',
                    detail: 'Hubungi Owner/Admin untuk menyalakan "Aktifkan Absensi Outlet" di Pengaturan → Karyawan & Shift.',
                  });
                }
                if (!hasEligibleIdentity) {
                  rows.push({
                    key: 'identity',
                    label: 'Akun belum aktif di cabang ini',
                    state: 'fail',
                    detail: 'Pastikan akun karyawan berstatus Aktif dan terdaftar pada cabang ini di Pengaturan → Karyawan & Shift.',
                  });
                }
                if (profile.requireSelfiePhoto) {
                  rows.push(selfieFile
                    ? { key: 'selfie', label: 'Selfie', state: 'ok', detail: 'Foto selfie sudah diambil.' }
                    : cameraError
                    ? { key: 'selfie', label: 'Selfie', state: 'fail', detail: cameraError }
                    : isStartingCamera
                    ? { key: 'selfie', label: 'Selfie', state: 'busy', detail: 'Membuka kamera…' }
                    : isCameraActive
                    ? { key: 'selfie', label: 'Selfie', state: 'todo', detail: 'Kamera aktif — ketuk "Potret Live Selfie".' }
                    : { key: 'selfie', label: 'Selfie', state: 'todo', detail: 'Ketuk "Buka Kamera Live" lalu potret wajah Anda.' });
                }
                if (profile.requireGpsActive) {
                  const idleGps = !gpsMessage || gpsMessage === 'GPS belum diverifikasi' || gpsMessage === 'Meminta izin lokasi...';
                  rows.push(isVerifyingGps
                    ? { key: 'gps', label: 'Lokasi', state: 'busy', detail: gpsMessage || 'Mencari lokasi…' }
                    : isGpsValid
                    ? { key: 'gps', label: 'Lokasi', state: 'ok', detail: gpsMessage }
                    : gpsPosition
                    ? { key: 'gps', label: 'Lokasi ditolak', state: 'fail', detail: gpsMessage }
                    : !idleGps
                    ? { key: 'gps', label: 'Lokasi gagal', state: 'fail', detail: gpsMessage }
                    : { key: 'gps', label: 'Lokasi', state: 'todo', detail: 'Ketuk "Aktifkan & Konfirmasi Titik GPS Saya".' });
                }
                if (!rows.length) return null;
                const allOk = rows.every((row) => row.state === 'ok');
                const anyFail = rows.some((row) => row.state === 'fail');
                const tone = allOk ? 'border-emerald-300 bg-emerald-50' : anyFail ? 'border-rose-300 bg-rose-50' : 'border-slate-200 bg-white';
                const headline = allOk
                  ? `Verifikasi lengkap — siap ${clockType === 'CLOCK_IN' ? 'clock in' : 'clock out'}`
                  : anyFail ? 'Verifikasi gagal — perbaiki yang bertanda merah' : 'Lengkapi verifikasi sebelum absen';
                return (
                  <div role="status" aria-live="polite" className={`rounded-2xl border-2 p-3 ${tone}`}>
                    <p className={`text-[14px] font-extrabold ${allOk ? 'text-emerald-800' : anyFail ? 'text-rose-800' : 'text-slate-800'}`}>{headline}</p>
                    <ul className="mt-2 space-y-2">
                      {rows.map((row) => (
                        <li key={row.key} className="flex items-start gap-2.5">
                          {row.state === 'ok' ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                            : row.state === 'fail' ? <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                            : row.state === 'busy' ? <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-sky-600" />
                            : <Circle className="mt-0.5 h-5 w-5 shrink-0 text-slate-300" />}
                          <span className="min-w-0">
                            <span className={`block text-[13px] font-extrabold ${row.state === 'ok' ? 'text-emerald-800' : row.state === 'fail' ? 'text-rose-700' : 'text-slate-800'}`}>
                              {row.label}{row.state === 'ok' ? ' · berhasil' : row.state === 'busy' ? ' · memproses' : row.state === 'todo' ? ' · belum' : ''}
                            </span>
                            <span className="block text-[12.5px] font-medium leading-snug text-slate-600">{row.detail}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })()}

              {submitError && !isSubmitting && (
                <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-[12.5px] font-semibold leading-relaxed text-rose-700">
                  <p className="font-extrabold">Absensi belum tersimpan</p>
                  <p className="mt-0.5">{submitError}</p>
                  <p className="mt-1 text-[11.5px] text-rose-600">Selfie & lokasi tetap tersimpan di layar — ketuk tombol lagi untuk mencoba ulang.</p>
                </div>
              )}
              <div className="sticky bottom-[max(.5rem,env(safe-area-inset-bottom))] z-10 -mx-1 rounded-full bg-white/80 p-1 backdrop-blur lg:static lg:mx-0 lg:bg-transparent lg:p-0 lg:backdrop-blur-none">
                <button onClick={handleClockAction} disabled={!configReady || contextStatus === 'loading' || isAttendanceBlocked || !hasEligibleIdentity || isSubmitting || isVerifyingGps || (profile.requireSelfiePhoto && !selfieFile) || (profile.requireGpsActive && !isGpsValid)}
                  className={`min-h-14 w-full rounded-full py-3.5 text-[15px] font-extrabold text-white transition-all shadow-[var(--shadow-md)] active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer sm:min-h-12 sm:text-sm ${clockType === 'CLOCK_IN' ? 'bg-gradient-to-r from-[var(--primary)] to-[var(--primary-light)] hover:from-[var(--primary-solid)]' : 'bg-gradient-to-r from-slate-800 to-slate-700 hover:from-slate-900'}`}>
                  {isSubmitting
                    ? (uploadMessage || 'Menyimpan presensi…')
                    : !configReady
                    ? 'Memuat aturan absensi…'
                    : contextStatus === 'loading'
                    ? 'Memeriksa status absen…'
                    : isAttendanceBlocked
                    ? 'Absensi outlet nonaktif'
                    : !hasEligibleIdentity
                    ? 'Akun belum aktif di cabang ini'
                    : isVerifyingGps
                    ? 'Memverifikasi lokasi GPS…'
                    : (profile.requireSelfiePhoto && !selfieFile) || (profile.requireGpsActive && !isGpsValid)
                    ? 'Lengkapi verifikasi dulu'
                    : clockType === 'CLOCK_IN' ? 'Clock in sekarang' : 'Clock out sekarang'}
                </button>
              </div>
              {contextStatus === 'error' && (
                <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-[12px] font-semibold leading-relaxed text-amber-800">
                  Status absen terakhir belum terbaca dari server. Pastikan tombol di atas sesuai (masuk atau pulang).
                  <button
                    type="button"
                    onClick={() => { setContextStatus('loading'); void loadAttendanceContext(2); }}
                    className="mt-2 block min-h-11 w-full rounded-xl border border-amber-300 bg-white px-3 text-[12px] font-extrabold text-amber-900"
                  >
                    Muat ulang status
                  </button>
                </div>
              )}
              {!configReady && (
                <p className="text-center text-[10px] font-semibold text-amber-700">Memuat aturan absensi outlet...</p>
              )}
            </div>
          )}

          {step === 'SUCCESS' && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-8 shadow-sm flex flex-col items-center text-center gap-4">
              <CheckCircle2 className="w-16 h-16 text-emerald-500" />
              <div>
                <p className="text-lg font-bold text-emerald-900">Presensi Berhasil!</p>
                <p className="text-sm font-bold text-emerald-700">{lastSaved?.staffName || selectedStaff.name}</p>
              </div>
              {lastSaved && (
                <div className="w-full space-y-2">
                  <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-white px-4 py-2.5">
                    <span className="text-[11px] font-black uppercase tracking-wider text-emerald-700">
                      {lastSaved.type === 'CLOCK_IN' ? 'Jam Masuk' : 'Jam Pulang'}
                    </span>
                    <span className="font-mono text-lg font-black text-emerald-900 tabular-nums">
                      {new Date(lastSaved.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  {lastSaved.type === 'CLOCK_IN' && (
                    <div className={`rounded-xl px-4 py-2 text-[12px] font-black ${lastSaved.status === 'LATE' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
                      {lastSaved.status === 'LATE' ? `TERLAMBAT ${lastSaved.minutesLate || 0} MENIT` : 'TEPAT WAKTU'}
                    </div>
                  )}
                  {lastSaved.type === 'CLOCK_OUT' && successWorkMinutes != null && (
                    <div className="rounded-xl bg-emerald-100 px-4 py-2 text-[12px] font-black text-emerald-700">
                      DURASI KERJA {Math.floor(successWorkMinutes / 60)}j {successWorkMinutes % 60}m
                    </div>
                  )}
                </div>
              )}
              <p className="text-[11px] font-bold text-emerald-500">Kembali otomatis dalam 3 detik...</p>
            </div>
          )}
            </>
          )}
        </div>

        <div className="ui-panel p-5 lg:col-span-2">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-extrabold tracking-tight text-[var(--text-primary)]">
                {canViewAllBranchesToday
                  ? 'Presensi Staff Hari Ini · Semua Cabang'
                  : 'Presensi Saya Hari Ini'}
              </h2>
              <span className="rounded-full bg-[var(--surface-secondary)] px-2.5 py-0.5 text-[11px] font-bold tabular-nums text-[var(--text-secondary)]">
                {visibleTodayActivity.length}
              </span>
            </div>
            {visibleTodayActivity.length > 8 && (
              <button
                type="button"
                onClick={() => setShowAllTodayActivity((prev) => !prev)}
                className="rounded-full border border-[var(--panel-border)] bg-[var(--surface-secondary)] px-3 py-1 text-[11px] font-bold text-[var(--primary-text)] transition hover:border-[var(--primary-border)] hover:bg-[var(--primary-soft)] cursor-pointer"
              >
                {showAllTodayActivity ? 'Ringkas (8 terbaru)' : `Lihat semua (${visibleTodayActivity.length})`}
              </button>
            )}
          </div>
          {displayedTodayActivity.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--panel-border)] bg-[var(--surface-secondary)]/50 py-12 text-center">
              <p className="text-xs font-semibold text-[var(--text-tertiary)]">Belum ada aktivitas presensi hari ini</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-2">
              {displayedTodayActivity.map((att) => (
                <div
                  key={att.id}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--panel-border-light)] bg-[var(--surface-secondary)]/65 px-3.5 py-3 transition-colors hover:border-[var(--primary-border)] hover:bg-[var(--surface-selected)]/60"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-[var(--panel-border)] bg-white">
                      {att.photoUrl ? (
                        <img
                          src={optimizeCloudinaryImage(att.photoUrl, 96)}
                          alt={att.staffName}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-[var(--primary)] text-[11px] font-bold text-white">
                          {att.staffName.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-[var(--text-primary)]">
                        {att.staffName} <span className="text-[10.5px] font-bold text-[var(--primary-text)]">· {att.role}</span>
                      </p>
                      <p className="mt-0.5 truncate text-[11px] font-medium text-[var(--text-secondary)]">
                        {att.location} · Jadwal {att.scheduledStart || '-'}
                      </p>
                      {att.gpsValidated && (
                        <p className="mt-0.5 text-[10.5px] font-bold text-[var(--accent-green)]">GPS Terverifikasi</p>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <span
                      className={`inline-block rounded-full px-2.5 py-0.5 text-[10px] font-extrabold tracking-wide ${
                        att.type === 'CLOCK_IN'
                          ? 'border border-[var(--primary-border)] bg-[var(--primary-soft)] text-[var(--primary-text)]'
                          : 'bg-slate-800 text-white'
                      }`}
                    >
                      {att.type === 'CLOCK_IN' ? 'CLOCK IN' : 'CLOCK OUT'}
                    </span>
                    <p className="mt-1 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                      {new Date(att.timestamp).toLocaleTimeString('id-ID')}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <AttendanceHrPanel
        activeUser={activeUser}
        staffAccounts={staffAccounts}
        currentBranch={currentBranch}
        attendanceRecords={attendanceRecords}
        terminalMode={terminalMode}
        controlledTab={embedded ? 'HISTORY' : undefined}
        hideInnerTabs={embedded}
        onShowToast={onShowToast}
      />
      </div>
    </div>
  );
};
