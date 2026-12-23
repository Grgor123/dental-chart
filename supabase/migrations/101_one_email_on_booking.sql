-- One email per new booking (Gregor 2026-12-23 — two near-identical emails in
-- the same second looked like mass mail and land in Gmail's Promotions tab):
-- a NEW appointment booked with "Pošlji e-pošto in SMS za potrditev termina"
-- no longer also sends the reminder email; the confirmation email carries the
-- "Pridem / Ne pridem" link instead (sendAppointmentEmail.ts). Ticking the box
-- later on an existing appointment still sends the reminder email at once.
-- If the practice switched the confirmation email off, the reminder email
-- still goes on insert, so the patient gets the link either way.
begin;

create or replace function public.send_confirm_request_email()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.confirm_requested_at is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.confirm_requested_at is not distinct from old.confirm_requested_at then
    return new;
  end if;
  if tg_op = 'INSERT' and not exists (
    select 1 from public.email_templates t
    where t.practice_id = new.practice_id and t.template_key = 'appointment_confirmation' and not t.enabled
  ) then
    return new;
  end if;
  perform net.http_post(
    url := public.edge_function_url('send-appointment-reminder-emails'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := jsonb_build_object('appointmentId', new.id)
  );
  return new;
end;
$$;

commit;
