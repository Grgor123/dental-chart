// Step 0 of lab orders: make a test statement PDF with an empty signature
// field, then check the copy signed in Acrobat with a SIGEN-CA certificate.
//   npx deno run -A --unsafe-proto --node-modules-dir=none scripts/lab-signature-test.ts make <out.pdf>
//   npx deno run -A --unsafe-proto --node-modules-dir=none scripts/lab-signature-test.ts check <signed.pdf>
import { buildStatementPdf } from '../supabase/functions/_shared/lab/statementPdf.ts';
import { checkPdfSignature } from '../supabase/functions/_shared/lab/pdfSignature.ts';

const [cmd, path] = Deno.args;
if (cmd === 'make' && path) {
  const bytes = await buildStatementPdf({
    statementId: crypto.randomUUID(),
    responsiblePerson: null,
    labName: 'Dentalway d.o.o. (PRESKUS)',
    labAddress: 'Naslov laboratorija, 1000 Ljubljana',
    labRegistration: '— (preskus)',
    orderNumber: 'LN-2026-0001',
    labWorkOrder: 'DW-123',
    patientCode: 'A. L.',
    prescriberName: 'Monika Goslar, dr. dent. med.',
    clinicName: 'Zobozdravstvo Goslar',
    clinicAddress: 'Ljubljana',
    device: 'Podložitev zgornje delne proteze',
    characteristics: ['Zgornja čeljust, delna proteza', 'Barva: A2', 'Rok: 1. 12. 2026, 16:00'],
    materials: [{ name: 'ProBase Cold (prah)', manufacturer: 'Ivoclar', ce: 'CE 0123', lot: 'YBF540' },
      { name: 'ProBase Cold (tekočina)', manufacturer: 'Ivoclar', ce: 'CE 0123', lot: 'YBG729' }],
    notFullyMet: null,
    place: 'Ljubljana',
    date: '18. 12. 2026',
  });
  await Deno.writeFile(path, bytes);
  console.log(`Napisano: ${path} (${bytes.length} B)`);
} else if (cmd === 'check' && path) {
  const result = await checkPdfSignature(await Deno.readFile(path));
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('make <out.pdf> | check <signed.pdf>');
}
