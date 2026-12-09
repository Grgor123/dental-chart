// PostgREST returns at most 1000 rows per request. These helpers read a
// whole result in pages and split long `.in()` lists into batches, so a big
// practice never loses rows silently (code review round 8).

const PAGE = 1000;
const IN_BATCH = 200;

interface PageResult<T> {
  data: T[] | null;
  error: { message: string } | null;
}

/** Runs `page(from, to)` until a short page comes back. The query must have a
 *  stable order (e.g. `.order('id')`), or rows can repeat or go missing. */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<PageResult<T>>
): Promise<{ data: T[]; error: string | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) return { data: rows, error: error.message };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return { data: rows, error: null };
  }
}

/** `fetchAllRows` for each batch of `values` (for `.in()` filters). */
export async function fetchAllRowsIn<T>(
  values: string[],
  page: (batch: string[], from: number, to: number) => PromiseLike<PageResult<T>>
): Promise<{ data: T[]; error: string | null }> {
  const rows: T[] = [];
  for (let i = 0; i < values.length; i += IN_BATCH) {
    const batch = values.slice(i, i + IN_BATCH);
    const result = await fetchAllRows<T>((from, to) => page(batch, from, to));
    if (result.error) return { data: rows, error: result.error };
    rows.push(...result.data);
  }
  return { data: rows, error: null };
}
