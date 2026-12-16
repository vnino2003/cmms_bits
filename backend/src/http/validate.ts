import type { ZodType } from 'zod';
import { z } from 'zod';
import { ApiError, fromZodError } from './errors';
import type { Ctx } from './context';

export async function body<T>(c: Ctx, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, 'bad_json', 'The request body must be JSON');
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw fromZodError(r.error);
  return r.data;
}

export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const text = (max = 2000) => z.string().trim().max(max);
export const reqText = (max = 2000) => z.string().trim().min(1, 'Required').max(max);

export function param(c: Ctx, name: string): string {
  const v = c.req.param(name) ?? '';
  if (!uuid.safeParse(v).success) throw new ApiError(404, 'not_found', 'Record not found');
  return v;
}
