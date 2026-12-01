import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

// "Nerazvrščeni posnetki" (image_inbox, migration 077): files the imaging
// helper sent that the app couldn't put on a patient — nobody was waiting for
// them and the file's own patient data matched no one (or more than one, or
// someone else than the waiting patient). Staff assign each one to a patient
// (assign_inbox_image) or discard it.

const BUCKET = 'patient-images';

export type InboxReason = 'no_session' | 'no_match' | 'ambiguous' | 'mismatch';

export const INBOX_REASONS: Record<InboxReason, string> = {
  no_session: 'Nihče ni čakal na posnetek, datoteka pa nima podatkov o pacientu.',
  no_match: 'Podatki v datoteki se ne ujemajo z nobenim pacientom.',
  ambiguous: 'Podatkom v datoteki ustreza več pacientov.',
  mismatch: 'Ime ali datum rojstva v datoteki se ne ujema s pacientom, ki je čakal.',
};

export interface InboxImage {
  id: string;
  deviceName: string | null;
  storagePath: string;
  fileName: string | null;
  mimeType: string;
  sizeBytes: number;
  isDicom: boolean;
  modality: string | null;
  frames: number;
  studyDate: string | null;
  filePatient: { name: string | null; birthDate: string | null; id: string | null } | null;
  reason: InboxReason;
  note: string | null;
  receivedAt: string;
}

export interface AssignDetails {
  patientId: string;
  category: string;
  teeth: string[];
  takenOn: string;
  description: string;
}

export function useImageInbox() {
  const [items, setItems] = useState<InboxImage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const { data, error: fetchError } = await supabase
      .from('image_inbox')
      .select('id, device_name, storage_path, file_name, mime_type, size_bytes, is_dicom, dicom_meta, study_date, file_patient, reason, note, received_at')
      .order('received_at', { ascending: false })
      .limit(200);
    setLoading(false);
    if (fetchError) {
      setError(fetchError.message);
      return;
    }
    setError(null);
    setItems(
      (data ?? []).map((r) => {
        const meta = (r.dicom_meta as { modality?: string | null; frames?: number } | null) ?? null;
        const fp = (r.file_patient as { name?: string | null; birth_date?: string | null; id?: string | null } | null) ?? null;
        return {
          id: r.id as string,
          deviceName: (r.device_name as string | null) ?? null,
          storagePath: r.storage_path as string,
          fileName: (r.file_name as string | null) ?? null,
          mimeType: r.mime_type as string,
          sizeBytes: Number(r.size_bytes),
          isDicom: r.is_dicom as boolean,
          modality: meta?.modality ?? null,
          frames: meta?.frames ?? 1,
          studyDate: (r.study_date as string | null) ?? null,
          filePatient: fp ? { name: fp.name ?? null, birthDate: fp.birth_date ?? null, id: fp.id ?? null } : null,
          reason: r.reason as InboxReason,
          note: (r.note as string | null) ?? null,
          receivedAt: r.received_at as string,
        };
      }),
    );
  }, []);

  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  async function assign(itemId: string, details: AssignDetails): Promise<{ error?: string }> {
    const { error: rpcError } = await supabase.rpc('assign_inbox_image', {
      p_inbox_id: itemId,
      p_patient_id: details.patientId,
      p_category: details.category,
      p_teeth: details.teeth,
      p_taken_on: details.takenOn,
      p_description: details.description.trim() || null,
    });
    if (rpcError) return { error: rpcError.message };
    await reload();
    return {};
  }

  async function discard(itemId: string): Promise<{ error?: string }> {
    const { data, error: rpcError } = await supabase.rpc('discard_inbox_image', { p_inbox_id: itemId });
    if (rpcError) return { error: rpcError.message };
    // The file has no record any more; remove it too (allowed for an orphan).
    if (typeof data === 'string') await supabase.storage.from(BUCKET).remove([data]);
    await reload();
    return {};
  }

  /** A short-lived URL of the file, for the preview. */
  async function fileUrl(item: InboxImage): Promise<string | null> {
    const { data } = await supabase.storage.from(BUCKET).createSignedUrl(item.storagePath, 600);
    return data?.signedUrl ?? null;
  }

  return { items, loading, error, reload, assign, discard, fileUrl };
}

export type ImageInboxApi = ReturnType<typeof useImageInbox>;
