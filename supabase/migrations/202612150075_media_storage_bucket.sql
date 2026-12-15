-- 075 — Media disimpan di storage server sendiri (Supabase Storage VPS),
-- menggantikan Cloudinary. Dipakai untuk selfie absen, lampiran izin, foto menu,
-- logo/wallpaper (branding), dan avatar.
--
-- Struktur path objek: <branch_id>/<folder>/<uuid>.<ext>
--   folder: attendance | leave | menus | branding | avatars
--
-- Bucket publik (baca lewat URL tak tertebak, sama seperti Cloudinary
-- sebelumnya) supaya foto menu & branding tampil di Self Order tanpa login.
-- Menulis hanya untuk anggota aktif cabang di path tersebut:
--   branding → manajemen; menus → manajemen + KASIR; lainnya → anggota aktif.
-- Tidak ada izin update/delete dari aplikasi: objek tidak bisa ditimpa.

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'media', 'media', true, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.can_upload_media(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parts text[] := string_to_array(object_name, '/');
  v_branch uuid;
  v_folder text;
  v_role text;
begin
  if array_length(v_parts, 1) <> 3 then return false; end if;
  if v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  v_branch := v_parts[1]::uuid;
  v_folder := v_parts[2];
  if v_folder not in ('attendance', 'leave', 'menus', 'branding', 'avatars') then return false; end if;
  if v_parts[3] !~ '^[0-9A-Za-z_-]{8,80}\.(jpg|jpeg|png|webp|gif|heic|heif)$' then return false; end if;

  select bm.role into v_role
  from public.branch_members bm
  join public.user_profiles up on up.user_id = bm.user_id and up.is_active
  join public.branches b on b.id = bm.branch_id and b.is_active
  where bm.branch_id = v_branch
    and bm.user_id = (select auth.uid())
    and bm.is_active
  limit 1;

  if v_role is null then return false; end if;
  if v_folder = 'branding' then
    return v_role in ('SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN');
  end if;
  if v_folder = 'menus' then
    return v_role in ('SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR');
  end if;
  return true;
end;
$$;

revoke all on function public.can_upload_media(text) from public;
grant execute on function public.can_upload_media(text) to authenticated;

drop policy if exists media_insert_branch_member on storage.objects;
create policy media_insert_branch_member on storage.objects
  for insert to authenticated
  with check (bucket_id = 'media' and public.can_upload_media(name));

commit;

-- Pembatalan (objek yang sudah terunggah tetap ada di disk):
--   drop policy if exists media_insert_branch_member on storage.objects;
--   drop function if exists public.can_upload_media(text);
--   update storage.buckets set public = false where id = 'media';
