-- 084: fixes from the code review of 2026-12-08.
--
-- 1. The internal stock functions (068–074) are SECURITY DEFINER, take ids
--    directly and never check the caller's practice. They were revoked only
--    `from public`, but Supabase grants EXECUTE on new public-schema functions
--    to anon and authenticated directly, so any signed-in user (or the anon
--    key) could call rpc('_stock_apply', …) on another practice's warehouse.
--    Only other SECURITY DEFINER functions call them (post_stock_document,
--    cancel_stock_document, invoice_stock_on_issue, material_item_stock_movement),
--    and those run as the owner, so removing the grants breaks nothing.
--
-- 2. An incoming patient reply (email or SMS) is stored once per provider
--    message id: the functions check before inserting, the unique index
--    closes the race between two parallel deliveries (they treat 23505 as
--    "already stored").

begin;

revoke all on function public._stock_apply(uuid, uuid, numeric, numeric, text, uuid, uuid, uuid, uuid, date, uuid) from public, anon, authenticated;
revoke all on function public._post_stock_document(uuid, boolean) from public, anon, authenticated;
revoke all on function public._post_stock_outflow(uuid) from public, anon, authenticated;
revoke all on function public._post_stock_count(uuid) from public, anon, authenticated;

create unique index if not exists patient_messages_incoming_provider_unique
  on public.patient_messages(provider_message_id)
  where direction = 'in' and provider_message_id is not null;

-- 3. The X-ray helper sends a batch in parallel: count each upload in one
--    statement (the imaging-device function read the count, added one and
--    wrote it back, so parallel uploads overwrote each other).
create or replace function public.imaging_count_upload(p_device_id uuid, p_session_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update imaging_devices
     set upload_count = upload_count + 1, last_upload_at = now(), last_seen_at = now()
   where id = p_device_id;
  if p_session_id is not null then
    update image_capture_sessions set received_count = received_count + 1 where id = p_session_id;
  end if;
end;
$$;
revoke all on function public.imaging_count_upload(uuid, uuid) from public, anon, authenticated;
grant execute on function public.imaging_count_upload(uuid, uuid) to service_role;

commit;
