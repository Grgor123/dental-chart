import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import type { LabOrderStatus } from '../lib/labOrderStatus';

// The lab's own account (migration 090): its details, its list of materials
// and the orders practices sent it. RLS gives a lab only its own rows and the
// orders sent to it — never a draft, never which patient.

export interface LabSettings {
  legalName: string;
  address: string;
  registrationNo: string;
  responsiblePerson: string;
  statementPlace: string;
}

export function useLabSettings() {
  const { practiceId } = usePracticeContext();
  const [settings, setSettings] = useState<LabSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('lab_settings')
      .select('legal_name, address, registration_no, responsible_person, statement_place')
      .maybeSingle()
      .then(({ data, error: loadError }) => {
        if (cancelled) return;
        if (loadError) {
          setError(loadError.message);
          return;
        }
        setSettings({
          legalName: data?.legal_name ?? '',
          address: data?.address ?? '',
          registrationNo: data?.registration_no ?? '',
          responsiblePerson: data?.responsible_person ?? '',
          statementPlace: data?.statement_place ?? '',
        });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(next: LabSettings): Promise<{ error?: string }> {
    if (!practiceId) return { error: 'Laboratorij ni naložen.' };
    const t = (v: string) => v.trim() || null;
    const { error: saveError } = await supabase.from('lab_settings').upsert(
      {
        practice_id: practiceId,
        legal_name: t(next.legalName),
        address: t(next.address),
        registration_no: t(next.registrationNo),
        responsible_person: t(next.responsiblePerson),
        statement_place: t(next.statementPlace),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'practice_id' }
    );
    if (saveError) return { error: saveError.message };
    setSettings(next);
    return {};
  }

  return { settings, error, save };
}

export interface LabMaterial {
  id: string;
  name: string;
  manufacturer: string | null;
  ceMark: string | null;
  /** codeKey() of the package's code (GS1 / HIBC), remembered on the first scan. */
  productCode: string | null;
  archivedAt: string | null;
}

interface MaterialRow {
  id: string;
  name: string;
  manufacturer: string | null;
  ce_mark: string | null;
  product_code: string | null;
  archived_at: string | null;
}

const fromMaterial = (r: MaterialRow): LabMaterial => ({
  id: r.id,
  name: r.name,
  manufacturer: r.manufacturer,
  ceMark: r.ce_mark,
  productCode: r.product_code,
  archivedAt: r.archived_at,
});

export function useLabMaterials() {
  const { practiceId } = usePracticeContext();
  const [materials, setMaterials] = useState<LabMaterial[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase
      .from('lab_materials')
      .select('id, name, manufacturer, ce_mark, product_code, archived_at')
      .order('name')
      .then(({ data, error: loadError }) => {
        if (loadError) setError(loadError.message);
        else setMaterials((data as MaterialRow[]).map(fromMaterial));
        setLoading(false);
      });
  }, []);

  async function add(name: string, manufacturer: string, ceMark: string): Promise<{ error?: string }> {
    if (!practiceId) return { error: 'Laboratorij ni naložen.' };
    const { data, error: insertError } = await supabase
      .from('lab_materials')
      .insert({ practice_id: practiceId, name: name.trim(), manufacturer: manufacturer.trim() || null, ce_mark: ceMark.trim() || null })
      .select('id, name, manufacturer, ce_mark, product_code, archived_at')
      .single();
    if (insertError) return { error: insertError.message };
    setMaterials((prev) => [...prev, fromMaterial(data as MaterialRow)].sort((a, b) => a.name.localeCompare(b.name, 'sl')));
    return {};
  }

  async function update(
    id: string,
    fields: { name?: string; manufacturer?: string; ceMark?: string; archived?: boolean; productCode?: string | null }
  ): Promise<{ error?: string }> {
    const patch: Record<string, string | null> = {};
    if (fields.name !== undefined) patch.name = fields.name.trim();
    if (fields.manufacturer !== undefined) patch.manufacturer = fields.manufacturer.trim() || null;
    if (fields.ceMark !== undefined) patch.ce_mark = fields.ceMark.trim() || null;
    if (fields.productCode !== undefined) patch.product_code = fields.productCode;
    if (fields.archived !== undefined) patch.archived_at = fields.archived ? new Date().toISOString() : null;
    const { data, error: updateError } = await supabase
      .from('lab_materials')
      .update(patch)
      .eq('id', id)
      .select('id, name, manufacturer, ce_mark, product_code, archived_at')
      .single();
    if (updateError) return { error: updateError.message };
    setMaterials((prev) => prev.map((m) => (m.id === id ? fromMaterial(data as MaterialRow) : m)));
    return {};
  }

  return { materials, loading, error, add, update };
}

export interface LabInboxOrder {
  id: string;
  number: string;
  status: LabOrderStatus;
  clinicName: string | null;
  prescriberName: string | null;
  patientInitials: string;
  patientAge: number | null;
  patientSex: 'M' | 'F' | null;
  teeth: string[];
  dueAt: string | null;
  sentAt: string | null;
  labWorkOrder: string | null;
  approvedAt: string | null;
  firstItem: string | null;
  itemCount: number;
}

interface InboxRow {
  id: string;
  number: string;
  status: LabOrderStatus;
  clinic_name: string | null;
  prescriber_name: string | null;
  patient_initials: string;
  patient_age: number | null;
  patient_sex: 'M' | 'F' | null;
  teeth: string[];
  due_at: string | null;
  sent_at: string | null;
  lab_work_order: string | null;
  approved_at: string | null;
  lab_order_items: { description: string; sort_order: number }[];
}

/** Orders sent to this lab, newest first. */
export function useLabInbox() {
  const [orders, setOrders] = useState<LabInboxOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: loadError } = await supabase
      .from('lab_orders')
      .select(
        'id, number, status, clinic_name, prescriber_name, patient_initials, patient_age, patient_sex, teeth, due_at, sent_at, lab_work_order, approved_at, lab_order_items(description, sort_order)'
      )
      .neq('status', 'draft')
      .order('sent_at', { ascending: false })
      .limit(500);
    if (loadError) {
      setError(loadError.message);
    } else {
      setError(null);
      setOrders(
        (data as InboxRow[]).map((r) => {
          const items = [...(r.lab_order_items ?? [])].sort((a, b) => a.sort_order - b.sort_order);
          return {
            id: r.id,
            number: r.number,
            status: r.status,
            clinicName: r.clinic_name,
            prescriberName: r.prescriber_name,
            patientInitials: r.patient_initials,
            patientAge: r.patient_age,
            patientSex: r.patient_sex,
            teeth: r.teeth ?? [],
            dueAt: r.due_at,
            sentAt: r.sent_at,
            labWorkOrder: r.lab_work_order,
            approvedAt: r.approved_at,
            firstItem: items[0]?.description ?? null,
            itemCount: items.length,
          };
        })
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  return { orders, loading, error, reload: load };
}
