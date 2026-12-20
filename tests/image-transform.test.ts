import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizeCloudinaryImage, optimizeLandingBackgroundImage } from '../src/utils/imageUrl';

const STORAGE_BASE = 'https://db-pos.example.id/storage/v1/object/public/media/00000000-0000-4000-a000-000000000010/menus/foto.png';
const RENDER_BASE = 'https://db-pos.example.id/storage/v1/render/image/public/media/00000000-0000-4000-a000-000000000010/menus/foto.png';

test('foto Supabase Storage diubah ke endpoint render WebP seukuran thumbnail', () => {
  assert.equal(
    optimizeCloudinaryImage(STORAGE_BASE, 96),
    `${RENDER_BASE}?width=96&quality=70&format=webp`,
  );
});

test('transformasi Storage idempotent bila URL sudah berupa render', () => {
  const once = optimizeCloudinaryImage(STORAGE_BASE, 160);
  assert.equal(optimizeCloudinaryImage(once, 160), once);
});

test('URL Supabase Storage bertanda tangan (token) tidak diubah', () => {
  const signed = `${STORAGE_BASE}?token=abc123`;
  assert.equal(optimizeCloudinaryImage(signed, 96), signed);
  assert.equal(optimizeLandingBackgroundImage(signed, 560), signed);
});

test('hero/background Storage dikecilkan ke lebar & kualitas hemat kuota', () => {
  assert.equal(
    optimizeLandingBackgroundImage(STORAGE_BASE, 560),
    `${RENDER_BASE}?width=560&quality=55&format=webp`,
  );
});

test('URL non-Storage/Cloudinary/Unsplash dibiarkan apa adanya', () => {
  const other = 'https://cdn.example.id/foto/foto.jpg';
  assert.equal(optimizeCloudinaryImage(other, 96), other);
  assert.equal(optimizeLandingBackgroundImage(other, 560), other);
});
