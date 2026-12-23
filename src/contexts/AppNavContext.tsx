import { createContext, useContext } from 'react';

// Menu navigation that every page's AppNavShell can use without each page
// passing it through its props (added with the Skladišče menu, migration 068),
// plus a guard against leaving a form with unsaved changes: a form registers
// `setLeaveGuard(() => true)` while it has changes, and every navigation that
// goes through `confirmLeave` asks first.
export interface AppNav {
  goWarehouse?: () => void;
  /** The practice's lab orders overview (menu "Laboratorij", migration 090). */
  goLab?: () => void;
  /** Menu "Poročila" (KPIs, commissions, accounting export — migration 097). */
  goReports?: () => void;
  /** Menu "SMS" (SmsTemplates.tsx). */
  goSms?: () => void;
  /** Opens an invoice; `sale` = a quick sale started with "+ Prodaja" (migration 070). */
  openInvoice?: (invoiceId: string, options?: { sale?: boolean }) => void;
  /** Registers (or clears, with null) "are there unsaved changes?". */
  setLeaveGuard?: (guard: (() => boolean) | null) => void;
  /** Runs `action` at once, or after the user confirms leaving unsaved changes. */
  confirmLeave?: (action: () => void) => void;
  /** Switches to the phone version (MobileApp.tsx). */
  goMobile?: () => void;
}

export const AppNavContext = createContext<AppNav>({});

export function useAppNav(): AppNav {
  return useContext(AppNavContext);
}
