-- 066: FURS per issuer — each issuer's own digital certificate and business
-- premises (davčno potrjevanje, phase 2 of Izdajatelji).
--
-- Every issuer confirms its cash/card invoices with FURS under its own tax
-- number, so it needs its own certificate (.p12 from FURS / eDavki) and its
-- own registered premise. The certificate is uploaded in Nastavitve →
-- Izdajatelji → Davčno potrjevanje; the furs-certificate Edge Function reads
-- the .p12 and stores the certificate + private key in Supabase Vault. The
-- browser only ever sees the certificate's public details (this table).
--
-- An issuer without an uploaded certificate falls back to the app-wide
-- certificate in the Edge Function secrets (FURS_CERT_PEM_B64 …) — the setup
-- before this migration; only the default issuer ever had one.
--
-- furs_premises becomes keyed per issuer (two issuers may both register
-- "P1" — each under its own tax number). The ZZZS šifrant switch moves to
-- the issuer too (issuers.use_zzzs_sifrant).
--
-- Additive (the premise key change only widens what's allowed).
begin;

-- ---------------------------------------------------------------- Certificates
create table public.issuer_furs_certificates (
  issuer_id uuid primary key references public.issuers(id),
  practice_id uuid not null references public.practices(id),
  subject text not null,          -- RFC 2253, as FURS expects in the JWS header
  issuer_name text not null,      -- RFC 2253
  serial text not null check (serial ~ '^[0-9]+$'),  -- decimal
  tax_number text not null,       -- the tax number the certificate was issued for
  valid_from timestamptz,
  valid_to timestamptz,
  secret_id uuid not null,        -- vault.secrets row holding certificate + key
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid references auth.users(id)
);
alter table public.issuer_furs_certificates enable row level security;
-- Read-only for the practice (public certificate details); only the
-- furs-certificate function (service role) writes.
create policy issuer_furs_certificates_select on public.issuer_furs_certificates for select
  using (practice_id = public.current_practice_id());

-- Stores (or replaces) an issuer's certificate + key in Vault. Service role only.
create or replace function public.set_issuer_furs_certificate(
  p_issuer_id uuid,
  p_secret text,
  p_subject text,
  p_issuer_name text,
  p_serial text,
  p_tax_number text,
  p_valid_from timestamptz,
  p_valid_to timestamptz,
  p_user uuid
)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_practice uuid;
  v_secret uuid;
begin
  select practice_id into v_practice from public.issuers where id = p_issuer_id;
  if v_practice is null then raise exception 'issuer_not_found'; end if;
  select secret_id into v_secret from public.issuer_furs_certificates where issuer_id = p_issuer_id;
  if v_secret is null then
    v_secret := vault.create_secret(p_secret, 'furs_certificate_' || p_issuer_id::text, 'FURS certificate + key of an issuer');
  else
    perform vault.update_secret(v_secret, p_secret);
  end if;
  insert into public.issuer_furs_certificates (issuer_id, practice_id, subject, issuer_name, serial, tax_number, valid_from, valid_to, secret_id, uploaded_at, uploaded_by)
  values (p_issuer_id, v_practice, p_subject, p_issuer_name, p_serial, p_tax_number, p_valid_from, p_valid_to, v_secret, now(), p_user)
  on conflict (issuer_id) do update set
    subject = excluded.subject, issuer_name = excluded.issuer_name, serial = excluded.serial,
    tax_number = excluded.tax_number, valid_from = excluded.valid_from, valid_to = excluded.valid_to,
    secret_id = excluded.secret_id, uploaded_at = now(), uploaded_by = excluded.uploaded_by;
end;
$$;
revoke all on function public.set_issuer_furs_certificate(uuid, text, text, text, text, text, timestamptz, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.set_issuer_furs_certificate(uuid, text, text, text, text, text, timestamptz, timestamptz, uuid) to service_role;

-- Reads an issuer's certificate + key from Vault (null = none uploaded). Service role only.
create or replace function public.get_issuer_furs_certificate(p_issuer_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select s.decrypted_secret
    from public.issuer_furs_certificates c
    join vault.decrypted_secrets s on s.id = c.secret_id
   where c.issuer_id = p_issuer_id;
$$;
revoke all on function public.get_issuer_furs_certificate(uuid) from public, anon, authenticated;
grant execute on function public.get_issuer_furs_certificate(uuid) to service_role;

-- ---------------------------------------------------------------- Premises per issuer
update public.furs_premises f set issuer_id = x.id
  from public.issuers x
 where x.practice_id = f.practice_id and x.is_default and f.issuer_id is null;
alter table public.furs_premises alter column issuer_id set not null;
alter table public.furs_premises drop constraint furs_premises_pkey;
alter table public.furs_premises add primary key (issuer_id, premise_code);
create index if not exists furs_premises_practice_idx on public.furs_premises(practice_id);

-- ---------------------------------------------------------------- ZZZS per issuer
-- The ZZZS šifrant is for dental services, so it's switched on per issuer
-- (Nastavitve → Cenik → that issuer). invoice_settings.use_zzzs_sifrant
-- stays as "any issuer uses it" (chart → invoice links read it).
alter table public.issuers add column use_zzzs_sifrant boolean not null default false;
update public.issuers i set use_zzzs_sifrant = s.use_zzzs_sifrant
  from public.invoice_settings s
 where s.practice_id = i.practice_id and i.is_default;

commit;
