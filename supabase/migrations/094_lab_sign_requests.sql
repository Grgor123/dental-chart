-- Signing the statement for a custom-made device IN THE APP (Gregor,
-- 2026-12-21): no download / Acrobat / upload. The lab clicks "Podpiši s
-- potrdilom"; the browser opens the Windows program "Podpis izjav"
-- (podpis-izjav:// link with a one-time token), which signs with the
-- certificate in the Windows store. The server prepares the PDF and builds the
-- signature (CMS) around the program's RSA signature — lab-statement
-- (sign_request) and lab-sign (the program's calls, token only).
--
-- One row per attempt. Written only by the Edge Functions (service role);
-- the lab's browser reads it to show progress.
begin;

create table public.lab_sign_requests (
  id uuid primary key default gen_random_uuid(),
  statement_id uuid not null references public.lab_statements(id) on delete cascade,
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  lab_practice_id uuid not null references public.practices(id),
  token_hash text not null,               -- SHA-256 (hex) of the one-time token
  created_by uuid,
  created_by_name text,
  status text not null default 'waiting'
    check (status in ('waiting', 'opened', 'prepared', 'signed', 'failed', 'cancelled')),
  message text,                           -- why it failed / was cancelled
  prepared_path text,                     -- the PDF with the signature placeholder
  byte_range integer[],                   -- its /ByteRange
  signed_attrs text,                      -- base64 DER of the CMS signed attributes
  cert_chain text[],                      -- base64 DER, signer first
  signer_name text,
  expires_at timestamptz not null default now() + interval '15 minutes',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index lab_sign_requests_statement_idx on public.lab_sign_requests(statement_id, created_at desc);
alter table public.lab_sign_requests enable row level security;

-- Only the lab sees its signing attempts; no browser writes.
create policy lab_sign_requests_select on public.lab_sign_requests for select
  using (public.lab_order_side(order_id) = 'lab');

-- signed_in_app: the statement was signed through "Podpis izjav", not uploaded.
alter table public.lab_statements add column if not exists signed_in_app boolean not null default false;

commit;
