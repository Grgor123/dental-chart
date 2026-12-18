import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

export interface Practice {
  practiceId: string;
  practiceName: string;
  /** 'owner' manages users (Nastavitve → Uporabniki, migration 036). */
  role: 'owner' | 'staff';
  /** 'lab' = a dental lab's own account (migration 090) — gets the lab app. */
  kind: 'clinic' | 'lab';
}

// Resolves the signed-in user's own practice — the multi-tenancy
// counterpart to useAuth.ts's session. Every table's RLS policy already
// scopes rows to `practice_id = current_practice_id()` (see
// supabase/migrations/011_add_multi_tenancy.sql), so this hook's own query
// needs no explicit filter of its own: RLS on `practice_members` already
// restricts it to `user_id = auth.uid()`. Consumed app-wide via
// PracticeContext.tsx rather than called directly in every component that
// needs `practiceId`.
export function usePractice(session: Session | null) {
  const [practice, setPractice] = useState<Practice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Keyed on the user id, not the session object: Supabase hands out a new
  // session object whenever it refreshes the token — e.g. every time the tab
  // regains focus — and reloading here then blanked the whole signed-in app
  // (SignedInApp renders nothing while loading), remounting the current page
  // and dropping unsaved edits (an invoice draft, chart changes not yet
  // autosaved).
  const userId = session?.user.id ?? null;

  useEffect(() => {
    if (!userId) {
      setPractice(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    async function load() {
      const { data, error: fetchError } = await supabase
        .from('practice_members')
        .select('practice_id, role, practices(name, kind)')
        .eq('user_id', userId)
        .limit(1)
        .maybeSingle();
      if (cancelled) return;
      if (fetchError) {
        setError(fetchError.message);
        setLoading(false);
        return;
      }
      if (!data) {
        // Shouldn't happen — handle_new_user_practice() provisions a
        // practice atomically with every new auth.users row — but fail
        // with a clear message rather than silently rendering a broken
        // patient list if it ever does.
        setError('Ta uporabniški račun ni povezan z nobeno ordinacijo.');
        setLoading(false);
        return;
      }
      type Row = { name: string; kind: string };
      const practices = data.practices as unknown as Row | Row[] | null;
      const row = Array.isArray(practices) ? practices[0] : practices;
      const practiceName = row?.name;
      setPractice({
        practiceId: data.practice_id as string,
        practiceName: practiceName ?? '',
        role: data.role === 'owner' ? 'owner' : 'staff',
        kind: row?.kind === 'lab' ? 'lab' : 'clinic',
      });
      setLoading(false);
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  return { practice, loading, error };
}
