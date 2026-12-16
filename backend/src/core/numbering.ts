import { formatDocNumber } from '@bsp/shared';
import type { Queryable } from '../db/types';

export const PREFIX = {
  request: 'SR',
  quotation: 'QTN',
  job: 'JOB',
  visit: 'VIS',
  complaint: 'CMP',
  calibration_certificate: 'CAL',
  test_report: 'TST',
  service_report: 'SRV',
  service_summary: 'SUM',
  receiving_slip: 'RCV',
  quotation_doc: 'QDOC',
  completion_acknowledgment: 'ACK',
  completion_form: 'CF',
  service_sheet: 'SS',
  training_session: 'TRN',
  unit_movement: 'MOV',
} as const;

/** Gap-free yearly sequence per key, safe under concurrency (row lock via upsert). */
export async function nextNumber(q: Queryable, key: keyof typeof PREFIX, at: Date): Promise<string> {
  const year = at.getUTCFullYear();
  const [row] = await q.query<{ value: number }>(
    `insert into counters (key, year, value) values ($1, $2, 1)
     on conflict (key, year) do update set value = counters.value + 1 returning value`,
    [key, year],
  );
  return formatDocNumber(PREFIX[key], year, row!.value);
}
