-- 077 — X-rays from the practice's imaging software (imaging, step 2).
--
-- A small Windows helper ("Prevzem slik", tools/imaging-helper) runs on the
-- PC with CLINIVIEW (or any X-ray software that can export to a folder). It
-- watches the export folder and sends each new file to the imaging-device
-- Edge Function with its own device key. The function decides where the file
-- goes:
--   1. a patient waiting for X-rays ("Prevzemi iz CLINIVIEW" on the patient
--      record — image_capture_sessions), unless the patient data in a DICOM
--      file clearly belongs to someone else;
--   2. else the patient whose name and birth date match the DICOM file;
--   3. else "Nerazvrščeni posnetki" (image_inbox), assigned by hand.
--
-- * imaging_devices: one row per helper, its key stored only as a SHA-256
--   hash (the key is made in the browser and shown once). Owners add / revoke.
-- * Files arrive under <practice>/device/<id>.<ext> in the patient-images
--   bucket; an image row may point there (prepare_patient_image now allows it
--   for the service role and for assign_inbox_image()).
-- * image_inbox keeps the patient data read from the file (name, birth date,
--   ID) only until the image is assigned or discarded.
--
-- Additive: older app versions are unaffected.
begin;

-- ---------------------------------------------------------------- Devices
create table public.imaging_devices (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 80),
  key_prefix text not null,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  -- Reported by the helper (service role).
  last_seen_at timestamptz,
  last_upload_at timestamptz,
  upload_count integer not null default 0,
  helper_version text,
  watch_folder text,
  revoked_at timestamptz
);
create index imaging_devices_practice_idx on public.imaging_devices(practice_id);
alter table public.imaging_devices enable row level security;
create policy imaging_devices_select on public.imaging_devices for select
  using (practice_id = public.current_practice_id());
create policy imaging_devices_insert on public.imaging_devices for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy imaging_devices_update on public.imaging_devices for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
-- No delete policy: revoke instead.

-- Browsers may set only the name and revoke a device (once).
create or replace function public.guard_imaging_device()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return new; -- the imaging-device function (service role)
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
    new.last_seen_at := null;
    new.last_upload_at := null;
    new.upload_count := 0;
    new.helper_version := null;
    new.watch_folder := null;
    new.revoked_at := null;
    return new;
  end if;
  new.practice_id := old.practice_id;
  new.key_prefix := old.key_prefix;
  new.key_hash := old.key_hash;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  new.created_by_name := old.created_by_name;
  new.last_seen_at := old.last_seen_at;
  new.last_upload_at := old.last_upload_at;
  new.upload_count := old.upload_count;
  new.helper_version := old.helper_version;
  new.watch_folder := old.watch_folder;
  if old.revoked_at is not null then
    new.revoked_at := old.revoked_at;
  elsif new.revoked_at is not null then
    new.revoked_at := now();
  end if;
  return new;
end;
$$;
create trigger guard_imaging_device_trigger
  before insert or update on public.imaging_devices
  for each row execute function public.guard_imaging_device();

-- ---------------------------------------------------------------- Waiting for X-rays
-- "Prevzemi iz CLINIVIEW": the practice's next exported files go to this
-- patient. One open session per practice — starting a new one closes the
-- previous. Valid 30 minutes, closed by "Zaključi".
create table public.image_capture_sessions (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  kind text not null default 'xray' check (kind in ('xray', 'photo')),
  category text,
  teeth text[] not null default '{}' check (public.valid_tooth_list(teeth)),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  closed_at timestamptz,
  received_count integer not null default 0
);
create index image_capture_sessions_practice_idx on public.image_capture_sessions(practice_id, created_at desc);
alter table public.image_capture_sessions enable row level security;
create policy image_capture_sessions_select on public.image_capture_sessions for select
  using (practice_id = public.current_practice_id());
-- No write policies: the functions below and the imaging-device function.

create or replace function public.start_image_capture(p_patient_id uuid, p_category text default null, p_teeth text[] default '{}')
returns table (id uuid, expires_at timestamptz, replaced_patient text)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
  v_replaced text;
begin
  select practice_id into v_practice from public.patients where patients.id = p_patient_id;
  if v_practice is null or v_practice is distinct from public.current_practice_id() then
    raise exception 'Pacienta ni mogoče najti.' using errcode = '42501';
  end if;
  if p_category is not null and p_category not in ('periapical', 'bitewing', 'panoramic', 'cephalometric', 'cbct', 'other') then
    raise exception 'Neznana vrsta posnetka.' using errcode = '22023';
  end if;
  -- Close whatever the practice was waiting for before (any patient).
  with closed as (
    update public.image_capture_sessions s
       set closed_at = now()
     where s.practice_id = v_practice and s.closed_at is null and s.expires_at > now()
    returning s.patient_id
  )
  select string_agg(distinct p.first_name || ' ' || p.last_name, ', ')
    into v_replaced
    from closed c join public.patients p on p.id = c.patient_id
   where c.patient_id <> p_patient_id;

  return query
    insert into public.image_capture_sessions as s (practice_id, patient_id, kind, category, teeth, created_by, created_by_name)
    values (v_practice, p_patient_id, 'xray', p_category, coalesce(p_teeth, '{}'), auth.uid(), public.current_user_display_name())
    returning s.id, s.expires_at, v_replaced;
end;
$$;
revoke all on function public.start_image_capture(uuid, text, text[]) from public;
grant execute on function public.start_image_capture(uuid, text, text[]) to authenticated;

create or replace function public.close_image_capture(p_session_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.image_capture_sessions
     set closed_at = coalesce(closed_at, now())
   where image_capture_sessions.id = p_session_id and practice_id = public.current_practice_id();
end;
$$;
revoke all on function public.close_image_capture(uuid) from public;
grant execute on function public.close_image_capture(uuid) to authenticated;

-- ---------------------------------------------------------------- Unassigned
create table public.image_inbox (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  device_id uuid references public.imaging_devices(id) on delete set null,
  device_name text,
  storage_path text not null unique,
  file_name text check (file_name is null or length(file_name) <= 255),
  mime_type text not null check (length(mime_type) <= 100),
  size_bytes bigint not null check (size_bytes >= 0),
  is_dicom boolean not null default false,
  dicom_meta jsonb,
  width integer,
  height integer,
  study_date date,
  -- What the file says about its patient (name, birth_date, id) — only kept
  -- until the image is assigned or discarded.
  file_patient jsonb,
  reason text not null check (reason in ('no_session', 'no_match', 'ambiguous', 'mismatch')),
  note text,
  received_at timestamptz not null default now()
);
create index image_inbox_practice_idx on public.image_inbox(practice_id, received_at desc);
alter table public.image_inbox enable row level security;
create policy image_inbox_select on public.image_inbox for select
  using (practice_id = public.current_practice_id());
-- No write policies: assign_inbox_image() / discard_inbox_image() and the
-- imaging-device function.

-- ---------------------------------------------------------------- Images from devices
-- Same as 076, plus: a file under <practice>/device/ may be recorded by the
-- service role (the imaging-device function) or by assign_inbox_image().
create or replace function public.prepare_patient_image()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
  v_patient_dir text;
  v_device_dir text;
  v_device_ok boolean;
begin
  if tg_op = 'INSERT' then
    select practice_id into v_practice from public.patients where id = new.patient_id;
    if v_practice is null then
      raise exception 'Pacienta ni mogoče najti.' using errcode = '23503';
    end if;
    new.practice_id := v_practice;
    v_patient_dir := v_practice::text || '/' || new.patient_id::text || '/';
    v_device_dir := v_practice::text || '/device/';
    v_device_ok := auth.uid() is null or coalesce(current_setting('app.assigning_inbox_image', true), '') = 'on';
    if not (new.storage_path like v_patient_dir || '%' or (v_device_ok and new.storage_path like v_device_dir || '%'))
       or (new.thumb_path is not null
           and not (new.thumb_path like v_patient_dir || '%' or (v_device_ok and new.thumb_path like v_device_dir || '%'))) then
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
       or not (new.thumb_path like old.practice_id::text || '/' || old.patient_id::text || '/%'
               or (old.storage_path like old.practice_id::text || '/device/%'
                   and new.thumb_path like old.practice_id::text || '/device/%')) then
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

-- "Dodeli pacientu": the unassigned file becomes an X-ray of this patient.
create or replace function public.assign_inbox_image(
  p_inbox_id uuid,
  p_patient_id uuid,
  p_category text default 'other',
  p_teeth text[] default '{}',
  p_taken_on date default null,
  p_description text default null
)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  r public.image_inbox;
  v_patient_practice uuid;
  v_id uuid;
begin
  select * into r from public.image_inbox
   where image_inbox.id = p_inbox_id and practice_id = public.current_practice_id()
   for update;
  if not found then
    raise exception 'Posnetka ni mogoče najti.' using errcode = '42501';
  end if;
  select practice_id into v_patient_practice from public.patients where patients.id = p_patient_id;
  if v_patient_practice is distinct from r.practice_id then
    raise exception 'Pacienta ni mogoče najti.' using errcode = '42501';
  end if;
  perform set_config('app.assigning_inbox_image', 'on', true);
  insert into public.patient_images (
    practice_id, patient_id, kind, category, teeth, taken_on, description, storage_path, file_name,
    mime_type, size_bytes, is_dicom, dicom_meta, width, height, source
  ) values (
    r.practice_id, p_patient_id, 'xray', coalesce(p_category, 'other'), coalesce(p_teeth, '{}'),
    coalesce(p_taken_on, r.study_date, current_date), nullif(trim(coalesce(p_description, '')), ''),
    r.storage_path, r.file_name, r.mime_type, r.size_bytes, r.is_dicom, r.dicom_meta, r.width, r.height, 'device'
  ) returning id into v_id;
  perform set_config('app.assigning_inbox_image', 'off', true);
  delete from public.image_inbox where image_inbox.id = r.id;
  return v_id;
end;
$$;
revoke all on function public.assign_inbox_image(uuid, uuid, text, text[], date, text) from public;
grant execute on function public.assign_inbox_image(uuid, uuid, text, text[], date, text) to authenticated;

-- "Zavrzi": a file exported by mistake. Returns its path so the app can
-- remove the file (allowed once nothing points at it).
create or replace function public.discard_inbox_image(p_inbox_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_path text;
begin
  delete from public.image_inbox
   where image_inbox.id = p_inbox_id and practice_id = public.current_practice_id()
  returning storage_path into v_path;
  if v_path is null then
    raise exception 'Posnetka ni mogoče najti.' using errcode = '42501';
  end if;
  return v_path;
end;
$$;
revoke all on function public.discard_inbox_image(uuid) from public;
grant execute on function public.discard_inbox_image(uuid) to authenticated;

-- ---------------------------------------------------------------- Storage
-- A file waiting in image_inbox isn't an orphan either.
drop policy if exists patient_images_objects_delete on storage.objects;
create policy patient_images_objects_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'patient-images'
    and (storage.foldername(name))[1] = public.current_practice_id()::text
    and not exists (
      select 1 from public.patient_images i where i.storage_path = storage.objects.name or i.thumb_path = storage.objects.name
    )
    and not exists (
      select 1 from public.image_inbox b where b.storage_path = storage.objects.name
    )
  );

commit;
