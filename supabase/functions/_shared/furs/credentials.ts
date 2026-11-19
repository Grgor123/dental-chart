// Which certificate a FURS request is signed and sent with (migration 066).
//
// Each issuer uploads its own .p12 (Nastavitve → Izdajatelji → Davčno
// potrjevanje); the furs-certificate function stores the certificate and its
// key in Supabase Vault. An issuer without one falls back to the app-wide
// certificate in the function secrets (FURS_CERT_PEM_B64 / FURS_KEY_PEM_B64 /
// FURS_CERT_SUBJECT / FURS_CERT_ISSUER / FURS_CERT_SERIAL / FURS_TAX_NUMBER) —
// the setup from before per-issuer certificates.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

export interface FursCredentials {
  certPem: string;
  /** PKCS#8 private key PEM ("BEGIN PRIVATE KEY"). */
  keyPem: string;
  /** RFC 2253, e.g. "CN=…,serialNumber=1,OU=10713450,OU=DavPotRacTEST,O=state-institutions,C=SI". */
  subject: string;
  issuer: string;
  /** Decimal. */
  serial: string;
  taxNumber: number;
}

/** The app-wide certificate from the function secrets, or null when not set. */
export function envCredentials(): FursCredentials | null {
  const cert = Deno.env.get('FURS_CERT_PEM_B64');
  const key = Deno.env.get('FURS_KEY_PEM_B64');
  const subject = Deno.env.get('FURS_CERT_SUBJECT');
  const issuer = Deno.env.get('FURS_CERT_ISSUER');
  const serial = Deno.env.get('FURS_CERT_SERIAL');
  const taxNumber = Number(Deno.env.get('FURS_TAX_NUMBER'));
  if (!cert || !key || !subject || !issuer || !serial || !taxNumber) return null;
  return { certPem: atob(cert), keyPem: atob(key), subject, issuer, serial, taxNumber };
}

/**
 * The issuer's own certificate (Vault); only the practice's DEFAULT issuer
 * falls back to the app-wide one — another issuer must never be confirmed
 * under someone else's tax number. `service` must be a service-role client
 * (the Vault read is service-role only).
 */
export async function issuerCredentials(service: SupabaseClient, issuerId: string | null): Promise<FursCredentials | null> {
  if (!issuerId) return envCredentials();
  const { data, error } = await service.rpc('get_issuer_furs_certificate', { p_issuer_id: issuerId });
  if (!error && typeof data === 'string' && data) {
    const parsed = JSON.parse(data) as FursCredentials;
    return { ...parsed, taxNumber: Number(parsed.taxNumber) };
  }
  const { data: issuer } = await service.from('issuers').select('is_default').eq('id', issuerId).maybeSingle();
  return issuer?.is_default ? envCredentials() : null;
}
