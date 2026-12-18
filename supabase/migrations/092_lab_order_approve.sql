-- Lab orders (Gregor, 2026-12-18):
-- 1. The dentist can APPROVE the work at the try-in ("Delo ustreza") — the
--    goal is that it fits the first time. The order goes back to the lab as
--    approved (approved_at), the lab only prepares and signs the statement;
--    the work is already at the practice.
-- 2. Unread counts count MESSAGES only (status changes show in the status).
begin;

alter table public.lab_orders add column if not exists approved_at timestamptz;

alter table public.lab_order_events drop constraint if exists lab_order_events_kind_check;
alter table public.lab_order_events add constraint lab_order_events_kind_check check (kind in
  ('sent', 'accepted', 'due_changed', 'tryin', 'returned', 'approved', 'completed',
   'received', 'fitted', 'cancelled', 'message', 'statement_rejected'));

-- 090's guard, plus approved_at (set only by approve_lab_order()).
create or replace function public.guard_lab_order()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('app.lab_order_action', true), '') = 'on' then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Nalog se ustvari s funkcijo create_lab_order.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Poslanega naloga ni mogoče izbrisati.' using errcode = '42501'; end if;
    return old;
  end if;
  if old.status <> 'draft' then
    raise exception 'Nalog je poslan in ga ni mogoče spreminjati — pošljite sporočilo.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status or new.number is distinct from old.number
     or new.practice_id is distinct from old.practice_id or new.lab_practice_id is distinct from old.lab_practice_id
     or new.lab_work_order is distinct from old.lab_work_order or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.sent_at is distinct from old.sent_at or new.accepted_at is distinct from old.accepted_at
     or new.approved_at is distinct from old.approved_at
     or new.completed_at is distinct from old.completed_at or new.received_at is distinct from old.received_at
     or new.fitted_at is distinct from old.fitted_at or new.cancelled_at is distinct from old.cancelled_at then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.lab_id is distinct from old.lab_id
     and not exists (select 1 from public.labs where id = new.lab_id and practice_id = old.practice_id and archived_at is null) then
    raise exception 'Laboratorija ni mogoče najti.' using errcode = '42501';
  end if;
  if new.prescriber_therapist_id is distinct from old.prescriber_therapist_id and new.prescriber_therapist_id is not null
     and not exists (select 1 from public.therapists where id = new.prescriber_therapist_id and practice_id = old.practice_id) then
    raise exception 'Terapevta ni mogoče najti.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Practice: the work on try-in fits. Back to the lab (to sign the statement),
-- marked approved; the work stays at the practice.
create or replace function public.approve_lab_order(p_order_id uuid, p_note text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform public._lab_order_step(p_order_id, 'clinic', array['tryin'], 'accepted', 'approved', p_note, null);
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set approved_at = now() where id = p_order_id;
  perform set_config('app.lab_order_action', 'off', true);
end;
$$;
revoke all on function public.approve_lab_order(uuid, text) from public, anon;
grant execute on function public.approve_lab_order(uuid, text) to authenticated;

-- Sent back for corrections after all: no longer approved.
create or replace function public.lab_order_return(p_order_id uuid, p_note text, p_due_at timestamptz)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform public._lab_order_step(p_order_id, 'clinic', array['tryin'], 'accepted', 'returned', p_note, p_due_at);
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set approved_at = null where id = p_order_id;
  perform set_config('app.lab_order_action', 'off', true);
end;
$$;

-- Unread = messages from the other side after the caller last read the order.
create or replace function public.lab_orders_unread()
returns table (order_id uuid, unread integer)
language sql stable security invoker set search_path = public, pg_temp
as $$
  select e.order_id, count(*)::int
    from public.lab_order_events e
    left join public.lab_order_reads r
      on r.order_id = e.order_id and r.practice_id = public.current_practice_id()
   where e.kind = 'message'
     and e.side in ('clinic', 'lab')
     and e.side is distinct from public.lab_order_side(e.order_id)
     and e.created_at > coalesce(r.read_at, '-infinity'::timestamptz)
   group by e.order_id
$$;

commit;
