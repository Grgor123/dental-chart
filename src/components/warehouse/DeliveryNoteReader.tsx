import { useRef, useState } from 'react';
import { parseUdi } from '../../lib/udi';
import { CameraScanner } from '../materials/CameraScanner';
import {
  isDeliveryNoteCode,
  joinDeliveryNote,
  parseDeliveryNoteCode,
  type DeliveryNote,
  type DeliveryNoteLine,
  type DeliveryNotePart,
  type DeliveryNoteScanState,
  type PendingDeliveryLine,
  type ScannedBox,
} from '../../lib/deliveryNoteCode';
import {
  addArticleCode,
  articleKeys,
  canAttachToPackaged,
  codeKey,
  dateSl,
  findArticleByCode,
  formatQty,
  scanCodeOf,
  loadSupplierArticleCodes,
  findReceiptsWithDeliveryNote,
  type ReceiptWithDeliveryNote,
  saveSupplierArticleCode,
  type Article,
  type useArticles,
  type useSuppliers,
} from '../../hooks/useWarehouse';

// Prevzem from a supplier's delivery note code (migrations 081–082, Gregor
// 2026-12-07 — Dentalversender). Scanning the DataMatrix (both halves of a
// long note) fills the delivery note number, the supplier (by our customer
// number with them) and one line per delivered article with quantity, LOT,
// expiry and serial. A supplier article number seen for the first time is
// listed under "Artikli z dobavnice, ki jih še ne poznam" until it is named;
// the answer is remembered for that supplier (supplier_article_codes). The
// open list is saved with the draft (stock_documents.delivery_note_scan), so
// it can be scanned on the phone and named on the computer. Shared by the
// phone (ReceiptMode) and the computer (ReceiptEditor).
//
// The first time an article arrives its box must be scanned (UDI or EAN) —
// or marked "Izdelek nima kode" — so every article has its code for stock
// and MDR (Gregor 2026-12-07). A box scanned in the receipt's own scan field
// finds its line by LOT / SN; a code we already know links the line to that
// article by itself; a UDI with LOT / expiry makes a new article kept in
// packages (MDR), whose packages get LOT / expiry from the delivery note.

type Tone = 'ok' | 'warn' | 'error';

/** An error, a question to confirm, or {} when done. */
export interface PickResult {
  error?: string;
  confirm?: string;
}

const EMPTY: DeliveryNoteScanState = { done: [], pending: null };

export interface DeliveryNoteContext {
  practiceId: string | null;
  /** This receipt's document (null while not saved) — left out of the
   *  "already received" check. */
  documentId: string | null;
  issuerId: string;
  articlesHook: ReturnType<typeof useArticles>;
  suppliersHook: ReturnType<typeof useSuppliers>;
  supplierId: string | null;
  setSupplierId: (id: string) => void;
  deliveryNoteNumber: string;
  setDeliveryNoteNumber: (value: string) => void;
  /** Adds the delivered quantity of an article (with its LOT / expiry / SN). */
  addLine: (article: Article, line: DeliveryNoteLine) => Promise<void>;
  /** Is this article with this LOT / expiry / SN already on the receipt? */
  hasLine: (article: Article, line: DeliveryNoteLine) => boolean;
  /** The state changed by the user — save it with the draft. */
  onStateChange: (state: DeliveryNoteScanState | null) => void;
  notify: (text: string, tone: Tone) => void;
  mdrEnabled: boolean;
}

/** The scanned text as a box code, or null when it isn't a UDI / EAN. */
export function boxOf(text: string): ScannedBox | null {
  const key = codeKey(text);
  if (!key) return null;
  const udi = parseUdi(text);
  if (udi) {
    return {
      raw: udi.raw,
      key,
      udi: { codeType: udi.codeType, productCode: udi.productCode },
      ean: null,
      lot: udi.lot ?? null,
      expiry: udi.expiry ?? null,
      serial: udi.serial ?? null,
    };
  }
  const digits = text.replace(/\s/g, '');
  return { raw: digits, key, udi: null, ean: digits, lot: null, expiry: null, serial: null };
}

/** Does the box carry package data (then the article can be kept in packages)? */
export function boxHasPackageData(box: ScannedBox): boolean {
  return !!box.udi && !!(box.lot || box.expiry || box.serial);
}

function boxText(box: ScannedBox): string {
  return [
    box.udi ? `UDI ${box.udi.productCode}` : `EAN ${box.ean}`,
    box.lot ? `LOT ${box.lot}` : null,
    box.expiry ? `rok ${dateSl(box.expiry)}` : null,
    box.serial ? `SN ${box.serial}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function useDeliveryNoteReader(context: DeliveryNoteContext, initial?: DeliveryNoteScanState | null) {
  const ctx = useRef(context);
  ctx.current = context;
  const parts = useRef<DeliveryNotePart[]>([]);
  const [scan, setScan] = useState<DeliveryNoteScanState>(initial ?? EMPTY);
  const scanRef = useRef(scan);
  const [busy, setBusy] = useState(false);
  /** A note already on another receipt — waiting for "Vseeno preberi" (not
   *  saved with the draft: it is answered right away). */
  const [duplicate, setDuplicate] = useState<{ note: DeliveryNote; supplierId: string; receipts: ReceiptWithDeliveryNote[] } | null>(null);
  const duplicateRef = useRef(duplicate);
  duplicateRef.current = duplicate;
  /** The line whose box is being scanned with the camera. */
  const [scanTarget, setScanTarget] = useState<string | null>(null);

  function commit(next: DeliveryNoteScanState) {
    scanRef.current = next;
    setScan(next);
    ctx.current.onStateChange(next.done.length || next.pending ? next : null);
  }

  /** A loaded draft's state (the computer loads the document after mounting). */
  function restore(state: DeliveryNoteScanState | null) {
    parts.current = [];
    scanRef.current = state ?? EMPTY;
    setScan(scanRef.current);
  }

  /** Handles a scan if it is a delivery note code; false otherwise. */
  function handle(text: string): boolean {
    if (!isDeliveryNoteCode(text)) return false;
    const c = ctx.current;
    const part = parseDeliveryNoteCode(text);
    if (!part) {
      c.notify('Kode dobavnice ni mogoče prebrati — poskusite znova.', 'error');
      return true;
    }
    if (duplicateRef.current) {
      c.notify('Najprej odgovorite, ali naj ponovno prebrano dobavnico vseeno preberem (spodaj).', 'warn');
      return true;
    }
    if (scanRef.current.done.includes(part.id)) {
      c.notify('Ta dobavnica je že prebrana na tem prevzemu.', 'warn');
      return true;
    }
    if (parts.current[0] && parts.current[0].id !== part.id) parts.current = [];
    if (!parts.current.some((p) => p.part === part.part)) parts.current = [...parts.current, part];
    const note = joinDeliveryNote(parts.current);
    if (!note) {
      const got = parts.current.map((p) => p.part).sort((a, b) => a - b);
      c.notify(
        `Dobavnica: prebrana koda ${got.join(', ')} od ${part.total} — skenirajte še ${part.total - got.length === 1 ? 'drugo kodo' : 'ostale kode'} (na naslednji strani dobavnice).`,
        'warn',
      );
      return true;
    }
    parts.current = [];
    if (scanRef.current.pending?.kind === 'supplier') {
      c.notify('Najprej izberite dobavitelja prejšnje dobavnice spodaj.', 'warn');
      return true;
    }
    const bySupplier = note.customerNumber
      ? c.suppliersHook.suppliers.find((s) => !s.archived && s.customerNumber === note.customerNumber)
      : undefined;
    if (bySupplier) {
      if (c.supplierId && c.supplierId !== bySupplier.id) {
        const chosen = c.suppliersHook.suppliers.find((s) => s.id === c.supplierId)?.name ?? 'drug dobavitelj';
        c.notify(`Dobavnica je od dobavitelja ${bySupplier.name}, na tem prevzemu pa je izbran ${chosen}.`, 'error');
        return true;
      }
      void apply(note, bySupplier.id);
    } else if (!note.customerNumber && c.supplierId) {
      void apply(note, c.supplierId);
    } else {
      commit({ ...scanRef.current, pending: { kind: 'supplier', note } });
    }
    return true;
  }

  /** The supplier picked for a note whose customer number we didn't know yet. */
  async function chooseSupplier(supplierId: string) {
    const pending = scanRef.current.pending;
    if (pending?.kind !== 'supplier') return;
    const c = ctx.current;
    setBusy(true);
    if (pending.note.customerNumber) {
      const r = await c.suppliersHook.update(supplierId, { customerNumber: pending.note.customerNumber });
      if (r.error) {
        setBusy(false);
        c.notify(r.error, 'error');
        return;
      }
    }
    commit({ ...scanRef.current, pending: null });
    setBusy(false);
    await apply(pending.note, supplierId);
  }

  async function apply(note: DeliveryNote, supplierId: string, force = false) {
    const c = ctx.current;
    const open = scanRef.current.pending;
    if (open?.kind === 'article' && open.supplierId !== supplierId) {
      c.notify('Najprej dokončajte neznane artikle prejšnje dobavnice (drug dobavitelj).', 'warn');
      return;
    }
    setBusy(true);
    // Safety fuse (Gregor 2026-12-08): the same note on another receipt would
    // book its goods twice — ask first.
    if (!force && note.deliveryNote) {
      const found = await findReceiptsWithDeliveryNote(c.issuerId, supplierId, note.deliveryNote, c.documentId);
      if (found.error) {
        setBusy(false);
        c.notify(found.error, 'error');
        return;
      }
      if (found.receipts.length) {
        setBusy(false);
        setDuplicate({ note, supplierId, receipts: found.receipts });
        c.notify(`Pozor: dobavnica ${note.deliveryNote} je že na drugem prevzemu — preverite spodaj.`, 'error');
        return;
      }
    }
    if (c.supplierId !== supplierId) c.setSupplierId(supplierId);
    if (note.deliveryNote) {
      const current = c.deliveryNoteNumber.trim();
      if (!current) c.setDeliveryNoteNumber(note.deliveryNote);
      else if (!current.split(/[,\s]+/).includes(note.deliveryNote)) c.setDeliveryNoteNumber(`${current}, ${note.deliveryNote}`);
    }
    const { codes, error } = await loadSupplierArticleCodes(supplierId);
    if (error) {
      setBusy(false);
      c.notify(error, 'error');
      return;
    }
    // A note whose number is already on the receipt was read before (also by
    // an app version that didn't remember it): lines already there stay as they are.
    const readBefore = !!note.deliveryNote && c.deliveryNoteNumber.split(/[,\s]+/).includes(note.deliveryNote);
    const unknown: PendingDeliveryLine[] = [];
    let added = 0;
    let kept = 0;
    for (const [i, line] of note.lines.entries()) {
      const articleId = codes.get(line.supplierCode);
      const article = articleId ? c.articlesHook.articles.find((a) => a.id === articleId && !a.archived && a.issuerId === c.issuerId) : undefined;
      if (article && readBefore && ctx.current.hasLine(article, line)) kept++;
      else if (article) {
        await ctx.current.addLine(article, line);
        added++;
      } else unknown.push({ ...line, key: `${note.id}:${i}` });
    }
    const earlier = scanRef.current.pending?.kind === 'article' ? scanRef.current.pending.lines : [];
    const lines = [...earlier, ...unknown];
    commit({
      done: [...scanRef.current.done, note.id],
      pending: lines.length ? { kind: 'article', supplierId, deliveryNote: note.deliveryNote, lines } : null,
    });
    setBusy(false);
    const head = `Dobavnica ${note.deliveryNote ?? ''}`.trim() + (kept ? ` (${kept} vrstic je že bilo na prevzemu)` : '');
    if (unknown.length) {
      c.notify(
        `${head}: ${added ? `dodanih ${added} vrstic, ` : ''}${unknown.length} ${unknown.length === 1 ? 'artikla' : 'artiklov'} še ne poznam — poimenujte ${unknown.length === 1 ? 'ga' : 'jih'} spodaj (tudi kasneje ali na računalniku; nato si jih zapomnim).`,
        'warn',
      );
    } else {
      c.notify(`✓ ${head}: dodanih ${added} vrstic. Preverite količine in cene.`, 'ok');
    }
  }

  /** Removes lines from the open list; tells when it is empty. */
  function resolve(keys: string[]) {
    const pending = scanRef.current.pending;
    if (pending?.kind !== 'article') return;
    const lines = pending.lines.filter((l) => !keys.includes(l.key));
    commit({ ...scanRef.current, pending: lines.length ? { ...pending, lines } : null });
    if (!lines.length) ctx.current.notify('✓ Vsi artikli z dobavnice so na prevzemu. Preverite količine in cene.', 'ok');
  }

  /** This unknown line is this article of ours — remembered for the supplier.
   *  Other open lines with the same supplier article number (another LOT) follow.
   *  An article that already has ANOTHER number from this supplier is usually a
   *  wrong pick (Stripmat named as gloves — Gregor 2026-12-07): asked first. */
  async function pickArticle(key: string, article: Article, force = false): Promise<PickResult> {
    const pending = scanRef.current.pending;
    if (pending?.kind !== 'article') return {};
    const c = ctx.current;
    const line = pending.lines.find((l) => l.key === key);
    if (!line) return {};
    if (article.issuerId !== c.issuerId) return { error: `»${article.name}« pripada drugemu izdajatelju.` };
    if (!line.box && !line.noCode) return { error: 'Najprej skenirajte kodo na škatli (ali označite »Izdelek nima kode«).' };
    if (!force) {
      const { codes } = await loadSupplierArticleCodes(pending.supplierId);
      const other = [...codes.entries()].find(([code, id]) => id === article.id && code !== line.supplierCode)?.[0];
      if (other) {
        return {
          confirm: `»${article.name}« ima pri tem dobavitelju že številko ${other} — je ${line.supplierCode} res isti artikel (npr. druga velikost pakiranja)? Sicer dodajte nov artikel.`,
        };
      }
    }
    // The box's code goes onto the article, so it is found by it from now on.
    if (line.box && !articleKeys(article).includes(line.box.key)) {
      if (article.productCode && !canAttachToPackaged(line.box)) {
        return { error: `»${article.name}« se vodi po paketih z drugo kodo UDI — to je drug izdelek. Dodajte nov artikel.` };
      }
      const added = await addArticleCode(c.practiceId, article.id, line.box.raw);
      if (added.error) return { error: added.error };
      c.articlesHook.reload();
    }
    const r = await saveSupplierArticleCode(c.practiceId, pending.supplierId, line.supplierCode, article.id);
    if (r.error) return { error: r.error };
    const same = pending.lines.filter((l) => l.supplierCode === line.supplierCode);
    for (const l of same) await c.addLine(article, l);
    resolve(same.map((l) => l.key));
    return {};
  }

  /** The unknown line as a new article with its box's code: kept in packages
   *  (a UDI with LOT / expiry — MDR possible) or by quantity. */
  async function createArticle(key: string, name: string, options: { packages: boolean; trackMdr: boolean }): Promise<PickResult> {
    const pending = scanRef.current.pending;
    if (pending?.kind !== 'article') return {};
    const c = ctx.current;
    const line = pending.lines.find((l) => l.key === key);
    if (!line) return {};
    const box = line.box ?? null;
    if (!box && !line.noCode) return { error: 'Najprej skenirajte kodo na škatli (ali označite »Izdelek nima kode«).' };
    const fields = { name, unit: 'kos', forSale: false, consumable: true, singleUse: false };
    const r =
      box?.udi && options.packages && boxHasPackageData(box)
        ? await c.articlesHook.createFromScan(c.issuerId, box.udi.codeType, box.udi.productCode, { ...fields, trackMdr: c.mdrEnabled && options.trackMdr })
        : await c.articlesHook.create(c.issuerId, {
            ...fields,
            trackMdr: false,
            ...(box?.udi ? { scanCode: scanCodeOf(box.udi) } : box?.ean ? { ean: box.ean } : {}),
          });
    if (r.error || !r.article) return { error: r.error ?? 'Artikla ni mogoče shraniti.' };
    return pickArticle(key, r.article, true);
  }

  function patchLine(key: string, patch: Partial<PendingDeliveryLine>) {
    const pending = scanRef.current.pending;
    if (pending?.kind !== 'article') return;
    commit({ ...scanRef.current, pending: { ...pending, lines: pending.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) } });
  }

  /** Is this a box code to be matched to an open delivery note line? */
  function wantsBox(text: string): boolean {
    return scanRef.current.pending?.kind === 'article' && !isDeliveryNoteCode(text) && !!boxOf(text);
  }

  /** A box scanned for a line (key), or in the receipt's scan field (key
   *  null — found by its LOT / SN, or the only line still without a code). */
  async function scanBox(key: string | null, text: string): Promise<PickResult> {
    const pending = scanRef.current.pending;
    if (pending?.kind !== 'article') return {};
    const c = ctx.current;
    const box = boxOf(text);
    if (!box) return { error: 'To ni koda UDI ali EAN.' };
    const open = pending.lines.filter((l) => !l.box && !l.noCode);
    let line = key ? pending.lines.find((l) => l.key === key) : undefined;
    if (!key) {
      const byLot = open.filter((l) => (box.lot && l.lot === box.lot) || (box.serial && l.serial === box.serial));
      line = byLot.length === 1 ? byLot[0] : open.length === 1 ? open[0] : undefined;
      if (!line) {
        const msg = open.length
          ? 'Te škatle ne najdem na dobavnici po LOT — pri ustrezni vrstici spodaj uporabite »Skeniraj škatlo«.'
          : 'Vse vrstice z dobavnice že imajo kodo — dokončajte jih spodaj.';
        c.notify(msg, 'warn');
        return { error: msg };
      }
    }
    if (!line) return {};
    const lineKey = line.key;
    const known = findArticleByCode(c.articlesHook.articles.filter((a) => a.issuerId === c.issuerId && !a.archived), text, true);
    if (known) {
      patchLine(lineKey, { box, noCode: false, boxArticleId: null });
      const r = await pickArticle(lineKey, known);
      if (r.confirm) {
        patchLine(lineKey, { boxArticleId: known.id });
        c.notify(r.confirm, 'warn');
      } else if (r.error) c.notify(r.error, 'error');
      else c.notify(`✓ MatNr ${line.supplierCode} = ${known.name} (po kodi na škatli) — dodano.`, 'ok');
      return r;
    }
    patchLine(lineKey, { box, noCode: false, boxArticleId: null });
    if (box.lot && line.lot && box.lot !== line.lot) {
      c.notify(`MatNr ${line.supplierCode}: LOT na škatli (${box.lot}) se ne ujema z dobavnico (${line.lot}) — je to prava škatla?`, 'warn');
    } else {
      c.notify(`MatNr ${line.supplierCode}: koda prebrana (${boxText(box)}) — vpišite naziv novega artikla.`, 'ok');
    }
    return {};
  }

  /** Leaves a line out of the receipt (or drops a note still waiting for its supplier). */
  function skip(key?: string) {
    const pending = scanRef.current.pending;
    if (pending?.kind === 'article' && key) resolve([key]);
    else if (pending?.kind === 'supplier') {
      commit({ ...scanRef.current, pending: null });
    }
  }

  /** "Vseeno preberi" (true) or "Ne preberi" (false) for a note already received. */
  function answerDuplicate(read: boolean) {
    const d = duplicateRef.current;
    setDuplicate(null);
    duplicateRef.current = null;
    if (!d) return;
    if (read) void apply(d.note, d.supplierId, true);
    else ctx.current.notify(`Dobavnica ${d.note.deliveryNote} ni prebrana.`, 'ok');
  }

  const pending = scan.pending;
  const openCount = pending?.kind === 'article' ? pending.lines.length : pending ? 1 : 0;
  return {
    handle,
    restore,
    pending,
    duplicate,
    answerDuplicate,
    openCount,
    busy,
    chooseSupplier,
    pickArticle,
    createArticle,
    skip,
    scanBox,
    wantsBox,
    scanTarget,
    setScanTarget,
    markNoCode: (key: string) => patchLine(key, { noCode: true, box: null, boxArticleId: null }),
    clearBox: (key: string) => patchLine(key, { noCode: false, box: null, boxArticleId: null }),
    mdrEnabled: context.mdrEnabled,
  };
}

export type DeliveryNoteReader = ReturnType<typeof useDeliveryNoteReader>;

/** Why a receipt can't be confirmed yet, if the delivery note isn't finished. */
export function deliveryNoteProblem(reader: DeliveryNoteReader): string | null {
  if (reader.duplicate) return 'Odgovorite, ali naj ponovno prebrano dobavnico vseeno preberem (spodaj).';
  if (reader.pending?.kind === 'supplier') return 'Izberite dobavitelja prebrane dobavnice (spodaj).';
  if (reader.openCount) return `${reader.openCount} ${reader.openCount === 1 ? 'artikel' : 'artiklov'} z dobavnice še ni poimenovanih — dodajte ali preskočite jih.`;
  return null;
}

export function deliveryLineText(line: DeliveryNoteLine): string {
  return [
    `${formatQty(line.quantity)}×`,
    line.lot ? `LOT ${line.lot}` : null,
    line.expiry ? `rok ${dateSl(line.expiry)}` : null,
    line.serial ? `SN ${line.serial}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

interface CardClasses {
  inputClass: string;
  primaryClass: string;
  secondaryClass: string;
}

/** The scanned delivery note's open questions: its supplier, or the articles
 *  not known yet — all listed at once, each named on its own. */
export function DeliveryNoteCard({
  reader,
  articles,
  suppliers,
  ...classes
}: {
  reader: DeliveryNoteReader;
  /** The issuer's active articles. */
  articles: Article[];
  suppliers: { id: string; name: string; archived: boolean }[];
} & CardClasses) {
  const pending = reader.pending;
  const [supplierId, setSupplierId] = useState('');
  const duplicate = reader.duplicate;
  if (duplicate) {
    return (
      <div className="flex flex-col gap-2 rounded-xl border-2 border-[#c0392b] bg-[#fdf0ee] p-3">
        <div className="text-sm font-semibold text-[#9b2c20]">⚠ Dobavnica {duplicate.note.deliveryNote} je že prevzeta</div>
        <ul className="list-disc pl-5 text-xs text-[var(--ink,#1c2624)]">
          {duplicate.receipts.map((r) => (
            <li key={r.id}>
              {r.status === 'posted' ? `potrjen prevzem ${r.number ?? ''}` : 'osnutek prevzema'} z dne {dateSl(r.docDate)}
            </li>
          ))}
        </ul>
        <p className="text-xs text-[var(--ink-soft,#45524f)]">
          Če jo preberete še enkrat, bo blago na zalogi dvakrat. Preberite jo le, če gre res za novo dostavo z isto številko
          {duplicate.receipts.some((r) => r.status === 'draft') ? ' ali če boste osnutek izbrisali' : ''}.
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={() => reader.answerDuplicate(false)} className={`${classes.primaryClass} flex-1`}>
            Ne preberi
          </button>
          <button type="button" onClick={() => reader.answerDuplicate(true)} className={classes.secondaryClass}>
            Vseeno preberi
          </button>
        </div>
      </div>
    );
  }
  if (!pending) return null;

  const frame = 'flex flex-col gap-2 rounded-xl border-2 border-[#e0a100] bg-[#fffaf0] p-3';
  if (pending.kind === 'supplier') {
    return (
      <div className={frame}>
        <div className="text-sm font-semibold text-[var(--ink,#1c2624)]">Dobavnica {pending.note.deliveryNote ?? ''} — od katerega dobavitelja je?</div>
        <p className="text-xs text-[var(--ink-soft,#45524f)]">
          {pending.note.customerNumber
            ? `Na kodi je naša številka kupca ${pending.note.customerNumber}. Izberite dobavitelja — naslednjič ga prepoznam sam.`
            : 'Izberite dobavitelja.'}
        </p>
        <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={classes.inputClass}>
          <option value="">— izberite —</option>
          {suppliers
            .filter((s) => !s.archived)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
        <p className="text-xs text-[var(--muted,#6f7c79)]">Novega dobavitelja najprej dodajte zgoraj (»+ Nov dobavitelj«).</p>
        <div className="flex gap-2">
          <button type="button" disabled={!supplierId || reader.busy} onClick={() => void reader.chooseSupplier(supplierId)} className={`${classes.primaryClass} flex-1`}>
            Nadaljuj
          </button>
          <button type="button" onClick={() => reader.skip()} className={classes.secondaryClass}>
            Prekliči
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={frame}>
      <div className="text-sm font-semibold text-[var(--ink,#1c2624)]">
        Artikli z dobavnice {pending.deliveryNote ?? ''}, ki jih še ne poznam ({pending.lines.length})
      </div>
      <p className="text-xs text-[var(--ink-soft,#45524f)]">
        Prvič, ko artikel pride: skenirajte kodo na njegovi škatli (UDI ali EAN) — škatlo poiščem po LOT, lahko jih skenirate kar zapored v polje za
        skeniranje zgoraj, ali pri vrstici z »Skeniraj škatlo«. Znan artikel povežem sam, za novega vpišite naziv (številka MatNr je na levi strani
        dobavnice). Seznam ostane shranjen v osnutku — dokončate ga lahko tudi na računalniku.
      </p>
      <ul className="flex flex-col divide-y divide-[#f0dca8]">
        {pending.lines.map((line) => (
          <PendingLineRow key={line.key} line={line} reader={reader} articles={articles} {...classes} />
        ))}
      </ul>
      {reader.scanTarget && (
        <CameraScanner
          onClose={() => reader.setScanTarget(null)}
          onScan={(text) => {
            const key = reader.scanTarget;
            reader.setScanTarget(null);
            void reader.scanBox(key, text);
          }}
        />
      )}
    </div>
  );
}

function PendingLineRow({ line, reader, articles, inputClass, primaryClass, secondaryClass }: { line: PendingDeliveryLine; reader: DeliveryNoteReader; articles: Article[] } & CardClasses) {
  const [code, setCode] = useState('');
  const [text, setText] = useState('');
  const [packages, setPackages] = useState(true);
  const [trackMdr, setTrackMdr] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ article: Article; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const box = line.box ?? null;
  const ready = !!box || !!line.noCode;
  const q = text.trim().toLowerCase();
  const matches = ready && q.length >= 2 ? articles.filter((a) => `${a.sku ?? ''} ${a.name}`.toLowerCase().includes(q)).slice(0, 6) : [];
  const conflict = line.boxArticleId ? articles.find((a) => a.id === line.boxArticleId) : undefined;
  const canPackages = !!box && boxHasPackageData(box);
  const run = async (action: () => Promise<PickResult>, article?: Article) => {
    setBusy(true);
    const r = await action();
    setBusy(false);
    setError(r.error ?? null);
    setConfirm(r.confirm && article ? { article, text: r.confirm } : null);
  };
  const create = () => run(() => reader.createArticle(line.key, text.trim(), { packages: canPackages && packages, trackMdr }));

  return (
    <li className="flex flex-col gap-1.5 py-2">
      <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
        <span>
          MatNr <strong className="font-mono">{line.supplierCode}</strong>
        </span>
        <span className="text-xs text-[var(--ink-soft,#45524f)]">{deliveryLineText(line)}</span>
      </div>

      {!ready && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && code.trim() && !busy) {
                e.preventDefault();
                const value = code;
                setCode('');
                void run(() => reader.scanBox(line.key, value));
              }
            }}
            placeholder="Koda na škatli (UDI ali EAN) …"
            aria-label={`Koda na škatli ${line.supplierCode}`}
            className={`${inputClass} min-w-[180px] flex-1 font-mono`}
          />
          <button type="button" disabled={busy} onClick={() => reader.setScanTarget(line.key)} className={primaryClass}>
            Skeniraj škatlo
          </button>
          <button type="button" disabled={busy} onClick={() => reader.markNoCode(line.key)} className={secondaryClass}>
            Izdelek nima kode
          </button>
          <button type="button" disabled={busy} onClick={() => reader.skip(line.key)} className={secondaryClass}>
            Preskoči
          </button>
        </div>
      )}

      {ready && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded bg-white px-2 py-1 font-mono text-[var(--ink,#1c2624)]">{box ? boxText(box) : 'Izdelek brez kode'}</span>
          {box?.lot && line.lot && box.lot !== line.lot && (
            <span className="text-[var(--danger,#b3261e)]">LOT na škatli ni enak kot na dobavnici ({line.lot}) — preverite škatlo.</span>
          )}
          <button type="button" onClick={() => reader.clearBox(line.key)} className="text-[var(--accent,#2e6e62)] hover:underline">
            Spremeni
          </button>
        </div>
      )}

      {ready && conflict && (
        <div className="flex flex-col gap-1.5 rounded-lg bg-white p-2 text-sm text-[#6b4a00]">
          Koda na škatli pripada artiklu »{conflict.name}«, ki ima pri tem dobavitelju že drugo številko. Je MatNr {line.supplierCode} res ta artikel?
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void run(() => reader.pickArticle(line.key, conflict, true))} className={secondaryClass}>
              Da, to je {conflict.name}
            </button>
            <button type="button" onClick={() => reader.clearBox(line.key)} className={secondaryClass}>
              Ne — skeniram drugo škatlo
            </button>
          </div>
        </div>
      )}

      {ready && !conflict && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && text.trim() && !busy) {
                  e.preventDefault();
                  void create();
                }
              }}
              placeholder="Naziv novega artikla …"
              aria-label={`Naziv artikla ${line.supplierCode}`}
              className={`${inputClass} min-w-[200px] flex-1`}
              autoFocus
            />
            <button type="button" disabled={busy || !text.trim()} onClick={() => void create()} className={primaryClass}>
              Dodaj artikel
            </button>
            <button type="button" disabled={busy} onClick={() => reader.skip(line.key)} className={secondaryClass}>
              Preskoči
            </button>
          </div>
          {canPackages && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ink-soft,#45524f)]">
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={packages} onChange={() => setPackages(true)} />
                Vodi po paketih (LOT, rok{reader.mdrEnabled ? ', MDR' : ''})
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={!packages} onChange={() => setPackages(false)} />
                Po količini
              </label>
              {packages && reader.mdrEnabled && (
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={trackMdr} onChange={(e) => setTrackMdr(e.target.checked)} />
                  Sledi podatkom MDR (beleži se pri pacientu)
                </label>
              )}
            </div>
          )}
          {matches.length > 0 && (
            <div className="flex flex-col">
              <span className="text-xs text-[var(--muted,#6f7c79)]">Ali je to artikel, ki ga že imate? (koda se doda k njemu)</span>
              {matches.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => reader.pickArticle(line.key, a), a)}
                  className="rounded px-2 py-1 text-left text-sm text-[var(--ink,#1c2624)] hover:bg-white active:bg-white"
                >
                  {a.name}
                  {a.sku && <span className="text-xs text-[var(--muted,#6f7c79)]"> · {a.sku}</span>}
                  <span className="text-xs text-[var(--accent,#2e6e62)]"> — to je ta</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {confirm && (
        <div className="flex flex-col gap-1.5 rounded-lg bg-white p-2 text-sm text-[#6b4a00]">
          {confirm.text}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void run(() => reader.pickArticle(line.key, confirm.article, true))} className={secondaryClass}>
              Da, to je {confirm.article.name}
            </button>
            <button type="button" onClick={() => setConfirm(null)} className={secondaryClass}>
              Ne
            </button>
          </div>
        </div>
      )}
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
    </li>
  );
}

/** A delivery note number typed by hand that is already on another receipt
 *  (Gregor 2026-12-08: same safety fuse as for a scanned note) — checked when
 *  the user leaves the "Št. dobavnice" field. */
export interface TypedNumberDuplicate {
  number: string;
  receipts: ReceiptWithDeliveryNote[];
}

export function useDeliveryNoteNumberCheck(context: { issuerId: string; supplierId: string | null; documentId: string | null }) {
  const ctx = useRef(context);
  ctx.current = context;
  const [duplicates, setDuplicates] = useState<TypedNumberDuplicate[]>([]);
  /** The field's value last checked — leaving it unchanged doesn't ask again. */
  const lastChecked = useRef<string | null>(null);
  const run = useRef(0);

  async function check(value: string) {
    const trimmed = value.trim();
    const key = `${ctx.current.supplierId ?? ''}|${trimmed}`;
    if (key === lastChecked.current) return;
    lastChecked.current = key;
    const numbers = [...new Set(trimmed.split(/[,\s]+/).filter(Boolean))];
    const id = ++run.current;
    const found: TypedNumberDuplicate[] = [];
    for (const number of numbers) {
      const c = ctx.current;
      const r = await findReceiptsWithDeliveryNote(c.issuerId, c.supplierId, number, c.documentId);
      if (r.receipts.length) found.push({ number, receipts: r.receipts });
    }
    if (id === run.current) setDuplicates(found);
  }

  return {
    check,
    duplicates,
    dismiss: () => setDuplicates([]),
    /** The field's value without the duplicate numbers. */
    withoutDuplicates: (value: string) => {
      const drop = new Set(duplicates.map((d) => d.number));
      const kept = value.split(/[,\s]+/).filter((n) => n && !drop.has(n)).join(', ');
      lastChecked.current = `${ctx.current.supplierId ?? ''}|${kept}`;
      setDuplicates([]);
      return kept;
    },
  };
}

export type DeliveryNoteNumberCheck = ReturnType<typeof useDeliveryNoteNumberCheck>;

/** The red warning under "Št. dobavnice" for a number already received. */
export function TypedNumberWarning({
  check,
  onRemove,
  primaryClass,
  secondaryClass,
}: {
  check: DeliveryNoteNumberCheck;
  /** "Odstrani številko": clear the duplicate numbers from the field. */
  onRemove: () => void;
  primaryClass: string;
  secondaryClass: string;
}) {
  if (!check.duplicates.length) return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border-2 border-[#c0392b] bg-[#fdf0ee] p-3">
      {check.duplicates.map((d) => (
        <div key={d.number}>
          <div className="text-sm font-semibold text-[#9b2c20]">⚠ Dobavnica {d.number} je že prevzeta</div>
          <ul className="list-disc pl-5 text-xs text-[var(--ink,#1c2624)]">
            {d.receipts.map((r) => (
              <li key={r.id}>
                {r.status === 'posted' ? `potrjen prevzem ${r.number ?? ''}` : 'osnutek prevzema'} z dne {dateSl(r.docDate)}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="text-xs text-[var(--ink-soft,#45524f)]">
        Preverite, da istega blaga ne prevzemate dvakrat. Številko pustite le, če gre res za novo dostavo z isto številko.
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={onRemove} className={`${primaryClass} flex-1`}>
          Odstrani številko
        </button>
        <button type="button" onClick={check.dismiss} className={secondaryClass}>
          Pustim
        </button>
      </div>
    </div>
  );
}
