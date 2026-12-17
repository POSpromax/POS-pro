import QRCode from 'qrcode';

/**
 * Poster QR meja beresolusi tinggi untuk dicetak: 1240 × 1748 px = A6
 * (105 × 148 mm) pada 300 dpi. Digambar langsung ke canvas (tanpa gambar
 * luar) supaya tidak terkena CORS dan hasilnya selalu tajam.
 */
export interface QrPosterOptions {
  url: string;
  tableNumber: string;
  brandName: string;
  branchName?: string;
  accent?: string;
}

const W = 1240;
const H = 1748;

const roundRect = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

const fitText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number, weight: number, startSize: number, minSize = 28) => {
  let size = startSize;
  do {
    ctx.font = `${weight} ${size}px "Plus Jakarta Sans", "Segoe UI", Roboto, Arial, sans-serif`;
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 4;
  } while (size > minSize);
  return size;
};

export async function renderQrPosterCanvas(options: QrPosterOptions): Promise<HTMLCanvasElement> {
  const accent = /^#[0-9a-f]{6}$/i.test(options.accent || '') ? options.accent! : '#EE5509';
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas tidak tersedia');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  // Latar & pita merek
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = accent;
  roundRect(ctx, 0, -60, W, 420, 60);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.beginPath(); ctx.arc(W - 120, 60, 220, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(110, 330, 120, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  fitText(ctx, options.brandName, W - 160, 800, 96);
  ctx.fillText(options.brandName, W / 2, 170);
  if (options.branchName) {
    fitText(ctx, options.branchName, W - 200, 600, 44);
    ctx.globalAlpha = 0.9;
    ctx.fillText(options.branchName, W / 2, 238);
    ctx.globalAlpha = 1;
  }
  ctx.font = '700 40px "Plus Jakarta Sans", "Segoe UI", Roboto, Arial, sans-serif';
  ctx.fillText('SCAN · PESAN · NIKMATI', W / 2, 316);

  // Kartu QR
  const qrBox = 820;
  const boxX = (W - qrBox) / 2;
  const boxY = 410;
  ctx.save();
  ctx.shadowColor = 'rgba(15,23,42,0.18)';
  ctx.shadowBlur = 48;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, boxX, boxY, qrBox, qrBox, 56);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 4;
  roundRect(ctx, boxX, boxY, qrBox, qrBox, 56);
  ctx.stroke();

  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, options.url, {
    width: 720,
    margin: 0,
    errorCorrectionLevel: 'Q',
    color: { dark: '#111111', light: '#FFFFFF' },
  });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qrCanvas, boxX + 50, boxY + 50, 720, 720);

  // Lencana meja
  const badgeW = 640;
  const badgeH = 140;
  const badgeY = boxY + qrBox + 50;
  ctx.fillStyle = '#111111';
  roundRect(ctx, (W - badgeW) / 2, badgeY, badgeW, badgeH, 75);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  const label = `MEJA ${options.tableNumber}`;
  fitText(ctx, label, badgeW - 80, 900, 104);
  ctx.fillText(label, W / 2, badgeY + 104);

  // Langkah
  const steps = ['Scan QR', 'Pilih menu', 'Kirim pesanan'];
  const stepY = badgeY + badgeH + 100;
  const colW = (W - 160) / 3;
  steps.forEach((step, index) => {
    const cx = 80 + colW * index + colW / 2;
    ctx.fillStyle = accent;
    ctx.beginPath(); ctx.arc(cx, stepY - 16, 34, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 40px "Plus Jakarta Sans", "Segoe UI", Roboto, Arial, sans-serif';
    ctx.fillText(String(index + 1), cx, stepY - 2);
    ctx.fillStyle = '#1E293B';
    ctx.font = '700 40px "Plus Jakarta Sans", "Segoe UI", Roboto, Arial, sans-serif';
    ctx.fillText(step, cx, stepY + 76);
  });

  // Alamat cadangan bila kamera gagal memindai
  ctx.fillStyle = '#64748B';
  const shortUrl = options.url.replace(/^https?:\/\//, '');
  fitText(ctx, shortUrl, W - 160, 600, 36, 24);
  ctx.fillText(shortUrl, W / 2, H - 56);

  return canvas;
}

export async function downloadQrPoster(options: QrPosterOptions): Promise<void> {
  const canvas = await renderQrPosterCanvas(options);
  const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Gagal membuat gambar');
  const link = document.createElement('a');
  const safe = `${options.brandName}-meja-${options.tableNumber}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  link.href = URL.createObjectURL(blob);
  link.download = `qr-${safe || 'meja'}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}
