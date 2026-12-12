import { z } from 'zod';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createClient } from '@/lib/supabase/server';

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return problem(422, 'INVALID_INPUT', 'Invalid RFQ ID.');
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return problem(403, 'FORBIDDEN');

  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return problem(401, 'UNAUTHENTICATED');

  const { data, error } = await sb.rpc('ops_v1_review_rfq', { p_rfq_id: id });
  if (error?.message === 'WORKFLOW_DISABLED') return problem(503, 'WORKFLOW_DISABLED');
  return error ? problemFromDb(error) : json(data);
}
