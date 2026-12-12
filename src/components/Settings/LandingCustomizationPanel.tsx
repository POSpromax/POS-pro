import React, { useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, ImagePlus, LayoutTemplate, Link2, Plus, Star, Trash2 } from 'lucide-react';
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
  const featuredIds = value.landingFeaturedMenuIds || [];
  const previewableMenus = menuItems.filter((item) => item.isAvailable !== false);
  const set = (patch: Partial<RestaurantProfile>) => onChange({ ...value, ...patch });
  const setPromos = (next: LandingPromo[]) => set({ landingPromos: next });
  const setLinks = (next: LandingLink[]) => set({ landingLinks: next });
  const toggleFeatured = (id: string) => {
    const next = featuredIds.includes(id)
      ? featuredIds.filter((item) => item !== id)
      : [...featuredIds, id].slice(0, 8);
    set({ landingFeaturedMenuIds: next });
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
        <div>
          <span className={label}>Judul seksi menu andalan</span>
          <input className={input} maxLength={30} placeholder="Menu andalan" value={value.landingFeaturedTitle || ''} onChange={(e) => set({ landingFeaturedTitle: e.target.value })} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
        <input type="checkbox" checked={value.landingShowFeaturedMenu !== false} onChange={(e) => set({ landingShowFeaturedMenu: e.target.checked })} />
        Tampilkan deretan "Menu andalan" bergambar di halaman depan
      </label>

      {/* Menu andalan: pilih dan urutkan sendiri */}
      {value.landingShowFeaturedMenu !== false && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className={label}>
              <Star className="mr-1 inline h-3.5 w-3.5" /> Pilih menu andalan ({featuredIds.length}/8)
            </span>
            {featuredIds.length > 0 && (
              <button type="button" onClick={() => set({ landingFeaturedMenuIds: [] })} className="text-[10px] font-bold text-[var(--text-secondary)] underline">
                Kembali otomatis
              </button>
            )}
          </div>
          {previewableMenus.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--panel-border)] p-3 text-[11px] font-semibold text-[var(--text-secondary)]">Belum ada menu tersedia untuk dipilih.</p>
          ) : (
            <div className="grid max-h-64 grid-cols-1 gap-1.5 overflow-y-auto rounded-xl border border-[var(--panel-border)] bg-white p-2 sm:grid-cols-2">
              {previewableMenus.map((item) => {
                const index = featuredIds.indexOf(item.id);
                const active = index >= 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => toggleFeatured(item.id)}
                    className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition ${active ? 'border-[var(--primary)] bg-[var(--primary-soft)]' : 'border-[var(--panel-border)] bg-white hover:bg-slate-50'}`}
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 text-[10px] font-black text-slate-400">
                      {item.image ? <img src={optimizeCloudinaryImage(item.image, 96)} alt="" className="h-full w-full object-cover" /> : item.name.slice(0, 2).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-bold text-[var(--text-primary)]">{item.name}</span>
                      <span className="block text-[10px] font-semibold text-[var(--text-tertiary)]">Rp {Number(item.price || 0).toLocaleString('id-ID')}</span>
                    </span>
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${active ? 'bg-[var(--primary)] text-white' : 'border border-[var(--panel-border)] text-transparent'}`}>
                      {active ? index + 1 : '0'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <p className="text-[10px] font-semibold text-[var(--text-secondary)]">Urutan klik = urutan tampil. Kosongkan pilihan untuk memakai menu bergambar pertama secara otomatis.</p>
        </div>
      )}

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
