// A signed statement PDF → checked, stored, statement locked, order completed.
// Shared by lab-statement (a PDF signed in Acrobat and uploaded) and lab-sign
// (signed in the app through "Podpis izjav", migration 094), so both paths
// accept exactly the same thing.
// deno-lint-ignore-file no-explicit-any
import { statementIdOf } from './statementPdf.ts';
import { checkPdfSignature } from './pdfSignature.ts';

const BUCKET = 'lab-orders';

export interface FinishResult {
  ok: boolean;
  problems?: string[];
  error?: string; // a server failure (storage / database)
  signerName?: string | null;
  issuerName?: string | null;
  serial?: string;
  signedAt?: string | null;
}

export async function finishStatement(
  service: any,
  order: { id: string; status: string },
  statementId: string,
  file: Uint8Array,
  opts: { uploadedByName: string | null; signedInApp: boolean }
): Promise<FinishResult> {
  if (order.status !== 'accepted' && order.status !== 'tryin') return { ok: false, error: 'Nalog ni več v delu.' };
  const problems: string[] = [];
  const embeddedId = await statementIdOf(file);
  if (embeddedId !== statementId) {
    problems.push(
      embeddedId
        ? 'To je druga izjava (drug nalog ali starejša različica). Naložite izjavo, ki ste jo prenesli za ta nalog.'
        : 'V datoteki ni oznake te izjave — naložite PDF, ki ste ga prenesli iz aplikacije in podpisali.'
    );
  }
  let check;
  try {
    check = await checkPdfSignature(file);
  } catch (e) {
    return {
      ok: false,
      problems: [...problems, e instanceof Error ? e.message : String(e)],
    };
  }
  problems.push(...check.problems);
  if (!check.qualified) problems.push('Potrdilo ni kvalificirano — podpišite s kvalificiranim potrdilom (npr. SIGEN-CA).');
  if (problems.length > 0 || !check.ok) {
    return {
      ok: false,
      problems,
      signerName: check.signerName,
      issuerName: check.issuerName,
    };
  }

  const signedPath = `${order.id}/statements/${statementId}-podpisana.pdf`;
  const { error: upError } = await service.storage
    .from(BUCKET)
    .upload(signedPath, file, { contentType: 'application/pdf', upsert: true });
  if (upError) return { ok: false, error: upError.message };
  const { error: updError } = await service
    .from('lab_statements')
    .update({
      signed_path: signedPath,
      signer_name: check.signerName,
      signer_subject: check.signerSubject,
      issuer_name: check.issuerName,
      cert_serial: check.serialHex,
      signed_at: check.signedAt,
      qualified: check.qualified,
      verified_at: new Date().toISOString(),
      uploaded_by_name: opts.uploadedByName,
      signed_in_app: opts.signedInApp,
    })
    .eq('id', statementId);
  if (updError) return { ok: false, error: updError.message };
  const { error: completeError } = await service.rpc('complete_lab_order', {
    p_order_id: order.id,
    p_statement_id: statementId,
  });
  if (completeError) return { ok: false, error: completeError.message };
  return {
    ok: true,
    signerName: check.signerName,
    issuerName: check.issuerName,
    serial: check.serialHex,
    signedAt: check.signedAt,
  };
}
