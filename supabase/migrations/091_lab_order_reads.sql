-- Lab orders: the conversation stays in the app (Gregor, 2026-12-18 — email
-- only for a NEW order). Each side's "read up to" time per order, the count of
-- unread events from the other side, and live updates of the timeline.
begin;

create table public.lab_order_reads (
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),  -- the reader (practice or lab)
  read_at timestamptz not null default now(),
  primary key (order_id, practice_id)
);
alter table public.lab_order_reads enable row level security;
create policy lab_order_reads_select on public.lab_order_reads for select
  using (practice_id = public.current_practice_id());
create policy lab_order_reads_insert on public.lab_order_reads for insert
  with check (practice_id = public.current_practice_id() and public.lab_order_side(order_id) is not null);
create policy lab_order_reads_update on public.lab_order_reads for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id() and public.lab_order_side(order_id) is not null);

-- Marks an order read by the caller's side (now).
create or replace function public.mark_lab_order_read(p_order_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.lab_order_side(p_order_id) is null then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  insert into public.lab_order_reads (order_id, practice_id, read_at)
  values (p_order_id, public.current_practice_id(), now())
  on conflict (order_id, practice_id) do update set read_at = excluded.read_at;
end;
$$;
revoke all on function public.mark_lab_order_read(uuid) from public, anon;
grant execute on function public.mark_lab_order_read(uuid) to authenticated;

-- Unread events from the OTHER side per order the caller can see (RLS of the
-- caller applies: security invoker).
create or replace function public.lab_orders_unread()
returns table (order_id uuid, unread integer)
language sql stable security invoker set search_path = public, pg_temp
as $$
  select e.order_id, count(*)::int
    from public.lab_order_events e
    left join public.lab_order_reads r
      on r.order_id = e.order_id and r.practice_id = public.current_practice_id()
   where e.side in ('clinic', 'lab')
     and e.side is distinct from public.lab_order_side(e.order_id)
     and e.created_at > coalesce(r.read_at, '-infinity'::timestamptz)
   group by e.order_id
$$;
revoke all on function public.lab_orders_unread() from public, anon;
grant execute on function public.lab_orders_unread() to authenticated;

-- Live timeline (RLS still decides who receives what).
alter publication supabase_realtime add table public.lab_order_events;

commit;
