-- Per-camper visual identity and private image storage.
alter table public.campers
  add column if not exists logo_path text,
  add column if not exists background_path text,
  add column if not exists background_position text not null default 'center'
    check (background_position in ('center','top','bottom','left','right')),
  add column if not exists background_scale numeric not null default 1
    check (background_scale >= 0.5 and background_scale <= 2.5),
  add column if not exists background_overlay smallint not null default 35
    check (background_overlay between 0 and 80);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'camper-customization',
  'camper-customization',
  false,
  8388608,
  array['image/jpeg','image/png','image/webp']
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "camper_customization_select_own"
on storage.objects for select to authenticated
using (
  bucket_id = 'camper-customization'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.campers c
    where c.id::text = (storage.foldername(name))[2]
      and c.owner_id = (select auth.uid())
  )
);

create policy "camper_customization_insert_own"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'camper-customization'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.campers c
    where c.id::text = (storage.foldername(name))[2]
      and c.owner_id = (select auth.uid())
  )
);

create policy "camper_customization_update_own"
on storage.objects for update to authenticated
using (
  bucket_id = 'camper-customization'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.campers c
    where c.id::text = (storage.foldername(name))[2]
      and c.owner_id = (select auth.uid())
  )
)
with check (
  bucket_id = 'camper-customization'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.campers c
    where c.id::text = (storage.foldername(name))[2]
      and c.owner_id = (select auth.uid())
  )
);

create policy "camper_customization_delete_own"
on storage.objects for delete to authenticated
using (
  bucket_id = 'camper-customization'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.campers c
    where c.id::text = (storage.foldername(name))[2]
      and c.owner_id = (select auth.uid())
  )
);
