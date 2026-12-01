import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import { PROJECT_REF } from '../lib/publicPages';

// Imaging devices (migration 077, Nastavitve → Slikovne naprave): each one is
// a copy of the Windows helper "Prevzem slik" on a PC with X-ray software.
// The key is made here in the browser, shown once, and only its SHA-256 hash
// is stored — the imaging-device Edge Function hashes what the helper sends.
// The key carries the project ref so the helper knows where to connect.

export interface ImagingDevice {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: string;
  createdByName: string | null;
  lastSeenAt: string | null;
  lastUploadAt: string | null;
  uploadCount: number;
  helperVersion: string | null;
  watchFolder: string | null;
  revokedAt: string | null;
}

/** The helper checks in every 20 seconds; quiet for 2 minutes = not running. */
export function deviceOnline(device: ImagingDevice): boolean {
  return !!device.lastSeenAt && Date.now() - new Date(device.lastSeenAt).getTime() < 2 * 60 * 1000;
}

function newKey(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(40));
  return `img_${PROJECT_REF.toLowerCase()}_${Array.from(bytes, (b) => chars[b % chars.length]).join('')}`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function useImagingDevices() {
  const { practiceId } = usePracticeContext();
  const [devices, setDevices] = useState<ImagingDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const { data, error: fetchError } = await supabase
      .from('imaging_devices')
      .select('id, name, key_prefix, created_at, created_by_name, last_seen_at, last_upload_at, upload_count, helper_version, watch_folder, revoked_at')
      .order('created_at', { ascending: true });
    setLoading(false);
    if (fetchError) {
      setError(fetchError.message);
      return;
    }
    setError(null);
    setDevices(
      (data ?? []).map((r) => ({
        id: r.id as string,
        name: r.name as string,
        keyPrefix: r.key_prefix as string,
        createdAt: r.created_at as string,
        createdByName: (r.created_by_name as string | null) ?? null,
        lastSeenAt: (r.last_seen_at as string | null) ?? null,
        lastUploadAt: (r.last_upload_at as string | null) ?? null,
        uploadCount: Number(r.upload_count ?? 0),
        helperVersion: (r.helper_version as string | null) ?? null,
        watchFolder: (r.watch_folder as string | null) ?? null,
        revokedAt: (r.revoked_at as string | null) ?? null,
      })),
    );
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Returns the full key — the only time it is ever visible. */
  async function createDevice(name: string): Promise<{ key?: string; error?: string }> {
    if (!practiceId) return { error: 'Ordinacija ni naložena.' };
    const key = newKey();
    const { error: insertError } = await supabase.from('imaging_devices').insert({
      practice_id: practiceId,
      name: name.trim(),
      key_prefix: key.slice(0, key.lastIndexOf('_') + 5),
      key_hash: await sha256Hex(key),
    });
    if (insertError) return { error: insertError.message };
    await reload();
    return { key };
  }

  async function revokeDevice(id: string): Promise<{ error?: string }> {
    const { error: updateError } = await supabase.from('imaging_devices').update({ revoked_at: new Date().toISOString() }).eq('id', id);
    if (updateError) return { error: updateError.message };
    await reload();
    return {};
  }

  return { devices, loading, error, reload, createDevice, revokeDevice };
}
