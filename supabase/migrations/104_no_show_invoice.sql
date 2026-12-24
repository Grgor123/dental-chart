-- Invoice for a missed appointment (Gregor 2026-12-24): when an appointment is
-- marked "Ni se zglasil/-a", the app offers "Izdaj račun za neopravičen
-- izostanek" — an invoice draft for the patient, linked to the appointment,
-- with one line from Cenik. Which Cenik item is remembered per practice here
-- (picked in that window the first time; owners save it).
begin;

alter table public.practice_settings
  add column no_show_service_id uuid references public.services(id) on delete set null;

-- The remembered item must be the practice's own.
create or replace function public.check_no_show_service()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.no_show_service_id is not null and not exists (
    select 1 from public.services s where s.id = new.no_show_service_id and s.practice_id = new.practice_id
  ) then
    raise exception 'Storitev ne pripada tej ordinaciji.';
  end if;
  return new;
end;
$$;
revoke all on function public.check_no_show_service() from public, anon, authenticated;

create trigger check_no_show_service_trigger
  before insert or update of no_show_service_id on public.practice_settings
  for each row execute function public.check_no_show_service();

commit;
