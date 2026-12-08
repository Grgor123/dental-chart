import { useEffect, useMemo, useState } from 'react';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';
import { useMaterialSettings } from '../../hooks/useMaterials';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { downloadText } from '../../lib/spreadsheet';
import {
  addArticleCode,
  articleCodeList,
  toCsv,
  todayLjubljana,
  articleToQuantity,
  removeArticleCode,
  loadAllSupplierArticleCodes,
  removeSupplierArticleCode,
  type SupplierArticleCode,
  decimalText,
  formatNumber,
  parseDecimal,
  scanCodeLabel,
  useArticles,
  type Article,
  type ArticleFields,
  articleKeys,
  codeKey,
} from '../../hooks/useWarehouse';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ArticleImportDialog } from './ArticleImportDialog';
import { CommitInput, FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Artikli (migration 068): the issuer's article catalogue — goods
// for sale and consumables. An article with a UDI code (added by scanning a
// package) is kept in packages with LOT and expiry, and can be tracked for
// MDR; one without is kept by quantity. Edited in place, like Cenik.

const VAT_PRESETS = [0, 5, 9.5, 22];

type Kind = 'all' | 'sale' | 'consumable';

const EMPTY = {
  sku: '',
  name: '',
  unit: 'kos',
  ean: '',
  salePrice: '',
  vatRate: 0,
  forSale: true,
  consumable: false,
};

export function ArticlesTab({ issuer }: { issuer: Issuer }) {
  const hook = useArticles();
  const { practiceId } = usePracticeContext();
  const mdrEnabled = useMaterialSettings().settings.mdrEnabled;
  const [kind, setKind] = useState<Kind>('all');
  const [filter, setFilter] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const [message, setMessage] = useState<{
    text: string;
    error: boolean;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [archiving, setArchiving] = useState<Article | null>(null);
  // An archived article already holds this šifra / EAN: offered for restoring.
  const [restorable, setRestorable] = useState<Article | null>(null);
  // Suppliers' article numbers, remembered from delivery notes (081).
  const [supplierCodes, setSupplierCodes] = useState<SupplierArticleCode[]>([]);
  useEffect(() => {
    let cancelled = false;
    void loadAllSupplierArticleCodes().then((r) => {
      if (!cancelled) setSupplierCodes(r.codes);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const [eanWarning, setEanWarning] = useState<string | null>(null);

  /** Which article already has this code (EAN, extra code, UDI) — the same
   *  code on two articles is refused (Gregor 2026-12-08: say so clearly). */
  function codeTaken(text: string, exceptId: string | null): string | null {
    const cleaned = text.replace(/\s/g, '');
    if (!cleaned) return null;
    const key = codeKey(cleaned);
    const owner = hook.articles.find((a) => a.id !== exceptId && (a.ean === cleaned || (!!key && articleKeys(a).includes(key))));
    if (!owner) return null;
    const where = owner.archived ? ' (arhiviran)' : owner.issuerId !== issuer.id ? ' pri drugem izdajatelju' : '';
    return `Koda ${cleaned} že pripada artiklu »${owner.name}«${where}. Ista koda ne more biti na dveh artiklih — preverite, ali je to isti artikel.`;
  }

  const mine = useMemo(() => hook.articles.filter((a) => a.issuerId === issuer.id), [hook.articles, issuer.id]);
  const q = filter.trim().toLowerCase();
  const shown = mine.filter(
    (a) =>
      (showArchived || !a.archived) &&
      (kind === 'all' || (kind === 'sale' ? a.forSale : a.consumable)) &&
      (!q || `${a.sku ?? ''} ${a.name} ${a.ean ?? ''} ${a.productCode ?? ''} ${a.location ?? ''}`.toLowerCase().includes(q)),
  );

  async function save(id: string, fields: ArticleFields) {
    const r = await hook.update(id, fields);
    setMessage(r.error ? { text: r.error, error: true } : null);
    return r;
  }

  async function savePrice(a: Article, text: string) {
    if (!text.trim()) return save(a.id, { salePrice: null });
    const value = parseDecimal(text);
    if (value === null || value < 0) {
      setMessage({ text: 'Vnesite veljavno ceno, npr. 7,10.', error: true });
      return { error: 'price' };
    }
    return save(a.id, { salePrice: Math.round(value * 100) / 100 });
  }

  async function saveMin(a: Article, text: string) {
    if (!text.trim()) return save(a.id, { minStock: null });
    const value = parseDecimal(text);
    if (value === null || value < 0) {
      setMessage({ text: 'Minimalna zaloga mora biti število.', error: true });
      return { error: 'min' };
    }
    return save(a.id, { minStock: value });
  }

  async function add() {
    const price = draft.salePrice.trim() ? parseDecimal(draft.salePrice) : null;
    if (draft.salePrice.trim() && (price === null || price < 0)) {
      setMessage({ text: 'Vnesite veljavno ceno, npr. 7,10.', error: true });
      return;
    }
    const ean = draft.ean.replace(/\s/g, '');
    const archivedTwin = mine.find(
      (a) => a.archived && ((ean && a.ean === ean) || (draft.sku.trim() && a.sku?.toLowerCase() === draft.sku.trim().toLowerCase())),
    );
    if (archivedTwin) {
      setRestorable(archivedTwin);
      setMessage(null);
      return;
    }
    const taken = ean ? codeTaken(ean, null) : null;
    if (taken) {
      setEanWarning(taken);
      return;
    }
    setRestorable(null);
    const r = await hook.create(issuer.id, {
      sku: draft.sku,
      name: draft.name,
      unit: draft.unit,
      ean: draft.ean.replace(/\s/g, ''),
      salePrice: price === null ? null : Math.round(price * 100) / 100,
      vatRate: draft.vatRate,
      forSale: draft.forSale,
      consumable: draft.consumable,
    });
    if (r.error) setMessage({ text: r.error, error: true });
    else {
      setDraft({
        ...EMPTY,
        forSale: draft.forSale,
        consumable: draft.consumable,
        vatRate: draft.vatRate,
      });
      setEanWarning(null);
      setMessage({ text: `✓ Dodan artikel ${r.article?.name}.`, error: false });
    }
  }


  // Extra codes of an article (another producer's, or the EAN of an article
  // kept in packages — migrations 073, 080) with "+ dodatna koda".
  const extraCodes = (a: Article) => (
    <>
    {/* The suppliers' article numbers from delivery notes (081) — ✕ forgets a wrong pick. */}
    {supplierCodes
      .filter((c) => c.articleId === a.id)
      .map((c) => (
        <span key={c.id} className="flex items-center gap-1 px-1.5 text-[11px] text-[var(--ink-soft,#45524f)]" title="Številka artikla pri dobavitelju (z dobavnice)">
          {c.supplierName} <span className="font-mono">{c.supplierCode}</span>
          <button
            type="button"
            aria-label="Pozabi številko dobavitelja"
            title="Pozabi to številko — naslednja dobavnica jo bo spet vprašala"
            onClick={async () => {
              const r = await removeSupplierArticleCode(c.id);
              if (r.error) setMessage({ text: r.error, error: true });
              else {
                setSupplierCodes((list) => list.filter((x) => x.id !== c.id));
                setMessage({ text: `✓ Številka ${c.supplierCode} ni več povezana z artiklom ${a.name}.`, error: false });
              }
            }}
            className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]"
          >
            ✕
          </button>
        </span>
      ))}
    {/* Other producers' codes for the same article (migration 073). */}
    {a.codes.map((c) => (
      <span key={c.id} className="flex items-center gap-1 px-1.5 font-mono text-[11px] text-[var(--ink-soft,#45524f)]">
        {scanCodeLabel(c.code)}
        <button
          type="button"
          aria-label="Odstrani kodo"
          title="Odstrani to kodo"
          onClick={async () => {
            const r = await removeArticleCode(c.id);
            if (r.error) setMessage({ text: r.error, error: true });
            else hook.reload();
          }}
          className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]"
        >
          ✕
        </button>
      </span>
    ))}
    <CommitInput
      value=""
      ariaLabel="Dodatna koda"
      placeholder="+ dodatna koda"
      className="!py-0 text-xs"
      onCommit={async (t) => {
        if (!t.trim()) return;
        const taken = codeTaken(t, a.id);
        if (taken) {
          setMessage({ text: `⚠ ${taken}`, error: true });
          return { error: taken };
        }
        const r = await addArticleCode(practiceId, a.id, t);
        if (r.error) {
          setMessage({ text: r.error, error: true });
          return { error: r.error };
        }
        setMessage({ text: `✓ Koda dodana artiklu ${a.name}.`, error: false });
        hook.reload();
        return { error: 'clear' };
      }}
    />
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['all', 'Vsi'],
              ['sale', 'Za prodajo'],
              ['consumable', 'Potrošni material'],
            ] as [Kind, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setKind(key)}
              className={`rounded-full px-3 py-1 text-sm ${
                kind === key
                  ? 'bg-[#C8D1D9] font-semibold text-[var(--ink,#1c2624)]'
                  : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Pokaži arhivirane
          </label>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Išči po šifri, nazivu, EAN …"
            className={`${FIELD_INPUT} w-60`}
          />
          <button type="button" onClick={() => setImporting(true)} className={SECONDARY_BUTTON}>
            Uvozi artikle
          </button>
          <button
            type="button"
            title="Isti stolpci, kot jih bere uvoz — uredite v Excelu in uvozite nazaj"
            onClick={() =>
              downloadText(
                `artikli_${issuerLabel(issuer).replace(/[^\p{L}\d]+/gu, '-')}_${todayLjubljana()}.csv`,
                toCsv([
                  ['sifra', 'naziv', 'enota', 'ean', 'prodajna_cena_z_ddv', 'ddv', 'za_prodajo', 'potrosni', 'min_zaloga', 'lokacija', 'zadnja_nabavna_cena', 'kode', 'arhiviran'],
                  ...mine
                    .filter((a) => showArchived || !a.archived)
                    .map((a) => [
                      a.sku ?? '',
                      a.name,
                      a.unit,
                      a.ean ?? '',
                      a.salePrice,
                      a.vatRate,
                      a.forSale ? 'da' : 'ne',
                      a.consumable ? 'da' : 'ne',
                      a.minStock,
                      a.location ?? '',
                      a.lastPurchasePrice,
                      articleCodeList(a).filter((c) => c !== a.ean).join(', '),
                      a.archived ? 'da' : '',
                    ]),
                ]),
              )
            }
            className={SECONDARY_BUTTON}
          >
            Izvozi (CSV)
          </button>
        </div>
      </div>

      <form
        className="flex flex-wrap items-end gap-2 rounded border border-dashed border-[var(--line,#ccd6d4)] p-3"
        // Enter in a field doesn't save (Gregor: typing a search into Naziv + Enter
        // created an article) — only the "+ Nov artikel" button does.
        onSubmit={(e) => e.preventDefault()}
      >
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Šifra
          <input value={draft.sku} onChange={(e) => setDraft({ ...draft, sku: e.target.value })} className={`${FIELD_INPUT} w-28`} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Naziv
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={`${FIELD_INPUT} w-72`} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Enota
          <input value={draft.unit} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} className={`${FIELD_INPUT} w-16`} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          EAN
          <input
            value={draft.ean}
            onChange={(e) => {
              setDraft({ ...draft, ean: e.target.value });
              setEanWarning(null);
            }}
            onBlur={(e) => setEanWarning(codeTaken(e.target.value, null))}
            className={`${FIELD_INPUT} w-36 ${eanWarning ? '!border-[#c0392b]' : ''}`}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Prodajna cena z DDV
          <input
            value={draft.salePrice}
            onChange={(e) => setDraft({ ...draft, salePrice: e.target.value })}
            placeholder="0,00"
            className={`${FIELD_INPUT} w-24 text-right`}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          DDV
          <select value={draft.vatRate} onChange={(e) => setDraft({ ...draft, vatRate: Number(e.target.value) })} className={FIELD_INPUT}>
            {VAT_PRESETS.map((v) => (
              <option key={v} value={v}>
                {String(v).replace('.', ',')} %
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-1 pb-1 text-xs text-[var(--ink-soft,#45524f)]">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={draft.forSale} onChange={(e) => setDraft({ ...draft, forSale: e.target.checked })} />
            Za prodajo
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={draft.consumable} onChange={(e) => setDraft({ ...draft, consumable: e.target.checked })} />
            Potrošni material
          </label>
        </div>
        <button type="button" disabled={!draft.name.trim()} onClick={() => void add()} className={PRIMARY_BUTTON}>
          + Nov artikel
        </button>
      </form>
      <p className="-mt-2 text-xs text-[var(--muted,#6f7c79)]">
        Material s kodo UDI dodate najlažje tako, da ga skenirate pri prevzemu — artikel se ustvari sam. Izberete, ali se vodi po paketih (LOT,
        rok uporabe, MDR) ali po količini (rokavice, robčki …, porabo vnesete v Zaloga → Odpiši).
      </p>
      {eanWarning && !restorable && (
        <div className="rounded border-2 border-[#c0392b] bg-[#fdf0ee] px-3 py-2 text-sm text-[#9b2c20]">⚠ {eanWarning}</div>
      )}
      {restorable && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-[#d99a00] bg-[#fff6e0] px-3 py-2 text-sm text-[#7a4f00]">
          <span>
            Arhiviran artikel <strong>{restorable.name}</strong> že ima to{' '}
            {restorable.ean && restorable.ean === draft.ean.replace(/\s/g, '') ? 'kodo EAN' : 'šifro'}. Ga obnovim s podatki, ki ste jih vpisali?
          </span>
          <button
            type="button"
            className={PRIMARY_BUTTON}
            onClick={async () => {
              const price = draft.salePrice.trim() ? parseDecimal(draft.salePrice) : null;
              const r = await hook.update(restorable.id, {
                archived: false,
                name: draft.name.trim() || restorable.name,
                sku: draft.sku.trim() || restorable.sku,
                unit: draft.unit,
                ean: draft.ean.replace(/\s/g, '') || restorable.ean,
                salePrice: price === null ? restorable.salePrice : Math.round(price * 100) / 100,
                vatRate: draft.vatRate,
                forSale: draft.forSale,
                consumable: draft.consumable,
              });
              if (r.error) setMessage({ text: r.error, error: true });
              else {
                setMessage({ text: `✓ Artikel ${draft.name.trim() || restorable.name} je obnovljen.`, error: false });
                setDraft({ ...EMPTY, forSale: draft.forSale, consumable: draft.consumable, vatRate: draft.vatRate });
              }
              setRestorable(null);
            }}
          >
            Obnovi artikel
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setRestorable(null)}>
            Prekliči
          </button>
        </div>
      )}
      {message && <Notice error={message.error}>{message.text}</Notice>}
      {hook.error && <Notice error>{hook.error}</Notice>}

      {hook.loading ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
      ) : shown.length === 0 ? (
        <p className="text-sm italic text-[var(--muted,#6f7c79)]">{mine.length ? 'Ni zadetkov.' : 'Ta izdajatelj še nima artiklov.'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1150px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
                <th className="py-1.5 pr-2">Šifra</th>
                <th className="py-1.5 pr-2">Naziv</th>
                <th className="py-1.5 pr-2">Enota</th>
                <th className="py-1.5 pr-2">EAN / UDI-DI</th>
                <th className="py-1.5 pr-2 text-right">Zadnja nab. cena</th>
                <th className="py-1.5 pr-2 text-right">Prodajna z DDV</th>
                <th className="py-1.5 pr-2">DDV</th>
                <th className="py-1.5 pr-2 text-center">Prodaja</th>
                <th className="py-1.5 pr-2 text-center">Potrošni</th>
                {mdrEnabled && <th className="py-1.5 pr-2 text-center">MDR</th>}
                {mdrEnabled && (
                  <th className="py-1.5 pr-2 text-center" title="En paket za enega pacienta (implantat, kostni nadomestek …)">
                    Enkr.
                  </th>
                )}
                <th className="py-1.5 pr-2 text-right">Min. zaloga</th>
                <th className="py-1.5 pr-2">Lokacija</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id} className={`border-b border-[var(--line,#ccd6d4)] ${a.archived ? 'opacity-60' : ''}`}>
                  <td className="w-28 py-0.5 pr-2">
                    <CommitInput value={a.sku ?? ''} ariaLabel="Šifra" onCommit={(t) => save(a.id, { sku: t })} />
                  </td>
                  <td className="min-w-[240px] py-0.5 pr-2 font-medium">
                    <CommitInput value={a.name} ariaLabel="Naziv" onCommit={(t) => (t.trim() ? save(a.id, { name: t }) : { error: 'name' })} />
                  </td>
                  <td className="w-16 py-0.5 pr-2">
                    <CommitInput value={a.unit} ariaLabel="Enota" onCommit={(t) => save(a.id, { unit: t })} />
                  </td>
                  <td className="w-40 py-0.5 pr-2">
                    {a.productCode ? (
                      <>
                        <span className="block px-1.5 font-mono text-xs text-[var(--ink-soft,#45524f)]" title="Koda UDI — vodi se po paketih">
                          {a.productCode}
                        </span>
                        <button
                          type="button"
                          title="Za potrošni material brez sledenja paketom (rokavice, robčki …). Mogoče, dokler artikel nima nobenega paketa."
                          onClick={async () => {
                            const r = await articleToQuantity(a.id);
                            if (r.error) setMessage({ text: r.error, error: true });
                            else {
                              setMessage({ text: `✓ ${a.name} se zdaj vodi po količini.`, error: false });
                              hook.reload();
                            }
                          }}
                          className="px-1.5 text-[10px] text-[var(--accent,#2e6e62)] hover:underline"
                        >
                          → vodi po količini
                        </button>
                        {/* Its EAN / product-only codes: they find the article, the UDI stays for packages (080). */}
                        {extraCodes(a)}
                      </>
                    ) : (
                      <>
                        <CommitInput value={a.ean ?? ''} ariaLabel="EAN" placeholder="EAN" className="!pb-0" onCommit={(t) => {
                            const taken = codeTaken(t, a.id);
                            if (taken) {
                              setMessage({ text: `⚠ ${taken}`, error: true });
                              return Promise.resolve({ error: taken });
                            }
                            return save(a.id, { ean: t.replace(/\s/g, '') });
                          }} />
                        {/* A HIBC / GS1 code the article got when scanned at a receipt (migration 072) — shown
                            like the extra codes, no separate field (Gregor); "+ dodatna koda" below adds any code. */}
                        {a.scanCode && (
                          <span className="flex items-center gap-1 px-1.5 font-mono text-[11px] text-[var(--ink-soft,#45524f)]">
                            {scanCodeLabel(a.scanCode)}
                            <button
                              type="button"
                              aria-label="Odstrani kodo"
                              title="Odstrani to kodo"
                              onClick={() => void save(a.id, { scanCode: null })}
                              className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]"
                            >
                              ✕
                            </button>
                          </span>
                        )}
                        {extraCodes(a)}
                      </>
                    )}
                  </td>
                  <td className="py-0.5 pr-2 text-right tabular-nums text-[var(--ink-soft,#45524f)]">
                    {a.lastPurchasePrice != null ? formatNumber(a.lastPurchasePrice) : '—'}
                  </td>
                  <td className="w-24 py-0.5 pr-2">
                    <CommitInput
                      value={a.salePrice != null ? decimalText(a.salePrice) : ''}
                      align="right"
                      ariaLabel="Prodajna cena z DDV"
                      onCommit={(t) => savePrice(a, t)}
                    />
                  </td>
                  <td className="py-0.5 pr-2">
                    <select
                      value={a.vatRate}
                      aria-label="DDV"
                      onChange={(e) => void save(a.id, { vatRate: Number(e.target.value) })}
                      className="rounded border border-transparent bg-transparent px-1 py-1 text-sm hover:border-[var(--line,#ccd6d4)]"
                    >
                      {[...new Set([...VAT_PRESETS, a.vatRate])].map((v) => (
                        <option key={v} value={v}>
                          {String(v).replace('.', ',')} %
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-0.5 pr-2 text-center">
                    <input
                      type="checkbox"
                      aria-label="Za prodajo"
                      checked={a.forSale}
                      onChange={(e) => void save(a.id, { forSale: e.target.checked })}
                    />
                    {/* Packaged (UDI) articles aren't sold on invoices yet (migration 070). */}
                    {a.forSale && a.productCode && (
                      <span className="block text-[10px] leading-tight text-[#8a5a00]" title="Artikel z UDI kodo se vodi po paketih in se še ne prodaja na računu.">
                        ne na računu
                      </span>
                    )}
                  </td>
                  <td className="py-0.5 pr-2 text-center">
                    <input
                      type="checkbox"
                      aria-label="Potrošni material"
                      checked={a.consumable}
                      onChange={(e) => void save(a.id, { consumable: e.target.checked })}
                    />
                  </td>
                  {mdrEnabled && (
                    <td className="py-0.5 pr-2 text-center">
                      {a.productCode ? (
                        <input
                          type="checkbox"
                          aria-label="Sledi podatkom MDR"
                          checked={a.trackMdr}
                          onChange={(e) => void save(a.id, e.target.checked ? { trackMdr: true } : { trackMdr: false, singleUse: false })}
                        />
                      ) : (
                        <span className="text-[var(--muted,#6f7c79)]" title="Brez kode UDI se MDR ne beleži">
                          —
                        </span>
                      )}
                    </td>
                  )}
                  {mdrEnabled && (
                    <td className="py-0.5 pr-2 text-center">
                      {a.productCode && a.trackMdr ? (
                        <input
                          type="checkbox"
                          aria-label="En paket za enega pacienta"
                          checked={a.singleUse}
                          onChange={(e) => void save(a.id, { singleUse: e.target.checked })}
                        />
                      ) : (
                        <span className="text-[var(--muted,#6f7c79)]">—</span>
                      )}
                    </td>
                  )}
                  <td className="w-24 py-0.5 pr-2">
                    <CommitInput
                      value={a.minStock != null ? decimalText(a.minStock) : ''}
                      align="right"
                      ariaLabel="Minimalna zaloga"
                      onCommit={(t) => saveMin(a, t)}
                    />
                  </td>
                  <td className="w-32 py-0.5 pr-2">
                    <CommitInput value={a.location ?? ''} ariaLabel="Lokacija" onCommit={(t) => save(a.id, { location: t })} />
                  </td>
                  <td className="py-0.5 text-right">
                    {a.archived ? (
                      <button type="button" onClick={() => void save(a.id, { archived: false })} className={`${SECONDARY_BUTTON} text-xs`}>
                        Obnovi
                      </button>
                    ) : (
                      <button type="button" onClick={() => setArchiving(a)} className={`${SECONDARY_BUTTON} text-xs`}>
                        Arhiviraj
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {importing && (
        <ArticleImportDialog
          articles={mine}
          issuerName={issuerLabel(issuer)}
          onImport={(rows) => hook.importRows(issuer.id, rows)}
          onClose={() => setImporting(false)}
        />
      )}
      {archiving && (
        <ConfirmDialog
          confirmLabel="Arhiviraj"
          onCancel={() => setArchiving(null)}
          onConfirm={() => {
            void save(archiving.id, { archived: true });
            setArchiving(null);
          }}
        >
          Arhiviram artikel <strong>{archiving.name}</strong>? Ne bo več ponujen pri novih prevzemih; zaloga in pretekli dokumenti ostanejo.
        </ConfirmDialog>
      )}
    </div>
  );
}
