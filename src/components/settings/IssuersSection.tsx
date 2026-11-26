import { useEffect, useState } from 'react';
import { usePracticeContext } from '../../contexts/PracticeContext';
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  issuerLabel,
  sameIssuerDetails,
  useIssuers,
  type Issuer,
  type PaymentMethod,
} from '../../hooks/useIssuers';
import { InvoiceSettingsSection } from './InvoiceSettingsSection';
import { DEFAULT_INVOICE_SETTINGS, type InvoiceSettings } from '../../hooks/useInvoiceSettings';
import { FursPremiseSection } from './FursPremiseSection';
import { ConfirmDialog } from '../ui/ConfirmDialog';

// Nastavitve → Izdajatelji (migration 065): the legal entities the practice
// issues invoices as — e.g. a dental s.p. and a zavod that sells oral-care
// products. One is the default (new invoices and price-list items start with
// it). A practice with a single issuer sees just its details, as before, plus
// "+ Dodaj izdajatelja". Owners edit; everyone else sees the details read-only.

const PILL = 'rounded-full px-3.5 py-1.5 text-sm font-medium';

/** Payment methods + the "no buyer name" switch, saved with the issuer's details. */
type IssuerPayment = { methods: PaymentMethod[]; defaultMethod: PaymentMethod; anonymousBuyer: boolean };

export function IssuersSection() {
  const { role } = usePracticeContext();
  const isOwner = role === 'owner';
  const hook = useIssuers();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState<Issuer | null>(null);
  // Unsaved changes in the open form: switching asks first.
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<{ adding: boolean; id: string | null } | null>(null);

  function switchTo(next: { adding: boolean; id: string | null }, force = false) {
    if (dirty && !force) {
      setPendingSwitch(next);
      return;
    }
    setPendingSwitch(null);
    setDirty(false);
    setAdding(next.adding);
    if (next.id) setSelectedId(next.id);
    setNotice(null);
    setError(null);
  }

  if (hook.loading) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje…</p>;
  if (hook.error) return <p className="text-sm text-[var(--danger,#b3261e)]">{hook.error}</p>;

  const listed = hook.issuers.filter((i) => showArchived || !i.archived);
  const selected = hook.issuers.find((i) => i.id === selectedId) ?? hook.defaultIssuer ?? hook.issuers[0] ?? null;
  const multi = hook.active.length > 1;
  const archivedCount = hook.issuers.filter((i) => i.archived).length;

  async function addIssuer(
    shortName: string,
    details: InvoiceSettings,
    payment: IssuerPayment,
  ): Promise<string | undefined> {
    const result = await hook.create(shortName, details, payment);
    if (result.error) return result.error;
    setError(null);
    setDirty(false);
    setAdding(false);
    if (result.id) setSelectedId(result.id);
    setNotice('✓ Izdajatelj je dodan.');
    return undefined;
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="max-w-[860px] text-sm text-[var(--ink-soft,#45524f)]">
        Izdajatelj je pravna oseba, ki izda račun (npr. zobozdravstvo s.p. ali zavod, ki prodaja izdelke za ustno nego). Vsak ima svoje
        podatke, načine plačila, številčenje računov in postavke v ceniku. Pacienti, koledar in kartoteka so skupni.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {listed.map((i) => (
          <button
            key={i.id}
            type="button"
            onClick={() => {
              if (adding || i.id !== selected?.id) switchTo({ adding: false, id: i.id });
            }}
            className={`${PILL} ${
              !adding && selected?.id === i.id
                ? 'bg-[var(--accent,#2e6e62)] text-white'
                : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
            } ${i.archived ? 'opacity-60' : ''}`}
          >
            {issuerLabel(i)}
            {i.isDefault && multi && <span className="ml-1.5 text-[11px] font-normal opacity-80">(privzeti)</span>}
            {i.archived && <span className="ml-1.5 text-[11px] font-normal">(arhiviran)</span>}
          </button>
        ))}
        {isOwner && !adding && (
          <button
            type="button"
            onClick={() => switchTo({ adding: true, id: null })}
            className={`${PILL} border border-dashed border-[var(--line,#ccd6d4)] text-[var(--accent,#2e6e62)] hover:border-[var(--accent,#2e6e62)]`}
          >
            + Dodaj izdajatelja
          </button>
        )}
        {archivedCount > 0 && (
          <label className="ml-2 flex items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Prikaži arhivirane ({archivedCount})
          </label>
        )}
      </div>

      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}

      {notice && !adding && <p className="text-sm text-[var(--accent,#2e6e62)]">{notice}</p>}

      {adding ? (
        <NewIssuerForm onCreate={addIssuer} onCancel={() => switchTo({ adding: false, id: null }, true)} onDirtyChange={setDirty} />
      ) : !selected ? (
        <p className="text-sm italic text-[var(--muted,#6f7c79)]">
          Izdajatelj še ni vnesen.{isOwner ? ' Dodajte ga z »+ Dodaj izdajatelja«.' : ''}
        </p>
      ) : (
        <EditIssuerForm
          key={selected.id}
          issuer={selected}
          isOwner={isOwner}
          multi={hook.issuers.length > 1}
          onDirtyChange={setDirty}
          onSave={async (shortName, details, payment) => {
            const results = [
              shortName.trim() !== selected.shortName.trim() ? await hook.setShortName(selected.id, shortName) : {},
              await hook.saveDetails(selected.id, details),
              payment.methods.join() !== selected.paymentMethods.join() ||
              payment.defaultMethod !== selected.defaultPaymentMethod ||
              payment.anonymousBuyer !== selected.anonymousBuyer
                ? await hook.setPaymentMethods(selected.id, payment.methods, payment.defaultMethod, payment.anonymousBuyer)
                : {},
            ];
            return results.find((r) => r.error)?.error;
          }}
          onSetDefault={async () => setError((await hook.setDefault(selected.id)).error ?? null)}
          onArchive={() => setConfirmArchive(selected)}
          onRestore={async () => setError((await hook.setArchived(selected.id, false)).error ?? null)}
        />
      )}

      {hook.defaultIssuer && (
        <PrintSettings
          key={`${hook.defaultIssuer.details.defaultPrintFormat}-${hook.defaultIssuer.details.receiptWidthMm}`}
          format={hook.defaultIssuer.details.defaultPrintFormat}
          width={hook.defaultIssuer.details.receiptWidthMm}
          readOnly={!isOwner}
          onSave={hook.savePrint}
        />
      )}

      {pendingSwitch && (
        <ConfirmDialog
          confirmLabel="Zavrzi spremembe"
          onCancel={() => setPendingSwitch(null)}
          onConfirm={() => switchTo(pendingSwitch, true)}
        >
          Spremembe niso shranjene. Jih zavržem?
        </ConfirmDialog>
      )}

      {confirmArchive && (
        <ConfirmDialog
          confirmLabel="Arhiviraj"
          onCancel={() => setConfirmArchive(null)}
          onConfirm={async () => {
            const result = await hook.setArchived(confirmArchive.id, true);
            setConfirmArchive(null);
            setError(result.error ?? null);
          }}
        >
          Arhiviram izdajatelja »{issuerLabel(confirmArchive)}«? Novih računov z njim ne bo mogoče izdati; izdani računi ostanejo.
        </ConfirmDialog>
      )}
    </div>
  );
}

function IssuerHeader({
  issuer,
  isOwner,
  multi,
  name,
  onNameChange,
  onSetDefault,
  onArchive,
  onRestore,
}: {
  issuer: Issuer;
  isOwner: boolean;
  multi: boolean;
  name: string;
  onNameChange: (name: string) => void;
  onSetDefault: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  return (
    <div className="flex max-w-[860px] flex-wrap items-end gap-3 border-b border-[var(--line,#ccd6d4)] pb-4">
      <label className="flex min-w-[240px] flex-1 flex-col gap-1">
        <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Kratko ime (za izbiro v aplikaciji)</span>
        <input
          value={name}
          disabled={!isOwner}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="npr. Zobozdravstvo"
          className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)] disabled:bg-[#f6f8f7]"
        />
      </label>
      {issuer.isDefault
        ? multi && (
            <span className="rounded-full bg-[#e3f1ed] px-3 py-1.5 text-xs font-semibold text-[var(--accent,#2e6e62)]">
              Privzeti izdajatelj — z njim se začnejo novi računi in postavke cenika
            </span>
          )
        : isOwner &&
          (issuer.archived ? (
            <button type="button" onClick={onRestore} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm">
              Obnovi
            </button>
          ) : (
            <>
              <button type="button" onClick={onSetDefault} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm">
                Nastavi kot privzetega
              </button>
              <button
                type="button"
                onClick={onArchive}
                className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--danger,#b3261e)]"
              >
                Arhiviraj
              </button>
            </>
          ))}
    </div>
  );
}

function PaymentMethodsEditor({
  issuer,
  readOnly,
  onSave,
  quiet = false,
  anonymousBuyer,
  onAnonymousBuyerChange,
}: {
  issuer: Pick<Issuer, 'id' | 'paymentMethods' | 'defaultPaymentMethod'>;
  readOnly: boolean;
  /** "Računi brez imena kupca" (migration 070) — shown under the methods. */
  anonymousBuyer?: boolean;
  onAnonymousBuyerChange?: (on: boolean) => void;
  /** A new issuer not saved yet: no "Shranjeno". */
  quiet?: boolean;
  onSave: (methods: PaymentMethod[], def: PaymentMethod) => Promise<{ error?: string }>;
}) {
  const [methods, setMethods] = useState<PaymentMethod[]>(issuer.paymentMethods);
  const [def, setDef] = useState<PaymentMethod>(issuer.defaultPaymentMethod);
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null);

  async function commit(nextMethods: PaymentMethod[], nextDef: PaymentMethod) {
    setMethods(nextMethods);
    setDef(nextDef);
    const result = await onSave(nextMethods, nextDef);
    if (quiet && !result.error) return;
    setStatus(result.error ? { kind: 'error', text: `Ni shranjeno: ${result.error}` } : { kind: 'saved', text: 'Shranjeno.' });
  }

  function toggle(method: PaymentMethod, on: boolean) {
    const next = on ? PAYMENT_METHODS.filter((m) => m === method || methods.includes(m)) : methods.filter((m) => m !== method);
    if (next.length === 0) {
      setStatus({ kind: 'error', text: 'Vsaj en način plačila mora ostati izbran.' });
      return;
    }
    void commit(next, next.includes(def) ? def : next[0]);
  }

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Načini plačila</h3>
      <p className="text-xs text-[var(--muted,#6f7c79)]">
        Na računu tega izdajatelja so na voljo le izbrani načini; privzeti je že izbran. Če je izbran en sam, ga na računu ni treba
        izbirati.
      </p>
      <div className="flex flex-col gap-1.5">
        {PAYMENT_METHODS.map((m) => (
          <div key={m} className="flex items-center gap-4 text-sm text-[var(--ink,#1c2624)]">
            <label className="flex w-44 items-center gap-2">
              <input type="checkbox" disabled={readOnly} checked={methods.includes(m)} onChange={(e) => toggle(m, e.target.checked)} />
              {PAYMENT_METHOD_LABELS[m]}
            </label>
            {methods.includes(m) && methods.length > 1 && (
              <label className="flex items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
                <input
                  type="radio"
                  name={`def-${issuer.id}`}
                  disabled={readOnly}
                  checked={def === m}
                  onChange={() => void commit(methods, m)}
                />
                privzeto
              </label>
            )}
          </div>
        ))}
      </div>
      {status && (
        <p className={`text-xs ${status.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--muted,#6f7c79)]'}`}>
          {status.text}
        </p>
      )}
      {onAnonymousBuyerChange && (
        <label className="mt-2 flex max-w-[760px] items-start gap-2 text-sm text-[var(--ink,#1c2624)]">
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={readOnly}
            checked={!!anonymousBuyer}
            onChange={(e) => onAnonymousBuyerChange(e.target.checked)}
          />
          <span>
            Računi brez imena kupca
            <span className="block text-xs text-[var(--muted,#6f7c79)]">
              Izdani računi tega izdajatelja kot kupca navedejo »Končni kupec« in niso povezani s kartoteko pacienta (npr. zavod, ki
              prodaja izdelke za ustno nego). Kupec z davčno številko (podjetje) ostane naveden.
            </span>
          </span>
        </label>
      )}
    </section>
  );
}

/**
 * A new issuer: the same full form as an existing one, empty, with nothing
 * taken from the existing issuers. Nothing is saved until "Dodaj izdajatelja".
 * The print settings are practice-wide (shown on every issuer once saved), and
 * the FURS premise is registered after saving.
 */
function NewIssuerForm({
  onCreate,
  onCancel,
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void;
  onCreate: (
    shortName: string,
    details: InvoiceSettings,
    payment: IssuerPayment,
  ) => Promise<string | undefined>;
  onCancel: () => void;
}) {
  const [initial] = useState<InvoiceSettings>(() => ({ ...DEFAULT_INVOICE_SETTINGS, vatPayer: false }));
  const [shortName, setShortName] = useState('');
  const [details, setDetails] = useState<InvoiceSettings>(initial);
  const [payment, setPayment] = useState<IssuerPayment>({
    methods: [...PAYMENT_METHODS],
    defaultMethod: 'cash',
    anonymousBuyer: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = !details.legalName.trim() || !details.taxNumber.trim();
  const dirty = !!shortName.trim() || JSON.stringify(details) !== JSON.stringify(initial);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  async function create() {
    if (missing) {
      setError('Naziv izdajatelja in davčna številka sta obvezna.');
      return;
    }
    setBusy(true);
    const err = await onCreate(shortName, details, payment);
    setBusy(false);
    setError(err ?? null);
  }

  return (
    <div className="flex max-w-[900px] flex-col gap-5 rounded-md border border-[var(--line,#ccd6d4)] p-4">
      <div>
        <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Nov izdajatelj</h2>
        <p className="mt-1 text-xs text-[var(--ink-soft,#45524f)]">
          Vpišite podatke nove pravne osebe. Obstoječi izdajatelji in njihovi računi ostanejo nespremenjeni. Nič se ne shrani, dokler ne
          kliknete »Dodaj izdajatelja« na dnu.
        </p>
      </div>
      <div className="flex max-w-[860px] flex-wrap items-end gap-3 border-b border-[var(--line,#ccd6d4)] pb-4">
        <label className="flex min-w-[240px] flex-1 flex-col gap-1">
          <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Kratko ime (za izbiro v aplikaciji)</span>
          <input
            autoFocus
            value={shortName}
            onChange={(e) => setShortName(e.target.value)}
            placeholder="npr. Zobozdravstvo"
            className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)] disabled:bg-[#f6f8f7]"
          />
        </label>
      </div>
      <InvoiceSettingsSection
        settings={initial}
        onChange={setDetails}
        readOnly={false}
        draftMode
        paymentMethods={
          <PaymentMethodsEditor
            issuer={{ id: 'new', paymentMethods: payment.methods, defaultPaymentMethod: payment.defaultMethod }}
            readOnly={false}
            quiet
            onSave={async (methods, defaultMethod) => {
              setPayment({ ...payment, methods, defaultMethod });
              return {};
            }}
            anonymousBuyer={payment.anonymousBuyer}
            onAnonymousBuyerChange={(on) => setPayment({ ...payment, anonymousBuyer: on })}
          />
        }
        furs={
          <p className="rounded border border-[var(--line,#ccd6d4)] bg-[#f6f8f7] px-3 py-2 text-sm text-[var(--ink,#1c2624)]">
            Digitalno potrdilo FURS in poslovni prostor tega izdajatelja dodate, ko ga shranite z »Dodaj izdajatelja«.
          </p>
        }
      />
      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-3 rounded-b-md border-t border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] px-4 py-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => void create()}
          className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? 'Shranjujem …' : 'Dodaj izdajatelja'}
        </button>
        <button type="button" onClick={onCancel} className="rounded border border-[var(--line,#ccd6d4)] px-4 py-2 text-sm">
          Prekliči
        </button>
        {error && <span className="text-sm text-[var(--danger,#b3261e)]">{error}</span>}
      </div>
    </div>
  );
}

/** Tiskanje — practice-wide, the same for every issuer (invoice_settings). */
function PrintSettings({
  format,
  width,
  readOnly,
  onSave,
}: {
  format: 'a4' | 'receipt';
  width: 58 | 80;
  readOnly: boolean;
  onSave: (print: { receiptWidthMm: 58 | 80; defaultPrintFormat: 'a4' | 'receipt' }) => Promise<{ error?: string }>;
}) {
  const [print, setPrint] = useState({ defaultPrintFormat: format, receiptWidthMm: width });
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null);

  async function commit(next: typeof print) {
    setPrint(next);
    const result = await onSave(next);
    setStatus(result.error ? { kind: 'error', text: `Ni shranjeno: ${result.error}` } : { kind: 'saved', text: 'Shranjeno.' });
  }

  const pill = (active: boolean) =>
    `rounded-full px-4 py-1.5 text-sm font-medium ${
      active
        ? 'bg-[var(--accent,#2e6e62)] text-white'
        : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
    }`;

  return (
    <fieldset disabled={readOnly} className="flex max-w-[900px] flex-col gap-3 rounded-md border border-[var(--line,#ccd6d4)] p-4">
      <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">
        Tiskanje <span className="text-sm font-normal text-[var(--muted,#6f7c79)]">— velja za vse izdajatelje</span>
      </h2>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Privzeto tiskanje</span>
        <div className="flex gap-2">
          {(
            [
              ['receipt', 'Blagajniški trak'],
              ['a4', 'A4'],
            ] as const
          ).map(([f, label]) => (
            <button
              key={f}
              type="button"
              onClick={() => void commit({ ...print, defaultPrintFormat: f })}
              className={pill(print.defaultPrintFormat === f)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-xs text-[var(--muted,#6f7c79)]">
          Ta gumb je na računu poudarjen, »Izdaj in natisni« pa natisne v tej obliki. Tiskalnik izberete v oknu za tiskanje — brskalnik si
          zapomni zadnjega.
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Širina blagajniškega traku</span>
        <div className="flex gap-2">
          {([80, 58] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => void commit({ ...print, receiptWidthMm: w })}
              className={pill(print.receiptWidthMm === w)}
            >
              {w} mm
            </button>
          ))}
        </div>
      </div>
      {status && (
        <p className={`text-xs ${status.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--muted,#6f7c79)]'}`}>
          {status.text}
        </p>
      )}
    </fieldset>
  );
}

/**
 * An existing issuer: every change stays on screen until "Shrani podatke"
 * (short name, details and payment methods are saved together).
 */
function EditIssuerForm({
  issuer,
  isOwner,
  multi,
  onDirtyChange,
  onSave,
  onSetDefault,
  onArchive,
  onRestore,
}: {
  issuer: Issuer;
  isOwner: boolean;
  multi: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSave: (
    shortName: string,
    details: InvoiceSettings,
    payment: IssuerPayment,
  ) => Promise<string | undefined>;
  onSetDefault: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  // Bumped by "Zavrzi spremembe" to remount the fields with the saved values.
  const [formKey, setFormKey] = useState(0);
  const [shortName, setShortName] = useState(issuer.shortName);
  const [details, setDetails] = useState<InvoiceSettings>(issuer.details);
  const [payment, setPayment] = useState<IssuerPayment>({
    methods: issuer.paymentMethods,
    defaultMethod: issuer.defaultPaymentMethod,
    anonymousBuyer: issuer.anonymousBuyer,
  });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; text: string } | null>(null);

  const dirty =
    shortName.trim() !== issuer.shortName.trim() ||
    !sameIssuerDetails(details, issuer.details) ||
    payment.methods.join() !== issuer.paymentMethods.join() ||
    payment.defaultMethod !== issuer.defaultPaymentMethod ||
    payment.anonymousBuyer !== issuer.anonymousBuyer;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  // Closing or reloading the tab with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function save() {
    if (!details.legalName.trim() || !details.taxNumber.trim()) {
      setStatus({ kind: 'error', text: 'Naziv izdajatelja in davčna številka sta obvezna.' });
      return;
    }
    setBusy(true);
    const error = await onSave(shortName, details, payment);
    setBusy(false);
    setStatus(error ? { kind: 'error', text: `Ni shranjeno: ${error}` } : { kind: 'saved', text: '✓ Podatki so shranjeni.' });
  }

  function discard() {
    setShortName(issuer.shortName);
    setDetails(issuer.details);
    setPayment({ methods: issuer.paymentMethods, defaultMethod: issuer.defaultPaymentMethod, anonymousBuyer: issuer.anonymousBuyer });
    setFormKey((k) => k + 1);
    setStatus(null);
  }

  return (
    <div className="flex max-w-[900px] flex-col gap-5 rounded-md border border-[var(--line,#ccd6d4)] p-4">
      <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Podatki izdajatelja »{issuerLabel(issuer)}«</h2>
      <IssuerHeader
        issuer={issuer}
        isOwner={isOwner}
        multi={multi}
        name={shortName}
        onNameChange={setShortName}
        onSetDefault={onSetDefault}
        onArchive={onArchive}
        onRestore={onRestore}
      />
      {!isOwner && <p className="text-xs text-[var(--muted,#6f7c79)]">Podatke izdajatelja lahko spreminja le lastnik ordinacije.</p>}
      <InvoiceSettingsSection
        key={formKey}
        settings={issuer.details}
        onChange={setDetails}
        readOnly={!isOwner}
        paymentMethods={
          <PaymentMethodsEditor
            key={`p-${formKey}`}
            issuer={{ id: issuer.id, paymentMethods: payment.methods, defaultPaymentMethod: payment.defaultMethod }}
            readOnly={!isOwner}
            quiet
            onSave={async (methods, defaultMethod) => {
              setPayment({ ...payment, methods, defaultMethod });
              return {};
            }}
            anonymousBuyer={payment.anonymousBuyer}
            onAnonymousBuyerChange={(on) => setPayment({ ...payment, anonymousBuyer: on })}
          />
        }
        furs={
          <FursPremiseSection
            issuerId={issuer.id}
            premiseCode={issuer.details.premiseCode}
            isDefault={issuer.isDefault}
            readOnly={!isOwner}
          />
        }
      />
      {isOwner && (
        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-3 rounded-b-md border-t border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] px-4 py-3">
          <button
            type="button"
            disabled={busy || !dirty}
            onClick={() => void save()}
            className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? 'Shranjujem …' : 'Shrani podatke'}
          </button>
          {dirty && (
            <button type="button" onClick={discard} className="rounded border border-[var(--line,#ccd6d4)] px-4 py-2 text-sm">
              Zavrzi spremembe
            </button>
          )}
          {dirty && !busy && <span className="text-xs text-[#8a5a00]">Spremembe še niso shranjene.</span>}
          {!dirty && status && (
            <span className={`text-sm ${status.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>
              {status.text}
            </span>
          )}
          {dirty && status?.kind === 'error' && <span className="text-sm text-[var(--danger,#b3261e)]">{status.text}</span>}
        </div>
      )}
    </div>
  );
}
