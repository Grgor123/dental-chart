-- 089: online booking — email verification code (Gregor 2026-12-17).
-- The booking form now emails a 6-digit code to the address given and books
-- only after it is typed in (proves the address is the patient's own). The
-- online-booking function counts code sends and checks in the existing
-- per-IP attempts table, so its kind list grows by two values.
begin;

alter table public.online_booking_attempts drop constraint if exists online_booking_attempts_kind_check;
alter table public.online_booking_attempts
  add constraint online_booking_attempts_kind_check check (kind in ('slots', 'book', 'code_send', 'code_check'));

commit;
