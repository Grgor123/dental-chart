// FURS (davčno potrjevanje računov) connection — shared by every function
// that talks to FURS. FURS requires the issuer's own certificate on the TLS
// connection itself (mutual TLS), so requests go through a Deno HttpClient
// carrying that certificate and key — one client per certificate (each
// issuer has its own, migration 066; see credentials.ts).
//
//   FURS_ENV (function secret) — 'test' or 'production'

import { SI_TRUST_ROOT } from './caCerts.ts';
import type { FursCredentials } from './credentials.ts';

export const FURS_ENV = Deno.env.get('FURS_ENV') === 'production' ? 'production' : 'test';

export const FURS_BASE_URL =
  FURS_ENV === 'production'
    ? 'https://blagajne.fu.gov.si:9003/v1/cash_registers'
    : 'https://blagajne-test.fu.gov.si:9002/v1/cash_registers';

const clients = new Map<string, Deno.HttpClient>();

export function fursHttpClient(creds: FursCredentials): Deno.HttpClient {
  let client = clients.get(creds.certPem);
  if (!client) {
    client = Deno.createHttpClient({
      cert: creds.certPem,
      key: creds.keyPem,
      // FURS's server certificates come from the Slovenian state CA.
      caCerts: [SI_TRUST_ROOT],
    });
    clients.set(creds.certPem, client);
  }
  return client;
}

const FURS_TIMEOUT_MS = 60_000;

/** POST a JSON body to a FURS endpoint (e.g. 'echo', 'invoices') with this certificate. */
export async function fursPost(path: string, body: unknown, creds: FursCredentials): Promise<{ status: number; json: unknown; text: string }> {
  const res = await fetch(`${FURS_BASE_URL}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(body),
    client: fursHttpClient(creds),
    // Well under the 3-minute send claim (migration 085): a hanging FURS can't
    // outlive it and let a second sender submit the same invoice (code review
    // 2026-12-08). A timeout throws → the invoice stays pending and is retried.
    signal: AbortSignal.timeout(FURS_TIMEOUT_MS),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // FURS answered with something that isn't JSON — returned as text.
  }
  return { status: res.status, json, text };
}
