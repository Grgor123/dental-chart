-- 076 — X-rays and photos in the patient record (imaging, step 1).
--
-- * patient_images: one row per file — an X-ray (2D DICOM, JPG/PNG, a CBCT
--   archive) or a clinical photo — with its type, date, teeth, description and
--   (photos) before / after. Files live in the private Storage bucket
--   "patient-images" under <practice_id>/<patient_id>/<image id>.<ext>, with
--   a small JPEG preview next to it (<image id>_thumb.jpg).
-- * Images are part of the medical record: never deleted, only archived
--   (archived_at). The file itself can't be changed or removed by a browser;
--   only a file with no row pointing at it (a failed upload) can be removed.
-- * image_upload_links: the short-lived link behind "Slikaj s telefonom" — the
--   practice phone scans a QR code and uploads photos straight into this
--   patient's record (docs/image-upload.html → patient-image-upload function).
--
-- Additive only: older app versions are unaffected.
begin;

-- ---------------------------------------------------------------- Storage bucket
insert into storage.buckets (id, name, public)
values ('patient-images', 'patient-images', false)
on conflict (id) do nothing;

-- ---------------------------------------------------------------- Images
create or replace function public.valid_tooth_list(p_teeth text[])
returns boolean
language sql immutable
as $$
  select coalesce(bool_and(t ~ '^[1-8][1-8]$'), true) and coalesce(array_length(p_teeth, 1), 0) <= 32
  from unnest(p_teeth) t
$$;

create table public.patient_images (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  -- An image is a medical record: a patient with images can't be deleted.
  patient_id uuid not null references public.patients(id) on delete restrict,
  kind text not null check (kind in ('xray', 'photo')),
  category text not null default 'other' check (
    (kind = 'xray' and category in ('periapical', 'bitewing', 'panoramic', 'cephalometric', 'cbct', 'other'))
    or (kind = 'photo' and category in ('intraoral', 'extraoral', 'smile', 'model', 'other'))
  ),
  -- Photos only: part of a before / after pair.
  stage text check (stage is null or (kind = 'photo' and stage in ('before', 'after'))),
  teeth text[] not null default '{}' check (public.valid_tooth_list(teeth)),
  taken_on date not null default current_date,
  description text check (description is null or length(description) <= 500),
  storage_path text not null unique,
  thumb_path text unique,
  file_name text check (file_name is null or length(file_name) <= 255),
  mime_type text not null check (length(mime_type) <= 100),
  size_bytes bigint not null check (size_bytes >= 0),
  is_dicom boolean not null default false,
  -- A few technical DICOM fields (modality, study date, size) — never the
  -- patient data a DICOM file carries.
  dicom_meta jsonb,
  width integer,
  height integer,
  source text not null default 'upload' check (source in ('upload', 'phone', 'studio', 'device')),
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid default auth.uid(),
  uploaded_by_name text,
  archived_at timestamptz,
  archived_by_name text
);
create index patient_images_patient_idx on public.patient_images(patient_id, kind, taken_on desc);
create index patient_images_practice_idx on public.patient_images(practice_id);
alter table public.patient_images enable row level security;
create policy patient_images_select on public.patient_images for select
  using (practice_id = public.current_practice_id());
create policy patient_images_insert on public.patient_images for insert
  with check (practice_id = public.current_practice_id());
create policy patient_images_update on public.patient_images for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
-- No delete policy: archive instead.

create or replace function public.prepare_patient_image()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
begin
  if tg_op = 'INSERT' then
    select practice_id into v_practice from public.patients where id = new.patient_id;
    if v_practice is null then
      raise exception 'Pacienta ni mogoče najti.' using errcode = '23503';
    end if;
    new.practice_id := v_practice;
    if new.storage_path not like v_practice::text || '/' || new.patient_id::text || '/%'
       or (new.thumb_path is not null and new.thumb_path not like v_practice::text || '/' || new.patient_id::text || '/%') then
      raise exception 'Napačna pot datoteke.' using errcode = '22023';
    end if;
    new.uploaded_at := now();
    new.archived_at := null;
    new.archived_by_name := null;
    if auth.uid() is not null then
      new.uploaded_by := auth.uid();
      new.uploaded_by_name := public.current_user_display_name();
      new.source := case when new.source in ('upload', 'device') then new.source else 'upload' end;
    end if;
    return new;
  end if;

  -- UPDATE: only the description fields, the preview (once) and archiving.
  if new.patient_id is distinct from old.patient_id
     or new.practice_id is distinct from old.practice_id
     or new.kind is distinct from old.kind
     or new.storage_path is distinct from old.storage_path
     or new.mime_type is distinct from old.mime_type
     or new.size_bytes is distinct from old.size_bytes
     or new.is_dicom is distinct from old.is_dicom
     or new.source is distinct from old.source
     or new.uploaded_at is distinct from old.uploaded_at
     or new.uploaded_by is distinct from old.uploaded_by
     or new.uploaded_by_name is distinct from old.uploaded_by_name
     or new.file_name is distinct from old.file_name then
    raise exception 'Datoteke slike ni mogoče spremeniti.' using errcode = '42501';
  end if;
  if new.thumb_path is distinct from old.thumb_path then
    if old.thumb_path is not null
       or new.thumb_path not like old.practice_id::text || '/' || old.patient_id::text || '/%' then
      raise exception 'Predogleda ni mogoče spremeniti.' using errcode = '42501';
    end if;
  end if;
  if new.archived_at is distinct from old.archived_at then
    if new.archived_at is not null then
      new.archived_at := now();
      new.archived_by_name := public.current_user_display_name();
    else
      new.archived_by_name := null;
    end if;
  elsif new.archived_by_name is distinct from old.archived_by_name then
    new.archived_by_name := old.archived_by_name;
  end if;
  return new;
end;
$$;
create trigger prepare_patient_image_trigger
  before insert or update on public.patient_images
  for each row execute function public.prepare_patient_image();

create trigger audit_patient_images after insert or update on public.patient_images
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------- Storage policies
-- Folder 1 of the object name is the practice.
create policy patient_images_objects_select on storage.objects for select to authenticated
  using (bucket_id = 'patient-images' and (storage.foldername(name))[1] = public.current_practice_id()::text);
create policy patient_images_objects_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'patient-images' and (storage.foldername(name))[1] = public.current_practice_id()::text);
-- Only an orphan (a file no image row points at, i.e. a failed upload).
create policy patient_images_objects_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'patient-images'
    and (storage.foldername(name))[1] = public.current_practice_id()::text
    and not exists (
      select 1 from public.patient_images i where i.storage_path = storage.objects.name or i.thumb_path = storage.objects.name
    )
  );
-- No update policy: an uploaded file never changes.

-- ---------------------------------------------------------------- Phone upload links
create table public.image_upload_links (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  kind text not null default 'photo' check (kind in ('xray', 'photo')),
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  closed_at timestamptz,
  uploaded_count integer not null default 0
);
create index image_upload_links_patient_idx on public.image_upload_links(patient_id, created_at desc);
alter table public.image_upload_links enable row level security;
create policy image_upload_links_select on public.image_upload_links for select
  using (practice_id = public.current_practice_id());
-- No write policies: the two functions below (and the upload function, with
-- the service role) are the only way to change one.

-- A new 30-minute link for this patient; returns the token.
create or replace function public.create_image_upload_link(p_patient_id uuid, p_kind text default 'photo')
returns table (id uuid, token text, expires_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
begin
  if p_kind not in ('xray', 'photo') then
    raise exception 'Neznana vrsta.' using errcode = '22023';
  end if;
  select practice_id into v_practice from public.patients where patients.id = p_patient_id;
  if v_practice is null or v_practice is distinct from public.current_practice_id() then
    raise exception 'Pacienta ni mogoče najti.' using errcode = '42501';
  end if;
  return query
    insert into public.image_upload_links as l (practice_id, patient_id, kind, created_by, created_by_name)
    values (v_practice, p_patient_id, p_kind, auth.uid(), public.current_user_display_name())
    returning l.id, l.token, l.expires_at;
end;
$$;
revoke all on function public.create_image_upload_link(uuid, text) from public;
grant execute on function public.create_image_upload_link(uuid, text) to authenticated;

-- "Zaključi" — the link stops working at once.
create or replace function public.close_image_upload_link(p_link_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.image_upload_links
     set closed_at = coalesce(closed_at, now())
   where image_upload_links.id = p_link_id and practice_id = public.current_practice_id();
end;
$$;
revoke all on function public.close_image_upload_link(uuid) from public;
grant execute on function public.close_image_upload_link(uuid) to authenticated;

commit;
