import test from 'node:test';
import assert from 'node:assert/strict';
import { computePerformanceGrade, DEFAULT_PENALTY_CATALOG, normalizePenaltyCatalog } from '../src/utils/hrPerformance';

test('computePerformanceGrade menghitung skor budaya kerja + kehadiran dan grade A/B/C/D dengan akurat', () => {
  const gradeA = computePerformanceGrade({
    attendanceScore: 100,
    cleanlinessScore: 95,
    neatnessScore: 90,
    hospitalityScore: 95,
    sopScore: 90,
    penaltyPoints: 0,
  });
  assert.equal(gradeA.grade, 'A');
  assert.ok(gradeA.totalScore >= 88);

  // Penalti tidak pakai seragam (-8 poin) + keterlambatan menurunkan skor ke B/C
  const gradeAfterPenalty = computePerformanceGrade({
    attendanceScore: 85,
    cleanlinessScore: 80,
    neatnessScore: 70,
    hospitalityScore: 85,
    sopScore: 80,
    penaltyPoints: 16,
  });
  assert.equal(gradeAfterPenalty.grade, 'C');
  assert.equal(gradeAfterPenalty.totalScore, 65);

  const gradeD = computePerformanceGrade({
    attendanceScore: 50,
    cleanlinessScore: 60,
    neatnessScore: 50,
    hospitalityScore: 60,
    sopScore: 50,
    penaltyPoints: 20,
  });
  assert.equal(gradeD.grade, 'D');
  assert.ok(gradeD.totalScore < 60);
});

test('normalizePenaltyCatalog mempertahankan default termasuk Tidak Pakai Seragam', () => {
  const fallback = normalizePenaltyCatalog(null);
  assert.ok(fallback.some((item) => item.code === 'TIDAK_PAKAI_SERAGAM'));
  assert.equal(fallback.length, DEFAULT_PENALTY_CATALOG.length);
});
