import React, { useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, ImagePlus, LayoutTemplate, Link2, Plus, Trash2 } from 'lucide-react';
import type { LandingLink, LandingLinkType, LandingPromo, MenuItem, RestaurantProfile } from '../../types/pos';
import { LANDING_LINK_META, safeExternalUrl } from '../../utils/landingCustomization';
import { buildBranchSelfOrderUrl } from '../../utils/selfOrderUrl';
import { optimizeCloudinaryImage } from '../../utils/imageUrl';
import { uploadImage } from '../../services/cloudinaryMedia';

interface Props {
  value: RestaurantProfile;
  onChange: (next: RestaurantProfile) => void;
  branchId: string;
  branchCode?: string;
  menuItems?: MenuItem[];
  onToast: (title: string, message: string) => void;
}

const newId = () => Math.random().toString(36).slice(2, 10);
const ACCENTS = ['#ff5c1a', '#e11d48', '#16a34a', '#0ea5e9', '#7c3aed', '#ca8a04', '#111827'];
const input = 'w-full rounded-xl border border-[var(--panel-border)] bg-white px-3 py-2 text-xs font-bold text-[var(--text-primary)] outline-none focus:border-[var(--primary)]';
const label = 'mb-1 block text-[11px] font-black uppercase tracking-wide text-[var(--text-secondary)]';

/** Editor tampilan halaman pelanggan: mode, warna, teks hero, promo bergambar, dan tautan brand. */
export const LandingCustomizationPanel: React.FC<Props> = ({ value, onChange, branchId, branchCode, menuItems = [], onToast }) => {
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const promos = value.landingPromos || [];
  const links = value.landingLinks || [];
  const heroImages = value.landingHeroImages || [];
  const heroMenuIds = value.landingHeroMenuIds || [];
  const heroTotal = heroImages.length + heroMenuIds.length;
  const previewableMenus = menuItems.filter((item) => item.isAvailable !== false);
  const set = (patch: Partial<RestaurantProfile>) => onChange({ ...value, ...patch });
  const setPromos = (next: LandingPromo[]) => set({ landingPromos: next });
  const setLinks = (next: LandingLink[]) => set({ landingLinks: next });
  const HERO_MAX = 6;
  const toggleHeroMenu = (id: string) => {
    if (heroMenuIds.includes(id)) { set({ landingHeroMenuIds: heroMenuIds.filter((item) => item !== id) }); return; }
    if (heroTotal >= HERO_MAX) { onToast('Foto hero penuh', `Maksimal ${HERO_MAX} foto. Lepas salah satu dulu.`); return; }
    set({ landingHeroMenuIds: [...heroMenuIds, id] });
  };
  const uploadHeroImage = (file: File) => {
    if (heroTotal >= HERO_MAX) { onToast('Foto hero penuh', `Maksimal ${HERO_MAX} foto.`); return; }
    setUploadingId('hero');
    void uploadImage(file, 'branding', branchId)
      .then((up) => set({ landingHeroImages: [...heroImages, up.secureUrl] }))
      .catch((err) => onToast('Upload gagal', err instanceof Error ? err.message : 'Gambar tidak terunggah.'))
      .finally(() => setUploadingId(null));
  };
  const patchPromo = (id: string, patch: Partial<LandingPromo>) => setPromos(promos.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const move = <T,>(list: T[], i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return list;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  };

  return (
    <div className="space-y-5 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-black uppercase text-[var(--text-primary)]">
          <LayoutTemplate className="h-4 w-4 text-[var(--primary)]" /> Tampilan halaman pelanggan
        </h3>
        <button
          type="button"
          onClick={() => window.open(buildBranchSelfOrderUrl('', branchId, undefined, branchCode), '_blank', 'noopener,noreferrer')}
          className="ui-button ui-button-secondary py-1.5 text-[11px]"
          title="Buka halaman pelanggan cabang ini di tab baru"
        >
          <ExternalLink className="h-3.5 w-3.5" /> Pratinjau halaman
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <span className={label}>Mode tampilan</span>
          <div className="grid grid-cols-3 gap-1.5">
            {([['LIGHT', '☀ Terang'], ['DARK', '🌙 Gelap'], ['AUTO', '📱 Ikuti HP']] as const).map(([mode, text]) => (
              <button key={mode} type="button" onClick={() => set({ landingTheme: mode })}
                className={`rounded-xl border px-2 py-2 text-[11px] font-black ${(value.landingTheme || 'LIGHT') === mode ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'border-[var(--panel-border)] bg-white text-[var(--text-secondary)]'}`}>
                {text}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className={label}>Warna aksen brand</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {ACCENTS.map((c) => (
              <button key={c} type="button" aria-label={`Warna ${c}`} onClick={() => set({ landingAccentColor: c })}
                className={`h-7 w-7 rounded-full border-2 ${value.landingAccentColor === c ? 'border-slate-900 ring-2 ring-white ring-offset-1' : 'border-white'}`} style={{ background: c }} />
            ))}
            <input type="color" value={value.landingAccentColor || '#ff5c1a'} onChange={(e) => set({ landingAccentColor: e.target.value })}
              className="h-7 w-9 cursor-pointer rounded border border-[var(--panel-border)] bg-white" title="Warna lain" />
            {value.landingAccentColor && <button type="button" onClick={() => set({ landingAccentColor: undefined })} className="text-[10px] font-bold text-[var(--text-secondary)] underline">Bawaan</button>}
          </div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <span className={label}>Judul besar (hero)</span>
          <input className={input} maxLength={60} placeholder={value.name || 'Nama toko'} value={value.landingHeadline || ''} onChange={(e) => set({ landingHeadline: e.target.value })} />
        </div>
        <div>
          <span className={label}>Kalimat sambutan</span>
          <input className={input} maxLength={140} placeholder="Pesan langsung dari meja kamu…" value={value.landingSubheadline || ''} onChange={(e) => set({ landingSubheadline: e.target.value })} />
        </div>
        <div>
          <span className={label}>Sapaan kecil di atas judul</span>
          <input className={input} maxLength={40} placeholder="Kosongkan = otomatis pagi/siang/sore/malam" value={value.landingGreeting || ''} onChange={(e) => set({ landingGreeting: e.target.value })} />
        </div>
        <div>
          <span className={label}>Tulisan tombol utama</span>
          <input className={input} maxLength={24} placeholder="Mulai Pesan" value={value.landingCtaLabel || ''} onChange={(e) => set({ landingCtaLabel: e.target.value })} />
        </div>
        <div>
          <span className={label}>Judul seksi promo</span>
          <input className={input} maxLength={30} placeholder="Promo & info" value={value.landingPromoTitle || ''} onChange={(e) => set({ landingPromoTitle: e.target.value })} />
        </div>
      </div>
      {/* Foto hero bergilir: foto sendiri dan/atau foto menu pilihan */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={label}>
            <ImagePlus className="mr-1 inline h-3.5 w-3.5" /> Foto hero bergilir ({heroTotal}/{HERO_MAX})
          </span>
          {heroTotal > 0 && (
            <button type="button" onClick={() => set({ landingHeroImages: [], landingHeroMenuIds: [] })} className="text-[10px] font-bold text-[var(--text-secondary)] underline">
              Kembali otomatis
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {heroImages.map((src, i) => (
            <div key={src + i} className="relative h-20 w-20 overflow-hidden rounded-xl border border-[var(--panel-border)] bg-slate-100">
              <img src={optimizeCloudinaryImage(src, 160)} alt="" className="h-full w-full object-cover" />
              <div className="absolute inset-x-1 bottom-1 flex justify-between">
                <button type="button" aria-label="Geser ke kiri" disabled={i === 0} onClick={() => set({ landingHeroImages: move(heroImages, i, -1) })} className="rounded-full bg-white/90 p-0.5 disabled:opacity-30"><ArrowUp className="h-3 w-3 -rotate-90" /></button>
                <button type="button" aria-label="Hapus foto" onClick={() => set({ landingHeroImages: heroImages.filter((_, j) => j !== i) })} className="rounded-full bg-white/90 p-0.5 text-rose-600"><Trash2 className="h-3 w-3" /></button>
              </div>
            </div>
          ))}
          <label className={`flex h-20 w-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--panel-border)] bg-white text-[10px] font-bold text-[var(--text-secondary)] ${heroTotal >= HERO_MAX ? 'pointer-events-none opacity-40' : ''}`}>
            {uploadingId === 'hero' ? 'Upload…' : <><ImagePlus className="h-5 w-5" /> Foto sendiri</>}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={Boolean(uploadingId) || heroTotal >= HERO_MAX}
              onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) uploadHeroImage(file); }} />
          </label>
        </div>
        {previewableMenus.some((item) => item.image) && (
          <div className="grid max-h-56 grid-cols-3 gap-1.5 overflow-y-auto rounded-xl border border-[var(--panel-border)] bg-white p-2 sm:grid-cols-4">
            {previewableMenus.filter((item) => item.image).map((item) => {
              const index = heroMenuIds.indexOf(item.id);
              const active = index >= 0;
              return (
                <button key={item.id} type="button" onClick={() => toggleHeroMenu(item.id)} title={item.name}
                  className={`relative aspect-square overflow-hidden rounded-lg border-2 transition ${active ? 'border-[var(--primary)]' : 'border-transparent hover:border-[var(--panel-border)]'}`}>
                  <img src={optimizeCloudinaryImage(item.image || '', 160)} alt={item.name} className="h-full w-full object-cover" />
                  <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-1 py-0.5 text-[9px] font-bold text-white">{item.name}</span>
                  {active && <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--primary)] text-[10px] font-black text-white">{heroImages.length + index + 1}</span>}
                </button>
              );
            })}
          </div>
        )}
        <p className="text-[10px] font-semibold text-[var(--text-secondary)]">Foto berganti otomatis tiap ±4 detik dengan efek zoom halus. Foto sendiri tampil lebih dulu, lalu foto menu sesuai urutan klik. Kosong = otomatis dari foto menu bakso.</p>
      </div>

      <div>
        <span className={label}>Catatan kaki di layar identitas pesanan</span>
        <textarea
          className={`${input} resize-none`}
          rows={2}
          maxLength={180}
          placeholder="Khusus dine-in. Untuk item yang ingin dibungkus, tulis pada catatan item."
          value={value.landingFooterNote || ''}
          onChange={(e) => set({ landingFooterNote: e.target.value })}
        />
      </div>

      {/* Promo */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className={label}>Banner promo (geser di HP) · {promos.length}/8</span>
          <button type="button" disabled={promos.length >= 8} onClick={() => setPromos([...promos, { id: newId(), title: '', badge: 'Promo', active: true }])}
            className="ui-button ui-button-secondary py-1.5 text-[11px] disabled:opacity-50"><Plus className="h-3.5 w-3.5" /> Tambah promo</button>
        </div>
        {promos.length === 0 && <p className="rounded-xl border border-dashed border-[var(--panel-border)] p-3 text-[11px] font-semibold text-[var(--text-secondary)]">Belum ada promo bergambar. Banner promo teks lama tetap tampil sampai Anda menambah promo di sini.</p>}
        {promos.map((promo, i) => (
          <div key={promo.id} className={`flex gap-3 rounded-xl border border-[var(--panel-border)] bg-white p-3 ${promo.active === false ? 'opacity-60' : ''}`}>
            <label className="relative flex h-20 w-28 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-slate-100 text-slate-400">
              {promo.imageUrl ? <img src={promo.imageUrl} alt="" className="h-full w-full object-cover" /> : <ImagePlus className="h-5 w-5" />}
              {uploadingId === promo.id && <span className="absolute inset-0 flex items-center justify-center bg-white/80 text-[10px] font-black">Upload…</span>}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={Boolean(uploadingId)}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  setUploadingId(promo.id);
                  void uploadImage(file, 'branding', branchId)
                    .then((up) => patchPromo(promo.id, { imageUrl: up.secureUrl }))
                    .catch((err) => onToast('Upload gagal', err instanceof Error ? err.message : 'Gambar tidak terunggah.'))
                    .finally(() => setUploadingId(null));
                }} />
            </label>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex gap-1.5">
                <input className={`${input} w-24 shrink-0`} maxLength={16} placeholder="Label" value={promo.badge || ''} onChange={(e) => patchPromo(promo.id, { badge: e.target.value })} />
                <input className={input} maxLength={60} placeholder="Judul promo, mis. Beli 2 gratis es teh" value={promo.title} onChange={(e) => patchPromo(promo.id, { title: e.target.value })} />
              </div>
              <input className={input} maxLength={120} placeholder="Keterangan singkat (opsional)" value={promo.description || ''} onChange={(e) => patchPromo(promo.id, { description: e.target.value })} />
              <input className={`${input} ${promo.linkUrl && !safeExternalUrl(promo.linkUrl) ? 'border-rose-400' : ''}`} placeholder="Tautan saat diketuk (opsional)" value={promo.linkUrl || ''} onChange={(e) => patchPromo(promo.id, { linkUrl: e.target.value })} />
            </div>
            <div className="flex shrink-0 flex-col gap-1">
              <button type="button" title="Naik" onClick={() => setPromos(move(promos, i, -1))} className="rounded-lg border p-1.5"><ArrowUp className="h-3.5 w-3.5" /></button>
              <button type="button" title="Turun" onClick={() => setPromos(move(promos, i, 1))} className="rounded-lg border p-1.5"><ArrowDown className="h-3.5 w-3.5" /></button>
              <button type="button" title={promo.active === false ? 'Tampilkan' : 'Sembunyikan'} onClick={() => patchPromo(promo.id, { active: promo.active === false })} className="rounded-lg border px-1.5 py-1 text-[9px] font-black">{promo.active === false ? 'OFF' : 'ON'}</button>
              <button type="button" title="Hapus" onClick={() => setPromos(promos.filter((p) => p.id !== promo.id))} className="rounded-lg border p-1.5 text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          </div>
        ))}
      </div>

      {/* Tautan brand */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className={label}><Link2 className="mr-1 inline h-3.5 w-3.5" />Tautan brand · {links.length}/10</span>
          <button type="button" disabled={links.length >= 10} onClick={() => setLinks([...links, { id: newId(), type: 'GOFOOD', url: '' }])}
            className="ui-button ui-button-secondary py-1.5 text-[11px] disabled:opacity-50"><Plus className="h-3.5 w-3.5" /> Tambah tautan</button>
        </div>
        <p className="text-[10px] font-semibold text-[var(--text-secondary)]">Instagram & TikTok dari profil otomatis ikut tampil. Tambahkan GoFood, GrabFood, Maps, website, dll.</p>
        {links.map((link, i) => {
          const bad = Boolean(link.url) && !safeExternalUrl(link.url);
          return (
            <div key={link.id} className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--panel-border)] bg-white p-2">
              <select className={`${input} w-32`} value={link.type} onChange={(e) => setLinks(links.map((l) => (l.id === link.id ? { ...l, type: e.target.value as LandingLinkType } : l)))}>
                {(Object.keys(LANDING_LINK_META) as LandingLinkType[]).map((t) => <option key={t} value={t}>{LANDING_LINK_META[t].label}</option>)}
              </select>
              <input className={`${input} w-28`} maxLength={24} placeholder="Label" value={link.label || ''} onChange={(e) => setLinks(links.map((l) => (l.id === link.id ? { ...l, label: e.target.value } : l)))} />
              <input className={`${input} min-w-[10rem] flex-1 ${bad ? 'border-rose-400' : ''}`} placeholder="https://…" value={link.url} onChange={(e) => setLinks(links.map((l) => (l.id === link.id ? { ...l, url: e.target.value } : l)))} />
              <button type="button" onClick={() => setLinks(move(links, i, -1))} className="rounded-lg border p-1.5" title="Naik"><ArrowUp className="h-3.5 w-3.5" /></button>
              <button type="button" onClick={() => setLinks(links.filter((l) => l.id !== link.id))} className="rounded-lg border p-1.5 text-rose-600" title="Hapus"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          );
        })}
      </div>
      <p className="text-[10px] font-semibold text-[var(--text-secondary)]">Perubahan berlaku per cabang setelah Anda menekan Simpan.</p>
    </div>
  );
};
