import { z } from 'zod';
import { json, problem } from '@/lib/api/problem';
import { createClient } from '@/lib/supabase/server';

const uuid = z.string().uuid();
const limit = z.coerce.number().int().min(1).max(100).default(25);
const historyCursor = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine((value) => value.length < 19 || value <= '9223372036854775807');
const idempotencyKey = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const expectedVersion = z.number().int().min(1).max(2147483647);
const assignment = z.object({ expectedVersion, assigneeId: uuid.nullable() }).strict();
const nomination = z.object({ expectedVersion, supplierId: uuid }).strict();
const freight = z.object({
  expectedVersion,
  rateId: uuid,
  parcel: z.object({
    weightG: z.number().int().min(1).max(999999),
    lengthCm: z.number().int().min(1).max(999),
    widthCm: z.number().int().min(1).max(999),
    heightCm: z.number().int().min(1).max(999),
    postcode: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 -]{0,15}$/),
    standardGoods: z.literal(true),
  }).strict(),
}).strict();
const transition = z.object({
  expectedVersion,
  status: z.enum(['ready', 'in_progress', 'blocked', 'completed', 'cancelled']),
}).strict();

const errors: Record<string, [number, string]> = {
  WORKFLOW_DISABLED: [503, 'Departmental workflow is disabled.'],
  FORBIDDEN: [403, 'This operation requires staff access and the applicable permissions.'],
  NOT_FOUND: [404, 'Task not found.'],
  INVALID_INPUT: [422, 'Invalid workflow request.'],
  INVALID_ASSIGNEE: [422, 'The assignee is outside the required department or scope.'],
  VERSION_CONFLICT: [409, 'The task has changed. Reload it before retrying.'],
  IDEMPOTENCY_CONFLICT: [409, 'The idempotency key has already been used for a different request.'],
  INVALID_TRANSITION: [409, 'The task cannot move to that status.'],
  MISSING_DEPENDENCY: [409, 'Complete the predecessor tasks first.'],
  DOMAIN_OUTCOME_REQUIRED: [409, 'The required departmental outcome has not been verified.'],
};

function invalid() {
  return problem(422, 'INVALID_INPUT', 'Check the path, query, request body and Idempotency-Key.');
}

function workflowResponse(result: { data: unknown; error: { message: string; code: string } | null }) {
  if (!result.error) return json(result.data);
  const code = result.error.message;
  const mapped = Object.hasOwn(errors, code) ? errors[code] : undefined;
  if (mapped) return problem(mapped[0], code, mapped[1]);
  console.error('[operations/workflow]', result.error.code);
  return problem(500, 'INTERNAL', 'Could not process the workflow request.');
}

type Context = { params: Promise<{ path?: string[] }> };

export async function GET(request: Request, { params }: Context) {
  const { path = [] } = await params;
  const [taskId, action] = path;
  if (path.length > 2 || (action && action !== 'history')) return problem(404, 'NOT_FOUND');
  if (taskId && !uuid.safeParse(taskId).success) return invalid();

  const query = new URL(request.url).searchParams;
  const pageSize = limit.safeParse(query.get('limit') ?? undefined);
  const cursor = query.get('cursor');
  const mode = action === 'history' ? 'history' : taskId ? 'get' : 'list';
  if (!pageSize.success || (cursor !== null && (
    mode === 'get' || !(mode === 'history' ? historyCursor : uuid).safeParse(cursor).success
  ))) return invalid();

  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return problem(401, 'UNAUTHENTICATED');
  return workflowResponse(await sb.rpc('ops_v1_read_tasks', {
    p_mode: mode,
    p_id: taskId ?? null,
    p_after: mode === 'list' ? cursor : null,
    p_before: mode === 'history' ? cursor : null,
    p_limit: pageSize.data,
  }));
}

export async function POST(request: Request, { params }: Context) {
  const { path = [] } = await params;
  const [taskId, action] = path;
  if (path.length !== 2 || (action !== 'assign' && action !== 'transition' && action !== 'nominate' && action !== 'freight')) return problem(404, 'NOT_FOUND');
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return problem(403, 'FORBIDDEN');

  const key = idempotencyKey.safeParse(request.headers.get('idempotency-key'));
  if (!uuid.safeParse(taskId).success || !key.success) return invalid();
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return invalid();
  const body: unknown = await request.json().catch(() => null);
  const parsed = action === 'assign' ? assignment.safeParse(body)
    : action === 'freight' ? freight.safeParse(body)
    : action === 'nominate' ? nomination.safeParse(body) : transition.safeParse(body);
  if (!parsed.success) return invalid();

  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return problem(401, 'UNAUTHENTICATED');
  if ('rateId' in parsed.data) {
    return workflowResponse(await sb.rpc('ops_v1_freight', {
      p_id: taskId,
      p_expected_version: parsed.data.expectedVersion,
      p_key: key.data,
      p_rate: parsed.data.rateId,
      p_parcel: parsed.data.parcel,
    }));
  }
  if ('supplierId' in parsed.data) {
    return workflowResponse(await sb.rpc('ops_v1_nominate_supplier', {
      p_id: taskId,
      p_expected_version: parsed.data.expectedVersion,
      p_key: key.data,
      p_supplier: parsed.data.supplierId,
    }));
  }
  return workflowResponse(await sb.rpc('ops_v1_mutate_task', {
    p_id: taskId,
    p_action: action,
    p_expected_version: parsed.data.expectedVersion,
    p_key: key.data,
    p_assignee: 'assigneeId' in parsed.data ? parsed.data.assigneeId : null,
    p_status: 'status' in parsed.data ? parsed.data.status : null,
  }));
}
