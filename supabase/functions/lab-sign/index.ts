// Deno Edge Function — the Windows program "Podpis izjav" signs a statement for
// a custom-made device in the app (migration 094, Gregor 2026-12-21). No login:
// every call carries the one-time token from the podpis-izjav:// link that
// lab-statement (sign_request) made for the lab's signed-in user.
//
//   info    { requestId, token }                → what is being signed (shown
//                                                 to the lab before signing)
//   prepare { requestId, token, chain[] }       → the signer's certificate (+
//             chain, base64 DER) is checked (qualified, chains to SI-TRUST
//             Root); the PDF gets the visible signature and a placeholder;
//             answers the SHA-256 hash the program signs (RSA PKCS#1 v1.5)
//   finish  { requestId, token, signature }     → the CMS is built around the
//             signature, put into the PDF and checked like an uploaded file
//             (finishStatement); the order is completed
//   cancel  { requestId, token, message }       → the lab cancelled / an error
//             on the computer; the browser stops waiting
//
// The token is only ever compared as a SHA-256 hash; a request is valid for
// 15 minutes and until signed, failed or cancelled.
//
// Deploy: supabase functions deploy lab-sign --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';
import * as pkijs from 'npm:pkijs@3.2.4';
import { certInfo, checkChain, isQualified } from '../_shared/lab/pdfSignature.ts';
import { assembleCms, embedCms, preparePdf, rangeBytes, sha256Of, signedAttributes, toArrayBuffer } from '../_shared/lab/pdfSign.ts';
import { finishStatement } from '../_shared/lab/finishStatement.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BUCKET = 'lab-orders';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}

async function hashHex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const body = await req.json().catch(() => null);
  const action = typeof body?.action === 'string' ? body.action : '';
  const requestId = typeof body?.requestId === 'string' ? body.requestId : '';
  const token = typeof body?.token === 'string' ? body.token : '';
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) {
    return json({ error: 'Povezava za podpis ni veljavna.' }, 400);
  }

  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
  const { data: request } = await service.from('lab_sign_requests').select('*').eq('id', requestId).maybeSingle();
  if (!request || !sameText(request.token_hash as string, await hashHex(token))) {
    return json({ error: 'Povezava za podpis ni veljavna.' }, 404);
  }
  const open = ['waiting', 'opened', 'prepared'].includes(request.status as string);
  if (!open) {
    return json(
      {
        error:
          request.status === 'signed'
            ? 'Ta izjava je že podpisana.'
            : 'Ta povezava za podpis ni več veljavna — v aplikaciji kliknite »Podpiši« znova.',
      },
      409
    );
  }
  if (new Date(request.expires_at as string).getTime() < Date.now()) {
    await setStatus('failed', 'Čas za podpis je potekel.');
    return json(
      {
        error: 'Čas za podpis je potekel — v aplikaciji kliknite »Podpiši« znova.',
      },
      409
    );
  }

  async function setStatus(status: string, message: string | null, extra: Record<string, unknown> = {}) {
    await service
      .from('lab_sign_requests')
      .update({
        status,
        message,
        updated_at: new Date().toISOString(),
        ...extra,
      })
      .eq('id', requestId);
  }

  const [{ data: statement }, { data: order }] = await Promise.all([
    service.from('lab_statements').select('*').eq('id', request.statement_id).single(),
    service.from('lab_orders').select('*').eq('id', request.order_id).single(),
  ]);
  if (!statement || !order) return json({ error: 'Naloga ni mogoče najti.' }, 404);
  if (statement.verified_at) {
    await setStatus('cancelled', 'Izjava je že podpisana.');
    return json({ error: 'Ta izjava je že podpisana.' }, 409);
  }
  if (order.status !== 'accepted' && order.status !== 'tryin') {
    await setStatus('cancelled', 'Nalog ni več v delu.');
    return json({ error: 'Nalog ni več v delu.' }, 409);
  }

  // ---- info ---------------------------------------------------------------------
  if (action === 'info') {
    const [{ data: lab }, { data: items }] = await Promise.all([
      service.from('lab_settings').select('legal_name').eq('practice_id', order.lab_practice_id).maybeSingle(),
      service.from('lab_order_items').select('description').eq('order_id', order.id).order('sort_order'),
    ]);
    if (request.status === 'waiting') await setStatus('opened', null);
    return json({
      orderNumber: order.number,
      labName: lab?.legal_name ?? '',
      clinicName: order.clinic_name ?? '',
      patientCode: order.patient_initials ?? '',
      device: (items ?? []).map((i) => i.description as string).join('; '),
      requestedBy: request.created_by_name ?? '',
    });
  }

  // ---- cancel -------------------------------------------------------------------
  if (action === 'cancel') {
    const message =
      typeof body?.message === 'string' && body.message.trim()
        ? body.message.trim().slice(0, 300)
        : 'Podpisovanje je preklicano.';
    await setStatus('cancelled', message);
    return json({ ok: true });
  }

  // ---- prepare ------------------------------------------------------------------
  if (action === 'prepare') {
    const chainB64: unknown = body?.chain;
    if (
      !Array.isArray(chainB64) ||
      chainB64.length === 0 ||
      chainB64.length > 6 ||
      chainB64.some((c) => typeof c !== 'string' || c.length > 20000)
    ) {
      return json({ error: 'Potrdila ni mogoče prebrati.' }, 400);
    }
    let chainDer: Uint8Array[];
    let certs: pkijs.Certificate[];
    try {
      chainDer = (chainB64 as string[]).map(fromBase64);
      certs = chainDer.map((d) => pkijs.Certificate.fromBER(toArrayBuffer(d)));
    } catch {
      return json({ error: 'Potrdila ni mogoče prebrati.' }, 400);
    }
    const signer = certs[0];
    const info = certInfo(signer);
    const now = new Date();
    if (signer.notAfter.value < now || signer.notBefore.value > now) {
      return json(
        {
          error: `Potrdilo ${info.name ?? ''} ni veljavno (poteklo ali še ne velja).`,
        },
        409
      );
    }
    if (!isQualified(signer)) {
      return json(
        {
          error: `Potrdilo ${info.name ?? ''} (${info.issuer ?? ''}) ni kvalificirano — izberite svoje potrdilo SIGEN-CA.`,
        },
        409
      );
    }
    const chain = await checkChain(signer, certs, now);
    if (!chain.chainValid) {
      return json(
        {
          error: `Potrdilo ${info.name ?? ''} ni izdano pod SI-TRUST Root (${info.issuer ?? ''}) — izberite svoje potrdilo SIGEN-CA.`,
        },
        409
      );
    }

    const { data: unsignedBlob, error: dlError } = await service.storage.from(BUCKET).download(statement.unsigned_path as string);
    if (dlError || !unsignedBlob) return json({ error: 'Izjave ni mogoče prebrati.' }, 500);
    let prepared;
    try {
      prepared = await preparePdf(
        new Uint8Array(await unsignedBlob.arrayBuffer()),
        {
          name: info.name ?? info.subject,
          issuer: info.issuer ?? '',
          serialHex: info.serialHex,
        },
        now
      );
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
    const attrs = await signedAttributes(rangeBytes(prepared.pdf, prepared.byteRange), chainDer[0], now);
    const path = `${order.id}/statements/${statement.id}-za-podpis.pdf`;
    const { error: upError } = await service.storage.from(BUCKET).upload(path, prepared.pdf, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (upError) return json({ error: upError.message }, 500);
    await setStatus('prepared', null, {
      prepared_path: path,
      byte_range: prepared.byteRange,
      signed_attrs: toBase64(attrs),
      cert_chain: chainB64 as string[],
      signer_name: info.name,
    });
    return json({
      hash: toBase64(await sha256Of(attrs)),
      signerName: info.name,
    });
  }

  // ---- finish -------------------------------------------------------------------
  if (action === 'finish') {
    if (request.status !== 'prepared' || !request.prepared_path || !request.signed_attrs || !request.byte_range) {
      return json({ error: 'Podpis ni pripravljen — začnite znova.' }, 409);
    }
    const sigB64 = typeof body?.signature === 'string' ? body.signature : '';
    if (!sigB64 || sigB64.length > 2000) return json({ error: 'Podpisa ni mogoče prebrati.' }, 400);
    const { data: preparedBlob, error: dlError } = await service.storage.from(BUCKET).download(request.prepared_path as string);
    if (dlError || !preparedBlob) return json({ error: 'Pripravljene izjave ni mogoče prebrati.' }, 500);

    let file: Uint8Array;
    try {
      const cms = assembleCms(
        fromBase64(request.signed_attrs as string),
        fromBase64(sigB64),
        (request.cert_chain as string[]).map(fromBase64)
      );
      file = embedCms(new Uint8Array(await preparedBlob.arrayBuffer()), request.byte_range as number[], cms);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await setStatus('failed', msg);
      return json({ ok: false, problems: [msg] });
    }

    const r = await finishStatement(service, order, statement.id as string, file, {
      uploadedByName: (request.created_by_name as string | null) ?? null,
      signedInApp: true,
    });
    if (r.error) {
      await setStatus('failed', r.error);
      return json({ error: r.error }, 500);
    }
    if (!r.ok) {
      await setStatus('failed', (r.problems ?? []).join(' '));
      return json(r);
    }
    await service.storage.from(BUCKET).remove([request.prepared_path as string]);
    await setStatus('signed', null);
    return json(r);
  }

  return json({ error: 'Unknown action' }, 400);
});
