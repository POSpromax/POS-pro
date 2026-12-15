import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAttendancePoint, type MemberAttendancePoint } from '../src/server/attendanceManagement';

const PUSAT = '00000000-0000-4000-a000-000000000010';
const BLOKF = '00000000-0000-4000-a000-000000000020';
const points: MemberAttendancePoint[] = [
  { id: 'p-pusat', label: 'Pasirmulya (pusat)', latitude: -6.598391, longitude: 106.779086, radiusMeters: 150, maxAccuracyMeters: 100, branchId: PUSAT, branchName: 'Pasirmulya' },
  { id: 'p-blokf', label: 'Blok F Trade Center', latitude: -6.59282, longitude: 106.792233, radiusMeters: 80, maxAccuracyMeters: 100, branchId: BLOKF, branchName: 'Blok F' },
  { id: 'p-blokf-lama', label: 'Titik Utama', latitude: -6.592879, longitude: 106.791661, radiusMeters: 20, maxAccuracyMeters: 80, branchId: BLOKF, branchName: 'Blok F' },
];

test('posisi di video (pusat, ±15 m) → titik pusat', () => {
  assert.equal(pickAttendancePoint(points, -6.598452, 106.779254, 15)?.id, 'p-pusat');
});

test('di Blok F → titik Blok F walau login di cabang pusat', () => {
  const picked = pickAttendancePoint(points, -6.5929, 106.7921, 30);
  assert.equal(picked?.branchId, BLOKF);
});

test('di rumah (2 km) → tidak ada titik; akurasi buruk tidak meloloskan', () => {
  assert.equal(pickAttendancePoint(points, -6.61, 106.79, 2000), null);
});

test('titik yang diminta karyawan dihormati', () => {
  assert.equal(pickAttendancePoint(points, -6.5929, 106.7921, 30, 'p-blokf-lama')?.id, 'p-blokf-lama');
});
