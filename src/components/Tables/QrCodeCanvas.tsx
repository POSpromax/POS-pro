import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeCanvasProps {
  value: string;
  /** Lebar tampilan dalam px. QR digambar sebagai vektor, jadi tetap tajam di ukuran apa pun. */
  size?: number;
  className?: string;
  /** Warna modul QR (hex). */
  color?: string;
}

/**
 * QR meja sebagai SVG vektor. Dulu digambar ke canvas seukuran tampilan
 * (140–170 px) sehingga buram di layar tajam dan pecah saat dicetak. SVG
 * tetap tajam di layar maupun printer pada ukuran berapa pun.
 * Koreksi galat "Q" (~25%) supaya tetap terbaca walau label tergores/kotor.
 */
export const QrCodeCanvas: React.FC<QrCodeCanvasProps> = ({ value, size = 160, className, color = '#111111' }) => {
  const [svg, setSvg] = useState('');

  useEffect(() => {
    if (!value) { setSvg(''); return; }
    let cancelled = false;
    QRCode.toString(value, {
      type: 'svg',
      margin: 0,
      // Library ini hanya menerima hex, bukan var(--...): warna CSS membuat QR gagal digambar.
      color: { dark: /^#[0-9a-f]{6}$/i.test(color) ? color : '#111111', light: '#FFFFFF' },
      errorCorrectionLevel: 'Q',
    }).then((markup) => {
      if (!cancelled) setSvg(markup.replace('<svg ', '<svg shape-rendering="crispEdges" width="100%" height="100%" '));
    }).catch((error) => {
      console.error('[QR meja] gagal digambar:', error);
    });
    return () => { cancelled = true; };
  }, [value, color]);

  return (
    <div
      className={className}
      role="img"
      aria-label={`QR Self-order ${value}`}
      data-qr-value={value}
      title={value}
      style={{ width: size, height: size, lineHeight: 0 }}
      // Markup berasal dari library qrcode atas URL milik kita sendiri, bukan input pengguna.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};
