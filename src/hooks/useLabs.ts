import { useCallback, useEffect, useState } from 'react';
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';

// Nastavitve → Laboratoriji (migration 090): the practice's list of dental
// labs (RLS: own practice; owners write) and each lab's account state through
// the lab-invite Edge Function (invite / re-send — owners).

export interface Lab {
  id: string;
  name: string;
  address: string | null;
  email: string | null;
  phone: string | null;
  registrationNo: string | null;
  note: string | null;
  connected: boolean;
  invitedAt: string | null;
  archivedAt: string | null;
}

export type LabState = 'none' | 'invited' | 'active';

export interface LabStatus {
  labId: string;
  state: LabState;
  invitedAt: string | null;
  lastSignInAt: string | null;
}

export type LabFields = Pick<Lab, 'name' | 'address' | 'email' | 'phone' | 'registrationNo' | 'note'>;

interface Row {
  id: string;
  name: string;
  address: string | null;
  email: string | null;
  phone: string | null;
  registration_no: string | null;
  note: string | null;
  lab_practice_id: string | null;
  invited_at: string | null;
  archived_at: string | null;
}

function fromRow(r: Row): Lab {
  return {
    id: r.id,
    name: r.name,
    address: r.address,
    email: r.email,
    phone: r.phone,
    registrationNo: r.registration_no,
    note: r.note,
    connected: !!r.lab_practice_id,
    invitedAt: r.invited_at,
    archivedAt: r.archived_at,
  };
}

function toRow(f: Partial<LabFields>): Record<string, string | null> {
  const clean = (v: string | null | undefined) => (v == null ? null : v.trim() || null);
  const out: Record<string, string | null> = {};
  if (f.name !== undefined) out.name = (f.name ?? '').trim();
  if (f.address !== undefined) out.address = clean(f.address);
  if (f.email !== undefined) out.email = clean(f.email)?.toLowerCase() ?? null;
  if (f.phone !== undefined) out.phone = clean(f.phone);
  if (f.registrationNo !== undefined) out.registration_no = clean(f.registrationNo);
  if (f.note !== undefined) out.note = clean(f.note);
  return out;
}

async function messageOf(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    const payload = await error.context.json().catch(() => null);
    if (payload?.error) return payload.error as string;
  }
  return error instanceof Error ? error.message : 'Napaka pri povezavi.';
}

const COLUMNS = 'id, name, address, email, phone, registration_no, note, lab_practice_id, invited_at, archived_at';

/** withStatus: also ask lab-invite for each lab's account state (Nastavitve only — it's slower). */
export function useLabs({ withStatus = false }: { withStatus?: boolean } = {}) {
  const { practiceId } = usePracticeContext();
  const [labs, setLabs] = useState<Lab[]>([]);
  const [statusById, setStatusById] = useState<Record<string, LabStatus>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: loadError } = await supabase.from('labs').select(COLUMNS).order('name');
    if (loadError) {
      setError(loadError.message);
      return;
    }
    setLabs((data as Row[]).map(fromRow));
    setError(null);
  }, []);

  const callFunction = useCallback(
    async (body: Record<string, unknown>): Promise<{ error?: string }> => {
      const { data, error: fnError } = await supabase.functions.invoke('lab-invite', {
        body: { ...body, redirectTo: window.location.origin },
      });
      if (fnError) return { error: await messageOf(fnError) };
      const list = (data as { labs: LabStatus[] }).labs;
      setStatusById(Object.fromEntries(list.map((s) => [s.labId, s])));
      return {};
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await load();
      if (withStatus) await callFunction({ action: 'status' });
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [load, callFunction, withStatus]);

  async function addLab(fields: LabFields): Promise<{ error?: string; id?: string }> {
    if (!practiceId) return { error: 'Ordinacija ni naložena.' };
    const { data, error: insertError } = await supabase
      .from('labs')
      .insert({ practice_id: practiceId, ...toRow(fields) })
      .select(COLUMNS)
      .single();
    if (insertError) return { error: insertError.message };
    const lab = fromRow(data as Row);
    setLabs((prev) => [...prev, lab].sort((a, b) => a.name.localeCompare(b.name, 'sl')));
    return { id: lab.id };
  }

  async function updateLab(id: string, fields: Partial<LabFields>): Promise<{ error?: string }> {
    const { data, error: updateError } = await supabase.from('labs').update(toRow(fields)).eq('id', id).select(COLUMNS).single();
    if (updateError) return { error: updateError.message };
    const lab = fromRow(data as Row);
    setLabs((prev) => prev.map((l) => (l.id === id ? lab : l)));
    return {};
  }

  async function setArchived(id: string, archived: boolean): Promise<{ error?: string }> {
    const { data, error: updateError } = await supabase
      .from('labs')
      .update({ archived_at: archived ? new Date().toISOString() : null })
      .eq('id', id)
      .select(COLUMNS)
      .single();
    if (updateError) return { error: updateError.message };
    const lab = fromRow(data as Row);
    setLabs((prev) => prev.map((l) => (l.id === id ? lab : l)));
    return {};
  }

  async function invite(labId: string, email: string, fullName: string): Promise<{ error?: string }> {
    const result = await callFunction({ action: 'invite', labId, email, fullName });
    await load();
    return result;
  }

  async function resend(labId: string): Promise<{ error?: string }> {
    return callFunction({ action: 'resend', labId });
  }

  return { labs, statusById, loading, error, addLab, updateLab, setArchived, invite, resend };
}
