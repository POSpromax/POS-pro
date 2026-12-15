import {getSupabase} from '../lib/supabase';

/**
 * Unggah media ke storage server sendiri (Supabase Storage di VPS, bucket
 * `media`, migration 075) — tidak lagi lewat Cloudinary.
 *
 * Path: <branchId>/<folder>/<uuid>.<ext>. Izin tulis diperiksa database
 * (public.can_upload_media): anggota aktif cabang; branding khusus manajemen;
 * menu manajemen + kasir. Objek tidak bisa ditimpa.
 *
 * Nama file modul dipertahankan agar semua pemanggil lama tetap berfungsi.
 */
export type MediaFolder = 'branding' | 'menus' | 'avatars' | 'attendance' | 'leave';

export interface UploadedMedia {
  publicId: string;
  secureUrl: string;
  width: number;
  height: number;
  bytes: number;
  format: string;
}

const BUCKET = 'media';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
// Foto kamera HP bisa 3–8 MB; selfie/lampiran/menu cukup 1600 px.
const COMPRESS_FOLDERS: ReadonlySet<MediaFolder> = new Set(['attendance', 'leave', 'menus', 'avatars']);
const MAX_DIMENSION = 1600;

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

interface PreparedImage {
  blob: Blob;
  type: string;
  width: number;
  height: number;
}

async function readDimensions(file: Blob): Promise<{ width: number; height: number; bitmap: ImageBitmap | null }> {
  if (typeof createImageBitmap !== 'function') return { width: 0, height: 0, bitmap: null };
  try {
    const bitmap = await createImageBitmap(file);
    return { width: bitmap.width, height: bitmap.height, bitmap };
  } catch {
    return { width: 0, height: 0, bitmap: null };
  }
}

async function prepareImage(file: File, folder: MediaFolder): Promise<PreparedImage> {
  const { width, height, bitmap } = await readDimensions(file);
  const shouldCompress = COMPRESS_FOLDERS.has(folder)
    && bitmap
    && file.type !== 'image/gif'
    && (file.size > 900 * 1024 || Math.max(width, height) > MAX_DIMENSION);
  if (!shouldCompress || !bitmap) {
    bitmap?.close();
    return { blob: file, type: file.type, width, height };
  }
  const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return { blob: file, type: file.type, width, height };
  }
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  if (!blob || blob.size >= file.size) return { blob: file, type: file.type, width, height };
  return { blob, type: 'image/jpeg', width: targetW, height: targetH };
}

export async function uploadImage(file: File, folder: MediaFolder, branchId: string): Promise<UploadedMedia> {
  if (!file.type.startsWith('image/')) throw new Error('File harus berupa gambar.');
  if (!branchId) throw new Error('Outlet belum dipilih.');
  const supabase = getSupabase();
  const {data: {session}} = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Sesi telah berakhir. Silakan masuk kembali.');

  const prepared = await prepareImage(file, folder);
  if (prepared.blob.size > MAX_IMAGE_BYTES) throw new Error('Ukuran gambar maksimal 5 MB.');
  const ext = EXT_BY_TYPE[prepared.type] || 'jpg';
  const path = `${branchId}/${folder}/${crypto.randomUUID()}.${ext}`;

  const { error } = await supabase.storage.from(BUCKET).upload(path, prepared.blob, {
    contentType: prepared.type || 'image/jpeg',
    cacheControl: '31536000',
    upsert: false,
  });
  if (error) {
    const message = /row-level security|not authorized|unauthorized|403/i.test(error.message)
      ? 'Akun ini tidak diizinkan mengunggah foto ke outlet ini.'
      : error.message;
    throw new Error(`Gagal upload foto: ${message}`);
  }
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return {
    publicId: path,
    secureUrl: data.publicUrl,
    width: prepared.width,
    height: prepared.height,
    bytes: prepared.blob.size,
    format: ext,
  };
}
