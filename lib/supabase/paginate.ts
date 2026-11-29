/**
 * Paged Supabase reader so catalogue, supplier and moderation lists never truncate at PostgREST's 1,000-row cap.
 */
export async function fetchAllRows<T>(
  pageQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
  maxRows = 50000,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const out: T[] = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await pageQuery(from, from + pageSize - 1);
    if (error) return { data: out, error };
    const batch = data ?? [];
    out.push(...batch);
    if (batch.length < pageSize) break;
  }
  return { data: out, error: null };
}
