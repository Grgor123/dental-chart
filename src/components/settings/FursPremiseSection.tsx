import { useEffect, useState } from 'react';
import { useFurs, type FursPremiseData } from '../../hooks/useFurs';

const INPUT_CLASS =
  'w-full rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)] outline-none focus:border-[var(--accent,#2e6e62)]';

const EMPTY: FursPremiseData = {
  cadastralNumber: '',
  buildingNumber: '',
  buildingSectionNumber: '',
  street: '',
  houseNumber: '',
  houseNumberAdditional: '',
  community: '',
  city: '',
  postalCode: '',
  validityDate: new Date().toLocaleDateString('sv-SE'),
};

const FIELDS: { key: keyof FursPremiseData; label: string; hint?: string; numeric?: boolean; type?: string }[] = [
  { key: 'cadastralNumber', label: 'Šifra katastrske občine', numeric: true },
  { key: 'buildingNumber', label: 'Številka stavbe', numeric: true },
  { key: 'buildingSectionNumber', label: 'Številka dela stavbe', numeric: true },
  { key: 'validityDate', label: 'Velja od', type: 'date' },
  { key: 'street', label: 'Ulica' },
  { key: 'houseNumber', label: 'Hišna številka' },
  { key: 'houseNumberAdditional', label: 'Dodatek k hišni številki', hint: 'npr. »J« pri 41j' },
  { key: 'community', label: 'Občina' },
  { key: 'postalCode', label: 'Poštna številka', numeric: true },
  { key: 'city', label: 'Kraj' },
];

// Nastavitve → Izdajatelji → Davčno potrjevanje (FURS), the same for every
// issuer (migration 066): 1. the issuer's digital certificate (.p12 from
// FURS / eDavki, uploaded to the furs-certificate function — the password is
// only used there to open the file), 2. the business premise registration.
// Once the premise is registered, every cash/card invoice of this issuer is
// sent to FURS right after issuing. The premise data comes from the property
// record (GURS: katastrska občina, stavba, del stavbe). The default issuer may
// still use the app-wide certificate from before per-issuer certificates.
export function FursPremiseSection({
  issuerId,
  premiseCode,
  isDefault,
  readOnly,
}: {
  issuerId: string;
  premiseCode: string;
  isDefault: boolean;
  readOnly: boolean;
}) {
  const { premiseFor, certificateFor, loading, error, registerPremise, uploadCertificate } = useFurs();
  const premise = premiseFor(issuerId);
  const certificate = certificateFor(issuerId);
  const canRegister = !!certificate || isDefault;
  const [draft, setDraft] = useState<FursPremiseData>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  // Certificate upload.
  const [replacing, setReplacing] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [certBusy, setCertBusy] = useState(false);
  const [certMessage, setCertMessage] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!loading && premise) {
      const { premiseCode: _code, environment: _env, registeredAt: _at, issuerId: _issuer, ...data } = premise;
      setDraft(data);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  async function handleRegister() {
    setBusy(true);
    setMessage(null);
    const result = await registerPremise(draft, issuerId);
    setBusy(false);
    setMessage(result.error ? { kind: 'error', text: result.error } : { kind: 'ok', text: 'Poslovni prostor je prijavljen pri FURS.' });
  }

  async function handleUpload() {
    if (!file) return;
    setCertBusy(true);
    setCertMessage(null);
    const result = await uploadCertificate(issuerId, file, password);
    setCertBusy(false);
    setPassword('');
    if (result.error) {
      setCertMessage({ kind: 'error', text: result.error });
      return;
    }
    setFile(null);
    setReplacing(false);
    setCertMessage(
      result.warning ? { kind: 'warn', text: `Potrdilo je naloženo. ${result.warning}` } : { kind: 'ok', text: 'Potrdilo je naloženo.' },
    );
  }

  if (loading) return null;
  const showUpload = !readOnly && (replacing || !certificate);

  return (
    <div className="flex flex-col gap-5">
      {/* 1. Certificate */}
      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Digitalno potrdilo</span>
        {certificate ? (
          <p className="rounded border border-[var(--accent,#2e6e62)] bg-[#eaf4f1] px-3 py-2 text-sm text-[var(--ink,#1c2624)]">
            Naloženo potrdilo za davčno številko <strong>{certificate.taxNumber}</strong>
            {certificate.validTo && <> — velja do {new Date(certificate.validTo).toLocaleDateString('sl-SI')}</>}.
            <span className="block text-xs text-[var(--ink-soft,#45524f)]">{certificate.subject}</span>
          </p>
        ) : isDefault ? (
          <p className="rounded border border-[var(--line,#ccd6d4)] bg-[#f6f8f7] px-3 py-2 text-sm text-[var(--ink,#1c2624)]">
            Uporablja se skupno potrdilo aplikacije (nastavljeno na strežniku). Lahko naložite svoje.
          </p>
        ) : (
          <p className="rounded border border-[#EF9F27] bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
            Naložite digitalno potrdilo FURS za davčno potrjevanje (.p12). Brez njega računov tega izdajatelja, plačanih z gotovino ali
            kartico, ni mogoče davčno potrditi.
          </p>
        )}
        {certificate && !readOnly && !replacing && (
          <button type="button" onClick={() => setReplacing(true)} className="w-fit text-sm text-[var(--accent,#2e6e62)] hover:underline">
            Zamenjaj potrdilo
          </button>
        )}
        {showUpload && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Datoteka (.p12 / .pfx)</span>
              <input
                type="file"
                accept=".p12,.pfx,application/x-pkcs12"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="text-sm"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Geslo potrdila</span>
              <input
                type="password"
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)]"
              />
            </label>
            <button
              type="button"
              disabled={!file || certBusy}
              onClick={() => void handleUpload()}
              className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
            >
              {certBusy ? 'Nalagam …' : 'Naloži potrdilo'}
            </button>
            {replacing && (
              <button
                type="button"
                onClick={() => setReplacing(false)}
                className="rounded border border-[var(--line,#ccd6d4)] px-4 py-2 text-sm"
              >
                Prekliči
              </button>
            )}
            <span className="w-full text-xs text-[var(--muted,#6f7c79)]">
              Potrdilo in ključ se shranita šifrirano na strežniku; geslo se uporabi le za odprtje datoteke in se ne shrani.
            </span>
          </div>
        )}
        {certMessage && (
          <p
            className={`text-sm ${
              certMessage.kind === 'error'
                ? 'text-[var(--danger,#b3261e)]'
                : certMessage.kind === 'warn'
                  ? 'text-[#8a5a00]'
                  : 'text-[var(--accent,#2e6e62)]'
            }`}
          >
            {certMessage.text}
          </p>
        )}
      </div>

      {/* 2. Business premise */}
      <section className="grid gap-4 sm:grid-cols-2">
        <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)] sm:col-span-2">Poslovni prostor</span>
        <div className="sm:col-span-2">
          {premise ? (
            <p className="rounded border border-[var(--accent,#2e6e62)] bg-[#eaf4f1] px-3 py-2 text-sm text-[var(--ink,#1c2624)]">
              Poslovni prostor <strong>{premise.premiseCode}</strong> je prijavljen pri FURS (
              {premise.environment === 'test' ? 'testno okolje' : 'produkcija'},{' '}
              {new Date(premise.registeredAt).toLocaleDateString('sl-SI')}). Računi, plačani z gotovino ali kartico, se ob izdaji samodejno
              davčno potrdijo.
            </p>
          ) : (
            <p className="rounded border border-[#EF9F27] bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
              Poslovni prostor {premiseCode} še ni prijavljen pri FURS. Dokler ni, se računi ne potrjujejo davčno — računov, plačanih z
              gotovino ali kartico, zato ne uporabljajte za resnična plačila.
              {!canRegister && ' Najprej naložite digitalno potrdilo.'}
            </p>
          )}
          {error && <p className="mt-1 text-xs text-[var(--danger,#b3261e)]">{error}</p>}
        </div>
        {FIELDS.map((f) => (
          <label key={f.key} className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">{f.label}</span>
            <input
              type={f.type ?? 'text'}
              inputMode={f.numeric ? 'numeric' : undefined}
              value={draft[f.key]}
              disabled={readOnly || !canRegister}
              onChange={(e) => setDraft({ ...draft, [f.key]: f.numeric ? e.target.value.replace(/\D/g, '') : e.target.value })}
              className={`${INPUT_CLASS} disabled:bg-[#f6f8f7]`}
            />
            {f.hint && <span className="text-xs text-[var(--muted,#6f7c79)]">{f.hint}</span>}
          </label>
        ))}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <button
              type="button"
              onClick={handleRegister}
              disabled={busy || !canRegister}
              className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
            >
              {busy ? 'Prijavljam …' : premise ? 'Ponovno prijavi (posodobi podatke)' : 'Prijavi poslovni prostor'}
            </button>
            <span className="text-xs text-[var(--muted,#6f7c79)]">
              Podatki o stavbi so v zemljiškem katastru (GURS) ali pri vašem računovodji.
            </span>
          </div>
        )}
        {message && (
          <p
            className={`text-sm sm:col-span-2 ${message.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}
          >
            {message.text}
          </p>
        )}
      </section>
    </div>
  );
}
