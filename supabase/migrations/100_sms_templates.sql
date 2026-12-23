-- Menu "SMS" (Gregor 2026-12-23): the automatic SMS messages as templates,
-- like the E-pošta page — each can be switched off and its text edited:
--   sms_reminder         2 days before at 14:00 (send-appointment-reminders)
--   sms_confirm_request  2 hours after "Pošlji e-pošto in SMS za potrditev
--                        termina" (same function)
--   sms_consent          the consent request when a phone is set
--                        (request_sms_consent_on_phone_change →
--                        request-sms-consent)
-- Defaults live in supabase/functions/_shared/sms/templateDefs.ts; a row
-- only stores a practice's own text (null = default) and on/off. Hand-written
-- SMS (Sporočila → Novo sporočilo) aren't affected.
--
-- practice_settings gains:
--   sms_sender_name    {ordinacija} in the texts (null = the practice's name)
--   sms_require_consent  reminders only to patients who gave SMS consent
--                        (default, as before); off = anyone with a phone who
--                        hasn't declined — for practices that don't ask for
--                        SMS consent.
begin;

create table public.sms_templates (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  template_key text not null check (template_key in ('sms_consent', 'sms_reminder', 'sms_confirm_request')),
  body text check (body is null or (length(body) between 1 and 400 and position('{povezava}' in body) > 0)),
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (practice_id, template_key)
);

-- Root table: the client sets practice_id. Everyone reads, owners write.
alter table public.sms_templates enable row level security;
create policy sms_templates_select on public.sms_templates for select
  using (practice_id = public.current_practice_id());
create policy sms_templates_insert on public.sms_templates for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy sms_templates_update on public.sms_templates for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy sms_templates_delete on public.sms_templates for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

alter table public.practice_settings
  add column sms_sender_name text check (sms_sender_name is null or length(trim(sms_sender_name)) between 1 and 40),
  add column sms_require_consent boolean not null default true;

-- The texts said "Zobozdravstvo Goslar" until now; keep that for Monika's
-- practice (dev project). A new practice uses its own name.
insert into public.practice_settings (practice_id, sms_sender_name)
select id, 'Zobozdravstvo Goslar' from public.practices where name = 'Monikina ordinacija'
on conflict (practice_id) do update set sms_sender_name = excluded.sms_sender_name;

-- The consent request is skipped while sms_consent is switched off.
create or replace function request_sms_consent_on_phone_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  if new.phone is null or trim(new.phone) = '' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.phone is not distinct from new.phone then
    return new;
  end if;
  -- A patient import without the consent request (import_patients, 098).
  if coalesce(current_setting('app.patient_import_quiet', true), '') = 'on' then
    return new;
  end if;
  -- The consent SMS switched off in menu SMS (100): nothing sent, consent
  -- status left as it is.
  if exists (
    select 1 from public.sms_templates t
    where t.practice_id = new.practice_id and t.template_key = 'sms_consent' and not t.enabled
  ) then
    return new;
  end if;

  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  new.sms_consent_status := 'pending';
  new.sms_consent_requested_at := now();
  new.sms_consent_responded_at := null;

  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('request-sms-consent'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('patientId', new.id)
    );
  end if;

  return new;
end;
$$;

commit;
