import { useRef, useState } from 'react';
import {
  isDeliveryNoteCode,
  joinDeliveryNote,
  parseDeliveryNoteCode,
  type DeliveryNote,
  type DeliveryNoteLine,
  type DeliveryNotePart,
  type DeliveryNoteScanState,
  type PendingDeliveryLine,
} from '../../lib/deliveryNoteCode';
import {
  dateSl,
  formatQty,
  loadSupplierArticleCodes,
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

type Tone = 'ok' | 'warn' | 'error';

/** An error, a question to confirm, or {} when done. */
export interface PickResult {
  error?: string;
  confirm?: string;
}

const EMPTY: DeliveryNoteScanState = { done: [], pending: null };

export interface DeliveryNoteContext {
  practiceId: string | null;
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
}

export function useDeliveryNoteReader(context: DeliveryNoteContext, initial?: DeliveryNoteScanState | null) {
  const ctx = useRef(context);
  ctx.current = context;
  const parts = useRef<DeliveryNotePart[]>([]);
  const [scan, setScan] = useState<DeliveryNoteScanState>(initial ?? EMPTY);
  const scanRef = useRef(scan);
  const [busy, setBusy] = useState(false);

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

  async function apply(note: DeliveryNote, supplierId: string) {
    const c = ctx.current;
    const open = scanRef.current.pending;
    if (open?.kind === 'article' && open.supplierId !== supplierId) {
      c.notify('Najprej dokončajte neznane artikle prejšnje dobavnice (drug dobavitelj).', 'warn');
      return;
    }
    setBusy(true);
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
    if (!force) {
      const { codes } = await loadSupplierArticleCodes(pending.supplierId);
      const other = [...codes.entries()].find(([code, id]) => id === article.id && code !== line.supplierCode)?.[0];
      if (other) {
        return {
          confirm: `»${article.name}« ima pri tem dobavitelju že številko ${other} — je ${line.supplierCode} res isti artikel (npr. druga velikost pakiranja)? Sicer dodajte nov artikel.`,
        };
      }
    }
    const r = await saveSupplierArticleCode(c.practiceId, pending.supplierId, line.supplierCode, article.id);
    if (r.error) return { error: r.error };
    const same = pending.lines.filter((l) => l.supplierCode === line.supplierCode);
    for (const l of same) await c.addLine(article, l);
    resolve(same.map((l) => l.key));
    return {};
  }

  /** The unknown line as a new article (kept by quantity). */
  async function createArticle(key: string, name: string): Promise<PickResult> {
    if (scanRef.current.pending?.kind !== 'article') return {};
    const c = ctx.current;
    const r = await c.articlesHook.create(c.issuerId, { name, unit: 'kos', forSale: false, consumable: true, trackMdr: false, singleUse: false });
    if (r.error || !r.article) return { error: r.error ?? 'Artikla ni mogoče shraniti.' };
    return pickArticle(key, r.article, true);
  }

  /** Leaves a line out of the receipt (or drops a note still waiting for its supplier). */
  function skip(key?: string) {
    const pending = scanRef.current.pending;
    if (pending?.kind === 'article' && key) resolve([key]);
    else if (pending?.kind === 'supplier') {
      commit({ ...scanRef.current, pending: null });
    }
  }

  const pending = scan.pending;
  const openCount = pending?.kind === 'article' ? pending.lines.length : pending ? 1 : 0;
  return { handle, restore, pending, openCount, busy, chooseSupplier, pickArticle, createArticle, skip };
}

export type DeliveryNoteReader = ReturnType<typeof useDeliveryNoteReader>;

/** Why a receipt can't be confirmed yet, if the delivery note isn't finished. */
export function deliveryNoteProblem(reader: DeliveryNoteReader): string | null {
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
        Poiščite številko na levi strani dobavnice (MatNr) in vpišite naziv artikla — ali izberite artikel, ki ga že imate. Zapomnim si ga za naslednjič.
        Seznam ostane shranjen v osnutku, zato ga lahko dokončate tudi na računalniku.
      </p>
      <ul className="flex flex-col divide-y divide-[#f0dca8]">
        {pending.lines.map((line) => (
          <PendingLineRow key={line.key} line={line} reader={reader} articles={articles} {...classes} />
        ))}
      </ul>
    </div>
  );
}

function PendingLineRow({ line, reader, articles, inputClass, primaryClass, secondaryClass }: { line: PendingDeliveryLine; reader: DeliveryNoteReader; articles: Article[] } & CardClasses) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ article: Article; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const q = text.trim().toLowerCase();
  const matches = q.length >= 2 ? articles.filter((a) => `${a.sku ?? ''} ${a.name}`.toLowerCase().includes(q)).slice(0, 6) : [];
  const run = async (action: () => Promise<PickResult>, article?: Article) => {
    setBusy(true);
    const r = await action();
    setBusy(false);
    setError(r.error ?? null);
    setConfirm(r.confirm && article ? { article, text: r.confirm } : null);
  };

  return (
    <li className="flex flex-col gap-1.5 py-2">
      <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
        <span>
          MatNr <strong className="font-mono">{line.supplierCode}</strong>
        </span>
        <span className="text-xs text-[var(--ink-soft,#45524f)]">{deliveryLineText(line)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && text.trim() && !busy) {
              e.preventDefault();
              void run(() => reader.createArticle(line.key, text.trim()));
            }
          }}
          placeholder="Naziv artikla …"
          aria-label={`Naziv artikla ${line.supplierCode}`}
          className={`${inputClass} min-w-[200px] flex-1`}
        />
        <button type="button" disabled={busy || !text.trim()} onClick={() => void run(() => reader.createArticle(line.key, text.trim()))} className={primaryClass}>
          Dodaj kot nov artikel
        </button>
        <button type="button" disabled={busy} onClick={() => reader.skip(line.key)} className={secondaryClass}>
          Preskoči
        </button>
      </div>
      {matches.length > 0 && (
        <div className="flex flex-col">
          <span className="text-xs text-[var(--muted,#6f7c79)]">Ali je to artikel, ki ga že imate?</span>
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
