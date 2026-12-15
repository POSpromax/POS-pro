import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSelfieUrl } from '../src/server/attendanceManagement';

test('selfie baru diarahkan ke storage VPS', () => {
  process.env.SUPABASE_URL = 'https://db-pos.example.id/';
  assert.equal(
    resolveSelfieUrl('00000000-0000-4000-a000-000000000010/attendance/abc.jpg'),
    'https://db-pos.example.id/storage/v1/object/public/media/00000000-0000-4000-a000-000000000010/attendance/abc.jpg',
  );
});

test('selfie lama Cloudinary tetap terbaca', () => {
  process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
  assert.equal(
    resolveSelfieUrl('omnipos/t/b/attendance/xyz'),
    'https://res.cloudinary.com/demo-cloud/image/upload/omnipos/t/b/attendance/xyz',
  );
});

test('tanpa selfie tidak menghasilkan alamat', () => {
  assert.equal(resolveSelfieUrl(null), undefined);
  assert.equal(resolveSelfieUrl('  '), undefined);
});
