import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import { extensionOf, mimeOf, prepareFile, type ImageKind, type PreparedFile } from '../lib/imageFiles';

// One patient's X-rays and photos (patient_images + the private Storage
// bucket "patient-images", migration 076). Files are never changed or
// deleted — only their description, and archiving.

const BUCKET = 'patient-images';

export interface PatientImage {
  id: string;
  kind: ImageKind;
  category: string;
  stage: 'before' | 'after' | null;
  teeth: string[];
  takenOn: string;
  description: string | null;
  storagePath: string;
  thumbPath: string | null;
  fileName: string | null;
  mimeType: string;
  sizeBytes: number;
  isDicom: boolean;
  width: number | null;
  height: number | null;
  source: 'upload' | 'phone' | 'studio' | 'device';
  uploadedAt: string;
  uploadedByName: string | null;
  archivedAt: string | null;
  archivedByName: string | null;
  /** Signed preview URL (valid ~1 hour), or null. */
  thumbUrl: string | null;
}

interface ImageRow {
  id: string;
  kind: ImageKind;
  category: string;
  stage: 'before' | 'after' | null;
  teeth: string[];
  taken_on: string;
  description: string | null;
  storage_path: string;
  thumb_path: string | null;
  file_name: string | null;
  mime_type: string;
  size_bytes: number;
  is_dicom: boolean;
  width: number | null;
  height: number | null;
  source: PatientImage['source'];
  uploaded_at: string;
  uploaded_by_name: string | null;
  archived_at: string | null;
  archived_by_name: string | null;
}

const COLUMNS =
  'id, kind, category, stage, teeth, taken_on, description, storage_path, thumb_path, file_name, mime_type, size_bytes, is_dicom, width, height, source, uploaded_at, uploaded_by_name, archived_at, archived_by_name';

export interface ImageDetails {
  category: string;
  stage: 'before' | 'after' | null;
  teeth: string[];
  takenOn: string;
  description: string;
}

export interface UploadLink {
  id: string;
  token: string;
  expiresAt: string;
}

export interface CaptureSession {
  id: string;
  expiresAt: string;
  /** Who the practice was waiting for before (now closed), if someone else. */
  replacedPatient: string | null;
}

export function usePatientImages(patientId: string) {
  const { practiceId } = usePracticeContext();
  const [images, setImages] = useState<PatientImage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Signed preview URLs by path, reused across reloads while still fresh.
  const thumbCache = useRef(new Map<string, { url: string; until: number }>());
  const thumbTried = useRef(new Set<string>());

  const reload = useCallback(async () => {
    const { data, error: loadError } = await supabase
      .from('patient_images')
      .select(COLUMNS)
      .eq('patient_id', patientId)
      .order('taken_on', { ascending: false })
      .order('uploaded_at', { ascending: false });
    if (loadError) {
      setError(loadError.message);
      setLoading(false);
      return;
    }
    const rows = (data ?? []) as ImageRow[];
    const now = Date.now();
    const missing = rows
      .map((r) => r.thumb_path)
      .filter((p): p is string => !!p && !((thumbCache.current.get(p)?.until ?? 0) > now));
    if (missing.length) {
      const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrls(missing, 3600);
      for (const s of signed ?? []) {
        if (s.signedUrl && s.path) thumbCache.current.set(s.path, { url: s.signedUrl, until: now + 50 * 60 * 1000 });
      }
    }
    setImages(
      rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        category: r.category,
        stage: r.stage,
        teeth: r.teeth ?? [],
        takenOn: r.taken_on,
        description: r.description,
        storagePath: r.storage_path,
        thumbPath: r.thumb_path,
        fileName: r.file_name,
        mimeType: r.mime_type,
        sizeBytes: Number(r.size_bytes),
        isDicom: r.is_dicom,
        width: r.width,
        height: r.height,
        source: r.source,
        uploadedAt: r.uploaded_at,
        uploadedByName: r.uploaded_by_name,
        archivedAt: r.archived_at,
        archivedByName: r.archived_by_name,
        thumbUrl: r.thumb_path ? (thumbCache.current.get(r.thumb_path)?.url ?? null) : null,
      })),
    );
    setError(null);
    setLoading(false);
  }, [patientId]);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload]);

  /** Uploads the files with the same details; calls onProgress after each. */
  async function upload(
    kind: ImageKind,
    files: { prepared: PreparedFile; details: ImageDetails }[],
    onProgress?: (done: number) => void,
  ): Promise<{ uploaded: number; errors: string[] }> {
    if (!practiceId) return { uploaded: 0, errors: ['Ordinacija ni naložena.'] };
    const errors: string[] = [];
    let uploaded = 0;
    for (const { prepared, details } of files) {
      const id = crypto.randomUUID();
      const folder = `${practiceId}/${patientId}`;
      const path = `${folder}/${id}.${extensionOf(prepared)}`;
      const thumbPath = prepared.thumb ? `${folder}/${id}_thumb.jpg` : null;
      const mime = mimeOf(prepared);
      const { error: upError } = await supabase.storage.from(BUCKET).upload(path, prepared.file, { contentType: mime, upsert: false });
      if (upError) {
        errors.push(`${prepared.file.name}: ${upError.message}`);
        onProgress?.(uploaded + errors.length);
        continue;
      }
      let thumbOk = false;
      if (thumbPath && prepared.thumb) {
        const { error: thumbError } = await supabase.storage.from(BUCKET).upload(thumbPath, prepared.thumb, { contentType: 'image/jpeg', upsert: false });
        thumbOk = !thumbError;
      }
      const meta = prepared.dicomMeta;
      const { error: insertError } = await supabase.from('patient_images').insert({
        id,
        practice_id: practiceId,
        patient_id: patientId,
        kind,
        category: details.category,
        stage: kind === 'photo' ? details.stage : null,
        teeth: details.teeth,
        taken_on: details.takenOn,
        description: details.description.trim() || null,
        storage_path: path,
        thumb_path: thumbOk ? thumbPath : null,
        file_name: prepared.file.name.slice(0, 255),
        mime_type: mime,
        size_bytes: prepared.file.size,
        is_dicom: prepared.isDicom,
        dicom_meta: meta
          ? { modality: meta.modality, study_date: meta.studyDate, rows: meta.rows, columns: meta.columns, frames: meta.frames, transfer_syntax: meta.transferSyntax }
          : null,
        width: prepared.width,
        height: prepared.height,
        source: 'upload',
      });
      if (insertError) {
        // Remove the orphan files again (allowed only while no row points at them).
        await supabase.storage.from(BUCKET).remove(thumbOk && thumbPath ? [path, thumbPath] : [path]);
        errors.push(`${prepared.file.name}: ${insertError.message}`);
      } else {
        uploaded += 1;
      }
      onProgress?.(uploaded + errors.length);
    }
    await reload();
    return { uploaded, errors };
  }

  async function updateDetails(id: string, details: ImageDetails): Promise<{ error?: string }> {
    const image = images.find((i) => i.id === id);
    const { error: updateError } = await supabase
      .from('patient_images')
      .update({
        category: details.category,
        stage: image?.kind === 'photo' ? details.stage : null,
        teeth: details.teeth,
        taken_on: details.takenOn,
        description: details.description.trim() || null,
      })
      .eq('id', id);
    if (updateError) return { error: updateError.message };
    await reload();
    return {};
  }

  async function setArchived(id: string, archived: boolean): Promise<{ error?: string }> {
    const { error: updateError } = await supabase
      .from('patient_images')
      .update({ archived_at: archived ? new Date().toISOString() : null })
      .eq('id', id);
    if (updateError) return { error: updateError.message };
    await reload();
    return {};
  }

  /** A short-lived URL of the original file (download = save under its name). */
  async function originalUrl(image: PatientImage, download = false): Promise<string | null> {
    const { data } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(image.storagePath, 600, download ? { download: image.fileName ?? true } : undefined);
    return data?.signedUrl ?? null;
  }

  async function createUploadLink(kind: ImageKind): Promise<{ link?: UploadLink; error?: string }> {
    const { data, error: rpcError } = await supabase.rpc('create_image_upload_link', { p_patient_id: patientId, p_kind: kind });
    if (rpcError) return { error: rpcError.message };
    const row = (Array.isArray(data) ? data[0] : data) as { id: string; token: string; expires_at: string } | null;
    if (!row) return { error: 'Povezave ni bilo mogoče pripraviti.' };
    return { link: { id: row.id, token: row.token, expiresAt: row.expires_at } };
  }

  async function closeUploadLink(linkId: string): Promise<void> {
    await supabase.rpc('close_image_upload_link', { p_link_id: linkId });
  }

  /** "Prevzemi iz CLINIVIEW": the practice's next exported X-rays go to this patient (migration 077). */
  async function startCapture(category: string, teeth: string[]): Promise<{ session?: CaptureSession; error?: string }> {
    const { data, error: rpcError } = await supabase.rpc('start_image_capture', { p_patient_id: patientId, p_category: category, p_teeth: teeth });
    if (rpcError) return { error: rpcError.message };
    const row = (Array.isArray(data) ? data[0] : data) as { id: string; expires_at: string; replaced_patient: string | null } | null;
    if (!row) return { error: 'Prevzema ni bilo mogoče začeti.' };
    return { session: { id: row.id, expiresAt: row.expires_at, replacedPatient: row.replaced_patient } };
  }

  async function closeCapture(sessionId: string): Promise<void> {
    await supabase.rpc('close_image_capture', { p_session_id: sessionId });
  }

  /**
   * Images from a device (or a phone without a preview) arrive without one:
   * draw it here from the original — DICOM included — and store it next to
   * the file. Tried once per image per page load.
   */
  async function ensureThumb(image: PatientImage): Promise<void> {
    if (image.thumbPath || thumbTried.current.has(image.id)) return;
    thumbTried.current.add(image.id);
    const drawable = image.isDicom || /^image\/(jpeg|png|webp|bmp)$/.test(image.mimeType);
    if (!drawable || image.sizeBytes > 40 * 1024 * 1024) return;
    try {
      const url = await originalUrl(image);
      if (!url) return;
      const blob = await (await fetch(url)).blob();
      const prepared = await prepareFile(new File([blob], image.fileName ?? 'posnetek', { type: image.mimeType }));
      if (prepared.thumbUrl) URL.revokeObjectURL(prepared.thumbUrl);
      if (!prepared.thumb) return;
      const thumbPath = image.storagePath.replace(/\.[^./]+$/, '') + '_thumb.jpg';
      const { error: upError } = await supabase.storage.from(BUCKET).upload(thumbPath, prepared.thumb, { contentType: 'image/jpeg', upsert: false });
      // "Already exists": someone else drew it at the same time — use theirs.
      if (upError && !/exist/i.test(upError.message)) return;
      await supabase.from('patient_images').update({ thumb_path: thumbPath }).eq('id', image.id).is('thumb_path', null);
      await reload();
    } catch {
      // No preview — the tile keeps its label; the viewer still opens the file.
    }
  }

  return {
    images,
    loading,
    error,
    reload,
    upload,
    updateDetails,
    setArchived,
    originalUrl,
    createUploadLink,
    closeUploadLink,
    startCapture,
    closeCapture,
    ensureThumb,
  };
}

export type PatientImagesApi = ReturnType<typeof usePatientImages>;
