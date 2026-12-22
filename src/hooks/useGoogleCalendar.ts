import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

// Google Calendar sync (migration 096, google-calendar-sync function): each
// team member's appointments in their own Google calendar, initials + time
// only. The calendar is shared by the practice with the app's service account;
// connecting checks that the app can write there.

async function functionError(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response }).context;
  if (ctx && typeof ctx.json === 'function') {
    const payload = await ctx.json().catch(() => null);
    if (payload?.error) return payload.error as string;
  }
  return error instanceof Error ? error.message : 'Napaka pri povezavi.';
}

export interface SyncResult {
  ok?: number;
  errors?: number;
  error?: string;
}

export function useGoogleCalendar() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [serviceAccountEmail, setServiceAccountEmail] = useState<string | null>(null);
  /** therapistId → number of appointments whose event failed to sync. */
  const [errorCounts, setErrorCounts] = useState<Map<string, number>>(new Map());

  const reload = useCallback(async () => {
    const [info, errors] = await Promise.all([
      supabase.functions.invoke('google-calendar-sync', { body: { action: 'info' } }),
      supabase.from('appointment_google_events').select('therapist_id').eq('status', 'error'),
    ]);
    if (!info.error && info.data) {
      setConfigured(!!info.data.configured);
      setServiceAccountEmail((info.data.serviceAccountEmail as string | null) ?? null);
    } else {
      setConfigured(false);
    }
    const counts = new Map<string, number>();
    for (const r of (errors.data ?? []) as { therapist_id: string | null }[]) {
      if (r.therapist_id) counts.set(r.therapist_id, (counts.get(r.therapist_id) ?? 0) + 1);
    }
    setErrorCounts(counts);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function call(body: Record<string, unknown>): Promise<SyncResult> {
    const { data, error } = await supabase.functions.invoke('google-calendar-sync', { body });
    if (error) return { error: await functionError(error) };
    await reload();
    return data as SyncResult;
  }

  return {
    configured,
    serviceAccountEmail,
    errorCounts,
    reload,
    connect: (therapistId: string, calendarId: string) => call({ action: 'connect', therapistId, calendarId }),
    disconnect: (therapistId: string) => call({ action: 'disconnect', therapistId }),
    resync: (therapistId: string) => call({ action: 'resync', therapistId }),
  };
}
