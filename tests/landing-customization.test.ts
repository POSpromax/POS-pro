import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeLandingPromos, landingLinks, landingThemeVars, safeExternalUrl } from '../src/utils/landingCustomization';

test('safeExternalUrl menolak skema berbahaya dan melengkapi https', () => {
  assert.equal(safeExternalUrl('javascript:alert(1)'), null);
  assert.equal(safeExternalUrl('data:text/html,x'), null);
  assert.equal(safeExternalUrl('gofood.co.id/x'), 'https://gofood.co.id/x');
  assert.equal(safeExternalUrl(''), null);
});

test('promo lama tetap tampil bila belum ada promo bergambar; promo nonaktif disembunyikan', () => {
  const base: any = { name: 'X', promoBannerTitle: 'Lama' };
  assert.equal(activeLandingPromos(base)[0].title, 'Lama');
  const next: any = { ...base, landingPromos: [{ id: 'a', title: 'Baru' }, { id: 'b', title: 'Off', active: false }] };
  assert.deepEqual(activeLandingPromos(next).map((p) => p.title), ['Baru']);
});

test('tautan brand: instagram profil ikut, url tidak aman dibuang', () => {
  const links = landingLinks({ instagram: '@ujo', tiktok: '', landingLinks: [{ id: '1', type: 'GOFOOD', url: 'javascript:x' }, { id: '2', type: 'MAPS', url: 'maps.app.goo.gl/abc' }] } as any);
  assert.deepEqual(links.map((l) => l.type), ['INSTAGRAM', 'MAPS']);
});

test('warna aksen tidak valid diabaikan', () => {
  assert.deepEqual(landingThemeVars({ landingAccentColor: 'red;}' }, false), {});
  assert.equal(landingThemeVars({ landingAccentColor: '#16a34a' }, false)['--so-brand'], '#16a34a');
});
