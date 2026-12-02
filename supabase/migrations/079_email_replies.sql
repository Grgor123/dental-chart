-- 079 — Patients' email replies in the app (Gregor 2026-12-02).
--
-- A hand-written email (send-patient-message) carries the Reply-To
-- odgovor+<reply_token>@<REPLY_DOMAIN>. SES receives the reply (receipt rule
-- → SNS → the ses-inbound-email function, which checks Amazon's signature),
-- finds the patient by the token and stores the text in patient_messages as
-- an incoming message (direction 'in', status 'received') — live in the
-- patient's Sporočila. A copy goes to the practice's reply address too.
--
-- The token is random and per patient; it only routes a reply, it opens
-- nothing. Additive: older app versions are unaffected.
begin;

alter table public.patients add column if not exists reply_token text;
update public.patients set reply_token = substr(replace(gen_random_uuid()::text, '-', ''), 1, 24) where reply_token is null;
alter table public.patients alter column reply_token set default substr(replace(gen_random_uuid()::text, '-', ''), 1, 24);
alter table public.patients alter column reply_token set not null;
create unique index if not exists patients_reply_token_idx on public.patients(reply_token);

commit;
