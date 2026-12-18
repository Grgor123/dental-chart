import { useMemo, useState, type ReactNode } from 'react';
import { useArticles } from '../../hooks/useWarehouse';
import { useIssuers } from '../../hooks/useIssuers';
import { useMaterialSettings, useMaterialStock } from '../../hooks/useMaterials';
import { LookupMode } from './scan/LookupMode';
import { OpenMode } from './scan/OpenMode';
import { PatientMode } from './scan/PatientMode';
import { ReceiptMode } from './scan/ReceiptMode';
import { CountMode } from './scan/CountMode';
import { LabOrderMode } from './scan/LabOrderMode';
import { useAppNav } from '../../contexts/AppNavContext';

// The phone's Skeniraj tab (Gregor, 2026-12-02 — feature list row 104): the
// phone as a scanner for Materiali / Skladišče / MDR. Five jobs, each reusing
// the computer's rules: Poglej artikel, Odpri paket, Na pacienta (MDR; hidden
// while the practice's MDR switch is off), Prevzem (kept only once confirmed or
// saved as a draft — leaving asks first) and Inventura (a draft, finished on
// the computer).

type Mode = 'lookup' | 'open' | 'patient' | 'receipt' | 'count' | 'lab';

const MODES: { mode: Mode; title: string; text: string; icon: ReactNode }[] = [
  {
    mode: 'lookup',
    title: 'Poglej artikel',
    text: 'Kaj je to, rok, koliko je na zalogi',
    icon: <path d="M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35" />,
  },
  {
    mode: 'open',
    title: 'Odpri paket',
    text: 'Paket gre v uporabo v ordinaciji',
    icon: <path d="M3 9l9-5 9 5v9l-9 5-9-5zM3 9l9 5 9-5M12 14v9" />,
  },
  {
    mode: 'patient',
    title: 'Na pacienta',
    text: 'Material ali implantat pri pacientu (MDR)',
    icon: <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />,
  },
  {
    mode: 'receipt',
    title: 'Prevzem',
    text: 'Dobava — škatlo za škatlo v osnutek',
    icon: <path d="M3 7h13v10H3zM16 10h4l1 3v4h-5M7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" />,
  },
  {
    mode: 'count',
    title: 'Inventura',
    text: 'Štetje zaloge s skeniranjem',
    icon: <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2 2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2zM9 13l2 2 4-4" />,
  },
  {
    mode: 'lab',
    title: 'Laboratorijski nalog',
    text: 'Nalepka na škatli: prispelo, vstavljeno, sporočila',
    icon: <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM18 18h3v3h-3zM14 20h2M20 14v2" />,
  },
];

export function MobileScan({ initialLabOrderId }: { initialLabOrderId?: string | null } = {}) {
  const [mode, setMode] = useState<Mode | null>(initialLabOrderId ? 'lab' : null);
  const { confirmLeave } = useAppNav();
  const mdrEnabled = useMaterialSettings().settings.mdrEnabled;
  const articlesHook = useArticles();
  const { issuers: allIssuers } = useIssuers();
  const issuers = useMemo(() => allIssuers.filter((i) => !i.archived), [allIssuers]);
  const stock = useMaterialStock();
  const modes = MODES.filter((m) => m.mode !== 'patient' || mdrEnabled);
  const current = MODES.find((m) => m.mode === mode);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg,#eef2f1)]">
      {current && (
        <div className="flex flex-none items-center gap-2 border-b border-[#e3e8e7] bg-white px-2 py-2">
          <button
            type="button"
            onClick={() => (confirmLeave ? confirmLeave(() => setMode(null)) : setMode(null))}
            className="flex h-10 w-10 items-center justify-center rounded-full text-2xl text-[var(--ink,#1c2624)] active:bg-[var(--bg,#eef2f1)]"
            aria-label="Nazaj"
          >
            ‹
          </button>
          <span className="text-lg font-semibold text-[var(--ink,#1c2624)]">{current.title}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 pb-6">
        {!mode && (
          <div className="flex flex-col gap-2.5">
            <h2 className="px-1 pt-1 text-2xl font-bold text-[var(--ink,#1c2624)]">Skeniraj</h2>
            {modes.map((m) => (
              <button
                key={m.mode}
                type="button"
                onClick={() => setMode(m.mode)}
                className="flex items-center gap-4 rounded-2xl bg-white p-4 text-left shadow-sm active:scale-[0.99]"
              >
                <span className="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-[var(--accent,#2e6e62)]/10 text-[var(--accent,#2e6e62)]">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                    {m.icon}
                  </svg>
                </span>
                <span className="min-w-0">
                  <span className="block text-base font-semibold text-[var(--ink,#1c2624)]">{m.title}</span>
                  <span className="block text-sm text-[var(--ink-soft,#45524f)]">{m.text}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {mode === 'lookup' && <LookupMode articlesHook={articlesHook} issuers={issuers} stockItems={stock.items} mdrEnabled={mdrEnabled} />}
        {mode === 'open' && <OpenMode mdrEnabled={mdrEnabled} stockItems={stock.items} onChanged={stock.reload} />}
        {mode === 'patient' && <PatientMode />}
        {mode === 'receipt' && <ReceiptMode issuers={issuers} articlesHook={articlesHook} mdrEnabled={mdrEnabled} onPosted={stock.reload} />}
        {mode === 'count' && <CountMode issuers={issuers} articlesHook={articlesHook} />}
        {mode === 'lab' && <LabOrderMode initialOrderId={initialLabOrderId} />}
      </div>
    </div>
  );
}
