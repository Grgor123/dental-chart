// Printouts of a lab order (migration 090): the order on A4 in the layout of
// the paper "Naročilo" form (for a lab that isn't in the app yet, or to put in
// the box), and a small label for the impression box with a QR code that
// opens the order in the app (scanned with the phone, step 8). Both show the
// patient's INITIALS only (Gregor). Every value escaped.
import { linkQrSvg } from './upnQr';
import { ENCLOSURE_LABELS, ENCLOSURE_ORDER, SHAPE_LABELS, sortTeeth, type LabOrder } from '../hooks/useLabOrders';
import { formatDue } from './labOrderStatus';

function esc(text: string | number | null | undefined): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function labOrderLink(orderId: string): string {
  return `${window.location.origin}/?nalog=${orderId}`;
}

const UPPER = ['18', '17', '16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26', '27', '28'];
const LOWER = ['48', '47', '46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36', '37', '38'];
const MILK_OF: Record<string, string> = {};
for (const q of [1, 2, 3, 4]) for (let n = 1; n <= 5; n++) MILK_OF[`${q}${n}`] = `${q + 4}${n}`;

/** The two FDI rows of the paper form with the ordered teeth circled. */
function teethGrid(teeth: string[]): string {
  const on = new Set(teeth);
  const cell = (fdi: string, i: number) => {
    const milk = MILK_OF[fdi];
    const label = milk && on.has(milk) ? milk : fdi;
    const marked = on.has(fdi) || (milk ? on.has(milk) : false);
    return `<td class="${marked ? 'on' : ''}${i === 8 ? ' mid' : ''}">${label}</td>`;
  };
  return `<table class="teeth"><tr>${UPPER.map(cell).join('')}</tr><tr>${LOWER.map(cell).join('')}</tr></table>`;
}

export function renderLabOrderPrintHtml(order: LabOrder): string {
  const sex = order.patientSex === 'F' ? 'Ž' : order.patientSex === 'M' ? 'M' : '';
  const enclosures = ENCLOSURE_ORDER.map(
    (e) => `<span class="box">${order.enclosures.includes(e) ? '☒' : '☐'} ${esc(ENCLOSURE_LABELS[e])}</span>`
  ).join('');
  const items = order.items
    .map(
      (i) =>
        `<tr><td class="num">${esc(String(i.quantity).replace('.', ','))}</td><td>${esc(i.code)}</td><td>${esc(i.description)}${
          i.teeth.length ? ` <span class="soft">(zobje ${esc(sortTeeth(i.teeth).join(', '))})</span>` : ''
        }</td></tr>`
    )
    .join('');
  return `<!doctype html>
<html lang="sl">
<head>
<meta charset="utf-8">
<title>Laboratorijski nalog ${esc(order.number)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #1c2624; font-size: 10pt; margin: 0; }
  .grid { display: grid; grid-template-columns: 1fr 1fr 1fr; border: 1px solid #2e6e62; }
  .grid > div { padding: 6px 8px; border-right: 1px solid #2e6e62; min-height: 52px; }
  .grid > div:last-child { border-right: none; }
  .lbl { font-size: 8pt; color: #45524f; }
  .bar { display: flex; flex-wrap: wrap; gap: 16px; align-items: baseline; border: 1px solid #2e6e62; border-top: none; padding: 6px 8px; }
  .bar b { font-size: 12pt; }
  h2 { font-size: 10pt; margin: 12px 0 4px; color: #2e6e62; }
  table.teeth { border-collapse: collapse; margin: 4px 0; }
  table.teeth td { width: 22px; text-align: center; padding: 2px 0; font-size: 9pt; }
  table.teeth td.mid { border-left: 2px solid #1c2624; }
  table.teeth tr:first-child td { border-bottom: 1px solid #1c2624; }
  table.teeth td.on { font-weight: 700; border-radius: 50%; outline: 2px solid #2e6e62; outline-offset: -2px; }
  .box { display: inline-block; margin-right: 14px; white-space: nowrap; }
  table.items { width: 100%; border-collapse: collapse; margin-top: 4px; }
  table.items th { text-align: left; font-size: 8pt; color: #45524f; border-bottom: 1px solid #2e6e62; padding: 3px 4px; }
  table.items td { border-bottom: 1px solid #ccd6d4; padding: 4px; vertical-align: top; }
  .num { width: 40px; }
  .soft { color: #6f7c79; }
  .note { white-space: pre-wrap; border: 1px solid #ccd6d4; padding: 6px; min-height: 30px; }
  .foot { display: grid; grid-template-columns: 1fr 120px; gap: 16px; margin-top: 16px; align-items: end; }
  .sign { border-top: 1px solid #1c2624; padding-top: 4px; font-size: 8pt; color: #45524f; width: 60%; margin-top: 40px; }
  .qr svg { width: 110px; height: 110px; }
</style>
</head>
<body>
  <div class="grid">
    <div><div class="lbl">Ustanova</div>${esc(order.clinicName)}<br><span class="soft">${esc(order.clinicAddress)}</span></div>
    <div><div class="lbl">Zobozdravnik</div>${esc(order.prescriberName)}</div>
    <div><div class="lbl">Laboratorij</div>${esc(order.labName)}</div>
  </div>
  <div class="bar">
    <span>Naročilo št. <b>${esc(order.number)}</b></span>
    <span>${order.payer === 'insurance' ? '☒' : '☐'} Zavarovalnica &nbsp; ${order.payer === 'self' ? '☒' : '☐'} Samoplačnik</span>
    <span>Del. nalog št. <b>${esc(order.labWorkOrder ?? '')}</b></span>
  </div>
  <div class="bar">
    <span>Pacient <b>${esc(order.patientInitials)}</b></span>
    <span>Starost ${esc(order.patientAge ?? '')}</span>
    <span>${sex ? `Spol ${sex}` : ''}</span>
    <span>Rok <b>${esc(formatDue(order.dueAt))}</b></span>
  </div>

  <h2>Zobje</h2>
  ${teethGrid(order.teeth)}
  <div>Barva: <b>${esc(order.shade ?? '—')}</b> &nbsp; Oblika: <b>${esc(order.shape ? SHAPE_LABELS[order.shape] : '—')}</b></div>

  <h2>Priloženo</h2>
  <div>${enclosures}</div>

  <h2>Naročam naslednja dela</h2>
  <table class="items"><tr><th>Kol.</th><th>Šifra</th><th>Delo</th></tr>${items || '<tr><td colspan="3" class="soft">—</td></tr>'}</table>
  ${order.note ? `<h2>Opomba</h2><div class="note">${esc(order.note)}</div>` : ''}

  <div class="foot">
    <div><div class="sign">Podpis zobozdravnika</div></div>
    <div class="qr">${linkQrSvg(labOrderLink(order.id))}</div>
  </div>
</body>
</html>`;
}

/** A label for the impression box: number, QR, initials, due date, practice. */
export function renderLabOrderLabelHtml(order: LabOrder): string {
  return `<!doctype html>
<html lang="sl">
<head>
<meta charset="utf-8">
<title>Nalepka ${esc(order.number)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #1c2624; margin: 0; }
  .label { display: grid; grid-template-columns: 30mm 1fr; gap: 4mm; align-items: center; width: 90mm; height: 40mm; border: 1px dashed #6f7c79; padding: 3mm; box-sizing: border-box; }
  .label svg { width: 30mm; height: 30mm; }
  .no { font-size: 14pt; font-weight: 700; }
  .line { font-size: 9pt; margin-top: 1mm; }
  .hint { font-size: 8pt; color: #6f7c79; margin-top: 4mm; }
</style>
</head>
<body>
  <div class="label">
    <div>${linkQrSvg(labOrderLink(order.id))}</div>
    <div>
      <div class="no">${esc(order.number)}</div>
      <div class="line">Pacient ${esc(order.patientInitials)}</div>
      <div class="line">Rok ${esc(formatDue(order.dueAt))}</div>
      <div class="line">${esc(order.clinicName)}</div>
      <div class="line">→ ${esc(order.labName)}</div>
    </div>
  </div>
  <div class="hint">Izrežite in nalepite na škatlo z odtisom.</div>
</body>
</html>`;
}
