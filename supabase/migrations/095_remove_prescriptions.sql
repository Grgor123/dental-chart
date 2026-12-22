-- Beli recept (printed on the NIJZ white form) was built on 2026-12-22 and
-- removed the same day at Gregor's request ("too complicated" — printing onto
-- the 97 × 209 mm form needed a custom paper size in the printer driver).
-- Its migration (then numbered 095) had already been run on the development
-- project; this removes everything it created. Safe on a database that never
-- had it (every statement is "if exists"). Not baked into schema.sql — there
-- is nothing to bake.
begin;

drop table if exists public.prescription_favorites;
drop table if exists public.prescriptions;

drop function if exists public.mark_prescription_printed(uuid);
drop function if exists public.cancel_prescription(uuid, text);
drop function if exists public.prepare_prescription();
drop function if exists public.guard_prescription();

alter table public.therapists drop column if exists doctor_number;

commit;
