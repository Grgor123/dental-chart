import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';

// "Izdaj račun za neopravičen izostanek" (migration 104): after an appointment
// is marked "Ni se zglasil/-a", an invoice draft for the patient, linked to
// the appointment, with one Cenik line. The Cenik item is remembered per
// practice (practice_settings.no_show_service_id, owners save it).

export interface NoShowService {
  id: string;
  code: string | null;
  name: string;
  priceEur: number;
}

export function useNoShowInvoice() {
  const { practiceId, role } = usePracticeContext();
  const [services, setServices] = useState<NoShowService[]>([]);
  const [savedServiceId, setSavedServiceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const [s, st] = await Promise.all([
      supabase.from('services').select('id, code, name, price_eur').eq('is_active', true).order('name'),
      supabase.from('practice_settings').select('no_show_service_id').maybeSingle(),
    ]);
    setServices(
      (s.data ?? []).map((r) => ({ id: r.id as string, code: (r.code as string | null) ?? null, name: r.name as string, priceEur: Number(r.price_eur) }))
    );
    setSavedServiceId(st.error ? null : ((st.data?.no_show_service_id as string | null | undefined) ?? null));
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Remembers the Cenik item for next time (owners only — staff just use it). */
  async function rememberService(serviceId: string): Promise<void> {
    if (!practiceId || role !== 'owner' || serviceId === savedServiceId) return;
    const { error } = await supabase
      .from('practice_settings')
      .upsert({ practice_id: practiceId, no_show_service_id: serviceId, updated_at: new Date().toISOString() });
    if (!error) setSavedServiceId(serviceId);
  }

  /** The draft for this appointment: an existing open draft is reused. */
  async function createInvoice(params: {
    appointmentId: string;
    patientId: string;
    startsAt: string;
    serviceId: string;
  }): Promise<{ id?: string; error?: string }> {
    const { data: existing } = await supabase
      .from('invoices')
      .select('id')
      .eq('appointment_id', params.appointmentId)
      .eq('status', 'draft')
      .limit(1);
    if (existing && existing.length > 0) return { id: existing[0].id as string };

    const { data: service, error: serviceError } = await supabase
      .from('services')
      .select('id, code, name, unit, vat_rate, price_eur, issuer_id')
      .eq('id', params.serviceId)
      .single();
    if (serviceError || !service) return { error: serviceError?.message ?? 'Storitev ni bila najdena.' };

    const d = new Date(params.startsAt);
    const serviceDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const { data: invoice, error: invoiceError } = await supabase
      .from('invoices')
      .insert({
        patient_id: params.patientId,
        appointment_id: params.appointmentId,
        service_date: serviceDate,
        ...(service.issuer_id ? { issuer_id: service.issuer_id } : {}),
      })
      .select('id')
      .single();
    if (invoiceError || !invoice) return { error: invoiceError?.message ?? 'Računa ni bilo mogoče ustvariti.' };

    const { error: lineError } = await supabase.from('invoice_lines').insert({
      invoice_id: invoice.id,
      position: 0,
      service_id: service.id,
      code: service.code,
      name: service.name,
      unit: (service.unit as string | null) ?? 'kos',
      vat_rate: service.vat_rate,
      quantity: 1,
      unit_price_eur: service.price_eur,
      discount_percent: 0,
    });
    if (lineError) {
      await supabase.from('invoices').delete().eq('id', invoice.id);
      return { error: lineError.message };
    }
    return { id: invoice.id as string };
  }

  return { services, savedServiceId, loading, isOwner: role === 'owner', rememberService, createInvoice };
}
