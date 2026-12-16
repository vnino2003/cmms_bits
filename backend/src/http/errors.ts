import type { ZodError } from 'zod';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
    readonly details?: string[],
  ) {
    super(message);
  }
}

export const notFound = (what = 'Record') => new ApiError(404, 'not_found', `${what} not found`);
export const forbidden = (msg = 'You do not have permission to do that') => new ApiError(403, 'forbidden', msg);
export const conflict = (msg: string, code = 'conflict') => new ApiError(409, code, msg);
export const invalid = (msg: string, fields?: Record<string, string>, details?: string[]) => new ApiError(422, 'validation', msg, fields, details);

export function fromZodError(err: ZodError): ApiError {
  const fields: Record<string, string> = {};
  for (const issue of err.issues) fields[issue.path.join('.') || '_'] ??= issue.message;
  return new ApiError(422, 'validation', 'Some fields need attention', fields);
}

interface PgLikeError {
  message?: string;
  detail?: string;
  code?: string;
  constraint?: string;
}

/** Database errors become safe API errors; unknown errors never leak their text. */
export function fromDbError(err: unknown): ApiError | null {
  const e = err as PgLikeError;
  if (typeof e?.message === 'string' && e.message.startsWith('BSP:')) return new ApiError(409, e.message.slice(4), e.detail || 'Request could not be completed');
  if (e?.code === '23505') {
    const c = e.constraint ?? '';
    if (c.includes('email')) return conflict('An account with that email already exists', 'duplicate_email');
    if (c.includes('serial')) return conflict('This client already has a unit of that model with that serial number', 'duplicate_serial');
    if (c.includes('documents_live')) return conflict('A live document of this kind already exists for this job; amend it instead', 'duplicate_document');
    if (c.includes('idempotency')) return conflict('This request was already submitted', 'duplicate_submission');
    return conflict('That record already exists');
  }
  if (e?.code === '23503') return new ApiError(422, 'validation', 'A referenced record does not exist');
  if (['23514', '22P02', '22007', '22008'].includes(e?.code ?? '')) return new ApiError(422, 'validation', 'Some values are invalid');
  return null;
}
