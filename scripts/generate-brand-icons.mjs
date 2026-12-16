import sharp from 'sharp';
import fs from 'node:fs';
const ORANGE = '#EE5509';
// Bakso: lingkaran putih dengan garis pemisah oranye + kilau kecil; mangkuk putih.
const balls = [[256,122],[211,188],[301,188],[166,254],[256,254],[346,254]];
const glyph = (ink, sep) => `
  ${balls.map(([x,y]) => `<circle cx="${x}" cy="${y}" r="44" fill="${ink}" stroke="${sep}" stroke-width="9"/>`).join('')}
  ${balls.map(([x,y]) => `<circle cx="${x-14}" cy="${y-15}" r="9" fill="${sep}" opacity=".9"/>`).join('')}
  <path d="M86 286h340a14 14 0 0 1 14 14v6a14 14 0 0 1-14 14h-6c-10 62-74 106-164 106s-154-44-164-106h-6a14 14 0 0 1-14-14v-6a14 14 0 0 1 14-14Z" fill="${ink}" stroke="${sep}" stroke-width="9"/>
  <rect x="206" y="420" width="100" height="22" rx="11" fill="${ink}"/>`;
// scale = ukuran glyph relatif kanvas; dy = geser vertikal agar optis di tengah
const svg = ({ bg, ink, sep, rx = 0, scale = 0.74 }) => {
  const s = scale, t = (512 - 512 * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  ${bg ? `<rect width="512" height="512" rx="${rx}" fill="${bg}"/>` : ''}
  <g transform="translate(${t} ${t + 10}) scale(${s})">${glyph(ink, sep)}</g></svg>`;
};
const out = (p, s) => { fs.mkdirSync(p.split('/').slice(0,-1).join('/'), { recursive: true }); return s; };
const tile = svg({ bg: ORANGE, ink: '#FFFFFF', sep: ORANGE, rx: 0, scale: 0.72 });
const rounded = svg({ bg: ORANGE, ink: '#FFFFFF', sep: ORANGE, rx: 116, scale: 0.72 });
const maskable = svg({ bg: ORANGE, ink: '#FFFFFF', sep: ORANGE, rx: 0, scale: 0.56 });
const fg = svg({ bg: null, ink: '#FFFFFF', sep: ORANGE, scale: 0.50 }); // adaptive foreground (zona aman 66%)
fs.writeFileSync('public/brand/app-icon.svg', rounded);
fs.writeFileSync('public/favicon.svg', rounded);
const png = (s, size, file) => sharp(Buffer.from(s), { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toFile(out(file, file));
await png(rounded, 512, 'public/pwa-512x512.png');
await png(rounded, 192, 'public/pwa-192x192.png');
await png(maskable, 512, 'public/pwa-maskable-512x512.png');
await png(tile, 180, 'public/apple-touch-icon.png');
await png(rounded, 48, 'public/favicon-48x48.png');
await png(rounded, 1024, 'release/brand-preview-icon.png');
// Android launcher
const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const roundSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><circle cx="256" cy="256" r="256" fill="${ORANGE}"/><g transform="translate(${(512-512*0.66)/2} ${(512-512*0.66)/2 + 8}) scale(0.66)">${glyph('#FFFFFF', ORANGE)}</g></svg>`;
for (const [d, m] of Object.entries(dens)) {
  const dir = `android/app/src/main/res/mipmap-${d}`;
  await png(rounded, Math.round(48 * m), `${dir}/ic_launcher.png`);
  await png(roundSvg, Math.round(48 * m), `${dir}/ic_launcher_round.png`);
  // foreground 108dp dengan isi di 72dp tengah
  await sharp(Buffer.from(fg), { density: 384 }).resize(Math.round(108 * m), Math.round(108 * m)).png({ compressionLevel: 9 }).toFile(`${dir}/ic_launcher_foreground.png`);
}
console.log('ok');
