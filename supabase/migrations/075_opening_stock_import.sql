-- 075: Opening stock import (Gregor, 2026-11-27 — switching over from Čebelica).
--
-- Skladišče → Dokumenti → "Uvozi začetno stanje (CSV)" books the current
-- stock from a Čebelica (or any) CSV as one "Začetno stanje" document: per
-- article the quantity and its purchase value, posted by the existing
-- _post_stock_document() (no supplier needed for an opening). Until now only
-- migration 068 created opening documents; browsers may now too (as a draft,
-- like every other document). Articles kept in packages (UDI) aren't imported
-- this way — their packages are received by scanning.
--
-- As in 074, with 'opening' allowed on insert. Additive.
begin;

create or replace function public.guard_stock_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.warehouses where id = new.warehouse_id and issuer_id = new.issuer_id) then
    raise exception 'Skladišče ne pripada temu izdajatelju.' using errcode = '42501';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind not in ('receipt', 'opening', 'writeoff', 'return', 'issue', 'inventory') then
      raise exception 'Te vrste dokumenta ni mogoče ustvariti.' using errcode = '42501';
    end if;
    new.status := 'draft';
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    if old.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
      raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
    end if;
    -- A count's warehouse is fixed once something is counted.
    if new.kind = 'inventory' and new.warehouse_id <> old.warehouse_id
       and exists (select 1 from public.stock_count_lines where document_id = old.id) then
      raise exception 'Skladišča ni mogoče zamenjati, ko je že kaj prešteto.' using errcode = '22023';
    end if;
    new.status := 'draft';
    new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  end if;
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null; new.total_extra := null; new.total_extra_vat := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  return new;
end;
$$;

commit;
