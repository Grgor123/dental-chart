import { useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type RefObject } from 'react';
import { servicesWord, usePriceList, type Service, type ServiceCategory, type ServiceFields } from '../../hooks/usePriceList';
import { useZzzsCatalogue, useZzzsSetting, type ZzzsEntry } from '../../hooks/useZzzs';
import { issuerLabel, useIssuers, type Issuer } from '../../hooks/useIssuers';
import {
  CHART_LINK_CHOICES,
  chartLinkLabel,
  chartLinkValue,
  effectiveChartLink,
  parseChartLinkValue,
  type ChartLinkChoice,
  type EffectiveChartLink,
} from '../../lib/chartBilling';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ZzzsPickerDialog } from './ZzzsPickerDialog';
import { PriceListImportDialog } from './PriceListImportDialog';
import { DEFAULT_UNIT } from '../../../supabase/functions/_shared/invoice/render';

// Nastavitve → Cenik — a single editable table, spreadsheet-style: every
// field is edited directly in its cell (no popup for adding or editing),
// per Gregor's explicit request. Editing a cell saves on blur/Enter; the
// last row is a permanent "+" row — fill in a name and price and it becomes
// a real service, and a fresh blank row appears below it. Services are
// archived, never deleted (invoices will reference them later).
//
// Categories (supabase/migrations/020_add_price_list.sql — every practice
// starts with a starter set) are managed in a slim strip above the table,
// not a filtering sidebar — there used to be one, removed per Gregor's
// explicit request ("why are these categories needed at the left side").
//
// ZZZS šifrant (migration 033): the "Uporabljaj šifrant ZZZS" switch (off by
// default) adds a ZZZS column and "+ Iz šifranta ZZZS"; "Uvozi cenik" loads a
// practice's own list from CSV/Excel either way. The "Iz karte" column sets
// which chart mark a service is billed for (see lib/chartBilling.ts) — with
// the switch on, services with a known ZZZS code are linked automatically.
//
// Several issuers (migrations 065–066): pills on top — "Vsi izdajatelji"
// lists everything with an Izdajatelj column; one issuer lists only its items
// and is where its import, ZZZS šifrant (switched on per issuer — it's for
// dental services) and new items go.

const VAT_PRESETS = [0, 5, 9.5, 22];

const INPUT_CLASS =
  'w-full min-w-0 rounded border border-transparent bg-transparent px-2 py-1.5 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--line,#ccd6d4)] focus:border-[var(--accent,#2e6e62)] focus:bg-[var(--surface,#fff)] focus:outline-none';

function formatVat(rate: number): string {
  return rate === 0 ? 'oproščeno' : `${String(rate).replace('.', ',')} %`;
}

// Accepts "12,50", "12.5" or "1 200,00"; rounds to cents. Null = not a valid,
// non-negative price.
function parsePrice(text: string): number | null {
  const normalized = text.replace(/\s/g, '').replace(',', '.');
  if (normalized === '') return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100) / 100;
}

function priceText(value: number): string {
  return String(value).replace('.', ',');
}

export function PriceListSection() {
  const {
    categories,
    services,
    loading,
    error,
    createCategory,
    renameCategory,
    deleteCategory,
    createService,
    updateService,
    setServiceActive,
    links,
    setServiceLink,
    addZzzsServices,
    importServices,
  } = usePriceList();
  const zzzs = useZzzsSetting();
  // Several issuers (migration 065): a view per issuer, or all of them.
  const issuersHook = useIssuers();
  const multiView = issuersHook.active.length > 1;
  const [view, setView] = useState<string>('all');
  const viewIssuer = multiView
    ? view === 'all'
      ? null
      : (issuersHook.issuers.find((i) => i.id === view) ?? null)
    : issuersHook.defaultIssuer;
  const defaultIssuerId = issuersHook.defaultIssuer?.id ?? null;
  // The issuer column only in the "all issuers" view.
  const issuerOptions = multiView && !viewIssuer ? issuersHook.active : null;
  const newRowNameRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [categoryMessage, setCategoryMessage] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'zzzs' | 'import' | null>(null);
  const [zzzsMessage, setZzzsMessage] = useState<string | null>(null);
  // The catalogue is needed for the ZZZS column/picker, and to check ZZZS
  // codes in an imported file.
  // ZZZS tools/column: the viewed issuer's own switch (none in the "all" view);
  // chart links keep following the practice-wide flag ("any issuer").
  const zzzsOn = viewIssuer ? viewIssuer.useZzzs : multiView ? false : zzzs.enabled;
  const catalogue = useZzzsCatalogue(zzzsOn || dialog === 'import');
  const viewServices = useMemo(
    () => (viewIssuer ? services.filter((s) => (s.issuerId ?? defaultIssuerId) === viewIssuer.id) : services),
    [services, viewIssuer, defaultIssuerId]
  );
  const usedZzzsCodes = useMemo(() => new Set(viewServices.map((s) => s.zzzsCode).filter((c): c is string => !!c)), [viewServices]);
  const needsPrice = viewServices.filter((s) => s.isActive && s.zzzsCode && s.priceEur === 0).length;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return viewServices.filter((s) => {
      if (!showArchived && !s.isActive) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || (s.code ?? '').toLowerCase().includes(q);
    });
  }, [viewServices, query, showArchived]);

  async function setZzzsFor(on: boolean) {
    const result = viewIssuer ? await issuersHook.setUseZzzs(viewIssuer.id, on) : await zzzs.setZzzsEnabled(on);
    setZzzsMessage(result.error ?? null);
    if (viewIssuer) await zzzs.reload();
  }

  function focusNewRow() {
    newRowNameRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    newRowNameRef.current?.focus();
  }

  if (loading || zzzs.loading) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>;
  if (error) return <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>;

  return (
    <div className="flex flex-col gap-4">
      {multiView && (
        <div className="flex flex-wrap gap-2">
          {[{ id: 'all', label: 'Vsi izdajatelji' }, ...issuersHook.active.map((i) => ({ id: i.id, label: issuerLabel(i) }))].map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => {
                setView(v.id);
                setDialog(null);
              }}
              className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
                view === v.id
                  ? 'bg-[var(--accent,#2e6e62)] text-white'
                  : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>
      )}
      {(viewIssuer || !multiView) && (
      <div className="flex flex-col gap-1">
        <label className="flex w-fit cursor-pointer items-center gap-3 text-sm font-medium text-[var(--ink,#1c2624)]">
          <input
            type="checkbox"
            role="switch"
            className="peer sr-only"
            checked={zzzsOn}
            onChange={(e) => void setZzzsFor(e.target.checked)}
          />
          <span
            aria-hidden
            className={`relative h-5 w-9 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent,#2e6e62)] ${
              zzzsOn ? 'bg-[var(--accent,#2e6e62)]' : 'bg-[#c8d1d9]'
            }`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-[left] ${zzzsOn ? 'left-[18px]' : 'left-0.5'}`}
            />
          </span>
          Uporabljaj šifrant ZZZS{multiView && viewIssuer ? ` za izdajatelja »${issuerLabel(viewIssuer)}«` : ''}
        </label>
        <p className="text-xs text-[var(--muted,#6f7c79)]">
          {zzzsOn
            ? 'Storitve lahko dodajate iz uradnega šifranta zobozdravstvenih storitev ZZZS; storitve z znano šifro se samodejno povežejo z zobno karto. Lastne storitve ostanejo mogoče.'
            : 'Cenik uporablja vaše lastne šifre. Vklopite, če želite storitve dodajati iz uradnega šifranta ZZZS — izklop ničesar ne izbriše.'}
        </p>
        {(zzzsMessage || zzzs.error) && <p className="text-xs text-[var(--danger,#b3261e)]">{zzzsMessage ?? zzzs.error}</p>}
      </div>
      )}

      <CategoryStrip
        categories={categories}
        message={categoryMessage}
        onCreate={createCategory}
        onRename={renameCategory}
        onDelete={async (id) => {
          const result = await deleteCategory(id);
          setCategoryMessage(result.error ?? null);
        }}
      />

      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Iskanje po nazivu ali šifri …"
          className="min-w-[200px] flex-1 rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)]"
        />
        <label className="flex items-center gap-2 text-sm text-[var(--ink,#1c2624)]">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Prikaži arhivirane
        </label>
        <button
          type="button"
          onClick={focusNewRow}
          className="rounded bg-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-medium text-white hover:opacity-90"
        >
          + Nova postavka
        </button>
        {zzzsOn && (
          <button
            type="button"
            onClick={() => setDialog('zzzs')}
            className="rounded border border-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1]"
          >
            + Iz šifranta ZZZS
          </button>
        )}
        {(viewIssuer || !multiView) && (
          <button
            type="button"
            onClick={() => setDialog('import')}
            className="rounded border border-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1]"
          >
            Uvozi cenik (CSV / Excel)
          </button>
        )}
        {multiView && !viewIssuer && (
          <span className="text-xs text-[var(--muted,#6f7c79)]">Za uvoz cenika in šifrant ZZZS izberite izdajatelja zgoraj.</span>
        )}
      </div>
      {needsPrice > 0 && (
        <p className="rounded border border-[#EF9F27] bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
          {needsPrice} {servicesWord(needsPrice)} iz šifranta ZZZS še brez cene — vpišite jo v označenih vrsticah.
        </p>
      )}

      <div className="overflow-x-auto rounded border border-[var(--line,#ccd6d4)]">
        <table className="w-full text-left text-sm">
          <thead className="bg-[#f7faf9] text-xs uppercase text-[var(--ink-soft,#45524f)]">
            <tr>
              <th className="px-2 py-2 font-semibold">Šifra</th>
              {zzzsOn && <th className="px-2 py-2 font-semibold">ZZZS</th>}
              <th className="px-2 py-2 font-semibold">Naziv</th>
              <th className="px-2 py-2 font-semibold">Kategorija</th>
              {issuerOptions && <th className="px-2 py-2 font-semibold">Izdajatelj</th>}
              <th className="px-2 py-2 text-right font-semibold">Cena</th>
              <th className="px-2 py-2 font-semibold" title="Enota mere na računu">EM</th>
              <th className="px-2 py-2 font-semibold">DDV</th>
              <th className="px-2 py-2 font-semibold" title="Katera oznaka na zobni karti doda to storitev na račun">
                Iz karte
              </th>
              <th className="px-2 py-2 font-semibold"></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((s) => (
              <ServiceRow
                key={s.id}
                service={s}
                categories={categories}
                zzzsOn={zzzsOn}
                zzzsEntries={catalogue.entries}
                issuers={issuerOptions}
                link={effectiveChartLink(s.id, s.zzzsCode, links, zzzs.enabled)}
                onSave={(fields) => updateService(s.id, fields)}
                onSetActive={(active) => setServiceActive(s.id, active)}
                onSetLink={(choice) => setServiceLink(s.id, choice, zzzs.enabled)}
              />
            ))}
            {visible.length === 0 && viewServices.length > 0 && (
              <tr>
                <td colSpan={(zzzsOn ? 9 : 8) + (issuerOptions ? 1 : 0)} className="px-3 py-4 text-center text-[var(--muted,#6f7c79)]">
                  Ni storitev za ta iskalni niz.
                </td>
              </tr>
            )}
            <NewServiceRow
              categories={categories}
              zzzsOn={zzzsOn}
              issuers={issuerOptions}
              defaultIssuerId={viewIssuer?.id ?? defaultIssuerId}
              nameRef={newRowNameRef}
              onCreate={createService}
            />
          </tbody>
        </table>
      </div>

      {dialog === 'zzzs' && (
        <ZzzsPickerDialog
          entries={catalogue.entries}
          loading={catalogue.loading}
          error={catalogue.error}
          usedCodes={usedZzzsCodes}
          categories={categories}
          onAdd={(items, categoryId) => addZzzsServices(items, categoryId, viewIssuer?.id ?? null)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'import' && (
        <PriceListImportDialog
          services={viewServices}
          otherServices={viewIssuer ? services.filter((s) => (s.issuerId ?? defaultIssuerId) !== viewIssuer.id) : []}
          zzzsEntries={catalogue.entries}
          zzzsLoading={catalogue.loading}
          onImport={(rows) => importServices(rows, viewIssuer?.id ?? null)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

interface CategoryStripProps {
  categories: ServiceCategory[];
  message: string | null;
  onCreate: (name: string) => Promise<{ error?: string }>;
  onRename: (id: string, name: string) => Promise<{ error?: string }>;
  onDelete: (id: string) => void;
}

// A slim management strip, not a filter — chips here don't affect the table
// below at all, they only exist so a category can be renamed or removed.
function CategoryStrip({ categories, message, onCreate, onRename, onDelete }: CategoryStripProps) {
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  // The category awaiting a "really delete?" confirmation — the ✕ only opens
  // the dialog, nothing is deleted until "Da" is clicked.
  const [pendingDelete, setPendingDelete] = useState<ServiceCategory | null>(null);

  async function handleAdd() {
    if (!newName.trim()) return;
    const result = await onCreate(newName);
    setLocalError(result.error ?? null);
    if (!result.error) setNewName('');
  }

  async function handleRename(id: string) {
    const result = await onRename(id, renameValue);
    setLocalError(result.error ?? null);
    if (!result.error) setRenamingId(null);
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-[var(--ink-soft,#45524f)]">Kategorije</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {categories.map((c) =>
          renamingId === c.id ? (
            <input
              key={c.id}
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={() => handleRename(c.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setRenamingId(null);
              }}
              className="rounded-full border border-[var(--accent,#2e6e62)] px-2.5 py-1 text-xs text-[var(--ink,#1c2624)] outline-none"
            />
          ) : (
            <span
              key={c.id}
              className="flex items-center gap-1 rounded-full border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] pl-2.5 pr-1.5 py-1 text-xs text-[var(--ink,#1c2624)]"
            >
              <button
                type="button"
                onClick={() => {
                  setRenamingId(c.id);
                  setRenameValue(c.name);
                  setLocalError(null);
                }}
                title="Preimenuj"
              >
                {c.name}
              </button>
              <button
                type="button"
                onClick={() => setPendingDelete(c)}
                title="Izbriši kategorijo"
                className="flex h-4 w-4 items-center justify-center rounded-full text-[var(--muted,#6f7c79)] hover:bg-[#fdecea] hover:text-[var(--danger,#b3261e)]"
              >
                ✕
              </button>
            </span>
          ),
        )}
        <span className="flex items-center gap-1">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onBlur={handleAdd}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            placeholder="+ Nova kategorija"
            className="w-32 rounded-full border border-dashed border-[var(--line,#ccd6d4)] px-2.5 py-1 text-xs text-[var(--ink,#1c2624)] outline-none focus:border-[var(--accent,#2e6e62)]"
          />
        </span>
      </div>
      {(message || localError) && <p className="text-xs text-[var(--danger,#b3261e)]">{message ?? localError}</p>}
      {pendingDelete && (
        <ConfirmDialog
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            onDelete(pendingDelete.id);
            setPendingDelete(null);
          }}
        >
          Ali res želite izbrisati kategorijo <strong>{pendingDelete.name}</strong>?
        </ConfirmDialog>
      )}
    </div>
  );
}

interface ServiceRowProps {
  service: Service;
  categories: ServiceCategory[];
  zzzsOn: boolean;
  zzzsEntries: Map<string, ZzzsEntry>;
  /** Several issuers: the issuer column's choices; null = column hidden. */
  issuers: Issuer[] | null;
  link: EffectiveChartLink | null;
  onSave: (fields: ServiceFields) => Promise<{ error?: string }>;
  onSetActive: (active: boolean) => Promise<{ error?: string }>;
  onSetLink: (choice: ChartLinkChoice | null) => Promise<{ error?: string }>;
}

// Every field commits independently on blur (text) or immediately on change
// (selects), compared against the last-saved snapshot so an unchanged field
// tabbed past never fires a write. Local state is seeded once from the
// service and never re-synced from props — after a successful save the
// service prop settles back to exactly this state anyway, and re-syncing
// would fight whatever the person is mid-typing in another field.
function ServiceRow({ service, categories, zzzsOn, zzzsEntries, issuers, link, onSave, onSetActive, onSetLink }: ServiceRowProps) {
  const [name, setName] = useState(service.name);
  const [code, setCode] = useState(service.code ?? '');
  const [zzzsCode, setZzzsCode] = useState(service.zzzsCode ?? '');
  const [categoryId, setCategoryId] = useState(service.categoryId ?? '');
  const [issuerId, setIssuerId] = useState(service.issuerId ?? '');
  const [priceStr, setPriceStr] = useState(priceText(service.priceEur));
  const [vatRate, setVatRate] = useState(service.vatRate);
  const [unit, setUnit] = useState(service.unit);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const saved = useRef<ServiceFields>({
    name: service.name,
    code: service.code ?? '',
    categoryId: service.categoryId,
    description: service.description ?? '',
    priceEur: service.priceEur,
    vatRate: service.vatRate,
    unit: service.unit,
    zzzsCode: service.zzzsCode ?? '',
    issuerId: service.issuerId,
  });

  const vatOptions = VAT_PRESETS.includes(vatRate) ? VAT_PRESETS : [...VAT_PRESETS, vatRate].sort((a, b) => a - b);

  // The row as it will be once every started save is done, and the saves
  // themselves, one after another. A second edit used to start from
  // saved.current while the first save was still running, and sent the
  // first field's OLD value back (code review 2026-12-08).
  const latest = useRef<ServiceFields>(saved.current);
  const queue = useRef<Promise<void>>(Promise.resolve());

  function commit(next: Partial<ServiceFields>): Promise<void> {
    const base = latest.current;
    const fields: ServiceFields = { ...base, ...next };
    const unchanged =
      fields.name === base.name &&
      fields.code === base.code &&
      fields.categoryId === base.categoryId &&
      fields.priceEur === base.priceEur &&
      fields.vatRate === base.vatRate &&
      fields.unit === base.unit &&
      fields.zzzsCode === base.zzzsCode &&
      fields.issuerId === base.issuerId;
    if (unchanged) return queue.current;
    latest.current = fields;
    queue.current = queue.current.then(async () => {
      setBusy(true);
      const result = await onSave(fields);
      setBusy(false);
      if (result.error) {
        setError(result.error);
        latest.current = saved.current; // back to what is stored
        return;
      }
      setError(null);
      saved.current = fields;
    });
    return queue.current;
  }

  function handleNameBlur() {
    if (!name.trim()) {
      setName(latest.current.name); // never allow an empty name
      return;
    }
    commit({ name: name.trim() });
  }

  function handlePriceBlur() {
    const parsed = parsePrice(priceStr);
    if (parsed === null) {
      setError('Neveljavna cena.');
      setPriceStr(priceText(latest.current.priceEur));
      return;
    }
    setPriceStr(priceText(parsed));
    commit({ priceEur: parsed });
  }

  function handleUnitBlur() {
    if (!unit.trim()) {
      setUnit(latest.current.unit); // a line always has a unit
      return;
    }
    setUnit(unit.trim());
    commit({ unit: unit.trim() });
  }

  function handleZzzsBlur() {
    const next = zzzsCode.trim();
    // Only a code from the catalogue (checked once it's loaded).
    if (next && zzzsEntries.size > 0 && !zzzsEntries.has(next)) {
      setError(`Šifre ${next} ni v šifrantu ZZZS.`);
      setZzzsCode(latest.current.zzzsCode);
      return;
    }
    setZzzsCode(next);
    commit({ zzzsCode: next });
  }

  async function handleLinkChange(value: string) {
    setBusy(true);
    const result = await onSetLink(parseChartLinkValue(value));
    setBusy(false);
    setError(result.error ?? null);
  }

  function blurOnEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') e.currentTarget.blur();
  }

  // A service added from the ZZZS catalogue starts at 0 € until priced.
  const needsPrice = service.isActive && !!service.zzzsCode && service.priceEur === 0;
  const zzzsEntry = service.zzzsCode ? zzzsEntries.get(service.zzzsCode) : undefined;
  const zzzsWithdrawn = !!service.zzzsCode && zzzsEntries.size > 0 && !zzzsEntry;

  return (
    <tr
      className={`border-t border-[var(--line,#ccd6d4)] ${service.isActive ? '' : 'opacity-60'} ${needsPrice ? 'bg-[#fff6e5]' : ''}`}
    >
      <td className="p-0.5">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onBlur={() => commit({ code })}
          onKeyDown={blurOnEnter}
          className={INPUT_CLASS}
        />
      </td>
      {zzzsOn && (
        <td className="p-0.5">
          <span className="flex items-center gap-1">
            <input
              value={zzzsCode}
              onChange={(e) => setZzzsCode(e.target.value)}
              onBlur={handleZzzsBlur}
              onKeyDown={blurOnEnter}
              title={zzzsEntry ? `ZZZS: ${zzzsEntry.shortName}` : 'Šifra iz šifranta ZZZS (neobvezno)'}
              className={INPUT_CLASS + ' w-20 font-mono text-xs'}
            />
            {zzzsWithdrawn && (
              <span className="text-xs text-[#b36b00]" title="Šifra ni več veljavna v trenutnem šifrantu ZZZS.">
                ⚠
              </span>
            )}
          </span>
        </td>
      )}
      <td className="p-0.5">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={handleNameBlur}
          onKeyDown={blurOnEnter}
          className={INPUT_CLASS}
        />
      </td>
      <td className="p-0.5">
        <select
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value);
            commit({ categoryId: e.target.value || null });
          }}
          className={INPUT_CLASS}
        >
          <option value="">Brez kategorije</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </td>
      {issuers && (
        <td className="p-0.5">
          <select
            value={issuerId}
            onChange={(e) => {
              setIssuerId(e.target.value);
              commit({ issuerId: e.target.value || null });
            }}
            className={INPUT_CLASS}
          >
            {issuers.map((i) => (
              <option key={i.id} value={i.id}>
                {issuerLabel(i)}
              </option>
            ))}
            {issuerId && !issuers.some((i) => i.id === issuerId) && <option value={issuerId}>(arhiviran izdajatelj)</option>}
          </select>
        </td>
      )}
      <td className="p-0.5">
        <input
          value={priceStr}
          onChange={(e) => setPriceStr(e.target.value)}
          onBlur={handlePriceBlur}
          onKeyDown={blurOnEnter}
          inputMode="decimal"
          title={needsPrice ? 'Vnesite ceno storitve.' : undefined}
          className={INPUT_CLASS + ' text-right' + (needsPrice ? ' border-[#EF9F27] font-semibold' : '')}
        />
      </td>
      <td className="p-0.5">
        <input
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
          onBlur={handleUnitBlur}
          onKeyDown={blurOnEnter}
          maxLength={12}
          className={INPUT_CLASS + ' w-16'}
        />
      </td>
      <td className="p-0.5">
        <select
          value={vatRate}
          onChange={(e) => {
            const next = Number(e.target.value);
            setVatRate(next);
            commit({ vatRate: next });
          }}
          className={INPUT_CLASS}
        >
          {vatOptions.map((rate) => (
            <option key={rate} value={rate}>
              {formatVat(rate)}
            </option>
          ))}
        </select>
      </td>
      <td className="p-0.5">
        <select
          value={chartLinkValue(link)}
          onChange={(e) => handleLinkChange(e.target.value)}
          title={link?.automatic ? 'Povezano samodejno iz šifre ZZZS — lahko spremenite.' : undefined}
          className={INPUT_CLASS + (link ? (link.automatic ? ' italic' : '') : ' text-[var(--muted,#6f7c79)]')}
        >
          <option value="">—</option>
          {CHART_LINK_CHOICES.map((c) => (
            <option key={chartLinkValue(c)} value={chartLinkValue(c)}>
              {chartLinkLabel(c)}
            </option>
          ))}
        </select>
      </td>
      <td className="whitespace-nowrap p-0.5 pr-2 text-right">
        {error && <span className="mr-2 text-xs text-[var(--danger,#b3261e)]">{error}</span>}
        {busy && <span className="mr-2 text-xs text-[var(--muted,#6f7c79)]">…</span>}
        <button
          type="button"
          // Archiving asks first; restoring is harmless, so it stays one click.
          onClick={() => (service.isActive ? setConfirmingArchive(true) : onSetActive(true))}
          className="text-xs font-medium text-[var(--ink-soft,#45524f)] hover:text-[var(--accent,#2e6e62)]"
        >
          {service.isActive ? 'Arhiviraj' : 'Obnovi'}
        </button>
        {confirmingArchive && (
          <ConfirmDialog
            onCancel={() => setConfirmingArchive(false)}
            onConfirm={() => {
              onSetActive(false);
              setConfirmingArchive(false);
            }}
          >
            Ali res želite arhivirati storitev <strong>{service.name}</strong>?
          </ConfirmDialog>
        )}
      </td>
    </tr>
  );
}

interface NewServiceRowProps {
  categories: ServiceCategory[];
  zzzsOn: boolean;
  issuers: Issuer[] | null;
  defaultIssuerId: string | null;
  /** "+ Nova postavka" focuses the name field. */
  nameRef: RefObject<HTMLInputElement | null>;
  onCreate: (fields: ServiceFields) => Promise<{ error?: string }>;
}

// The permanent last row — a "+" marker in the first cell, blank fields
// otherwise. Filling in a name and a valid price and leaving the row
// creates the service; the row then clears itself for the next one.
function NewServiceRow({ categories, zzzsOn, issuers, defaultIssuerId, nameRef, onCreate }: NewServiceRowProps) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [categoryId, setCategoryId] = useState('');
  // Stays on the last chosen issuer for the next row (entering several products in a row).
  const [issuerId, setIssuerId] = useState<string | null>(null);
  const [priceStr, setPriceStr] = useState('');
  const [vatRate, setVatRate] = useState(0);
  const [unit, setUnit] = useState(DEFAULT_UNIT);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rowRef = useRef<HTMLTableRowElement>(null);

  function blurOnEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') e.currentTarget.blur();
  }

  // Fires when focus leaves the whole row (not just one field) — so tabbing
  // from Šifra to Naziv doesn't trigger a premature, still-incomplete save.
  async function handleRowBlur(e: FocusEvent<HTMLTableRowElement>) {
    if (rowRef.current?.contains(e.relatedTarget as Node | null)) return;
    if (!name.trim() && !priceStr.trim() && !code.trim()) return; // nothing entered at all
    if (!name.trim()) {
      setError('Vnesite naziv, da dodate storitev.');
      return;
    }
    const price = parsePrice(priceStr);
    if (price === null) {
      setError('Vnesite veljavno ceno, da dodate storitev.');
      return;
    }
    setBusy(true);
    const result = await onCreate({
      name,
      code,
      categoryId: categoryId || null,
      description: '',
      priceEur: price,
      vatRate,
      unit,
      zzzsCode: '',
      issuerId: issuerId ?? defaultIssuerId,
    });
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setError(null);
    setName('');
    setCode('');
    setCategoryId('');
    setPriceStr('');
    setVatRate(0);
    setUnit(DEFAULT_UNIT);
  }

  return (
    <tr ref={rowRef} onBlur={handleRowBlur} className="border-t border-[var(--line,#ccd6d4)]">
      <td className="p-0.5">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={blurOnEnter}
          placeholder="+"
          className={
            INPUT_CLASS + ' text-center text-[var(--muted,#6f7c79)] placeholder:text-[var(--accent,#2e6e62)] placeholder:font-semibold'
          }
        />
      </td>
      {zzzsOn && <td className="p-0.5" />}
      <td className="p-0.5">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={blurOnEnter}
          ref={nameRef}
          placeholder="Nova storitev …"
          className={INPUT_CLASS + ' placeholder:text-[var(--muted,#6f7c79)]'}
        />
      </td>
      <td className="p-0.5">
        <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={INPUT_CLASS}>
          <option value="">Brez kategorije</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </td>
      {issuers && (
        <td className="p-0.5">
          <select value={issuerId ?? defaultIssuerId ?? ''} onChange={(e) => setIssuerId(e.target.value)} className={INPUT_CLASS}>
            {issuers.map((i) => (
              <option key={i.id} value={i.id}>
                {issuerLabel(i)}
              </option>
            ))}
          </select>
        </td>
      )}
      <td className="p-0.5">
        <input
          value={priceStr}
          onChange={(e) => setPriceStr(e.target.value)}
          onKeyDown={blurOnEnter}
          inputMode="decimal"
          placeholder="0,00"
          className={INPUT_CLASS + ' text-right placeholder:text-[var(--muted,#6f7c79)]'}
        />
      </td>
      <td className="p-0.5">
        <input
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
          onKeyDown={blurOnEnter}
          maxLength={12}
          className={INPUT_CLASS + ' w-16'}
        />
      </td>
      <td className="p-0.5">
        <select value={vatRate} onChange={(e) => setVatRate(Number(e.target.value))} className={INPUT_CLASS}>
          {VAT_PRESETS.map((rate) => (
            <option key={rate} value={rate}>
              {formatVat(rate)}
            </option>
          ))}
        </select>
      </td>
      <td className="p-0.5" />
      <td className="whitespace-nowrap p-0.5 pr-2 text-right">
        {busy && <span className="text-xs text-[var(--muted,#6f7c79)]">Dodajam …</span>}
        {error && <span className="text-xs text-[var(--danger,#b3261e)]">{error}</span>}
      </td>
    </tr>
  );
}
