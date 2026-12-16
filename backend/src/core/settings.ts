import type { Queryable } from '../db/types';

/** Provider policy settings. Every default here is a placeholder to be confirmed by the provider. */
export const DEFAULT_SETTINGS = {
  provider_name: 'Service Provider (set in Settings)',
  provider_address: 'Address not set',
  provider_contact: '',
  corporate_site_url: '',
  vat_rate_bp: 1200,
  quotation_validity_days: 30,
  /**
   * Quotation pricing approval (docs/18 §4). Ordinary quotations are issued directly by the coordinator.
   * A Service manager approves first when:
   * - `quotation_internal_approval_required` is on (every quotation), or
   * - the discount exceeds `quotation_approval_discount_pct` of the subtotal (0 = no discount check), or
   * - the total reaches `quotation_approval_total_cents` (0 = no amount check), or
   * - the coordinator asks for approval (a controlled situation they judge needs it).
   */
  quotation_internal_approval_required: false,
  quotation_approval_discount_pct: 10,
  quotation_approval_total_cents: 0,
  allow_self_review_exception: false,
  report_due_hours: 48,
  receipt_reminder_days: 3,
  receipt_exception_after_days: 10,
  /**
   * Connected (hospital-integration) cases: does normal closure also need the client-signed completion
   * form? Default yes: an electronic API receipt is NOT treated as the new physical signature unless the
   * provider and the hospital explicitly agree otherwise (COORDINATION P4; docs/09 §7).
   */
  integrated_closure_requires_signed_form: true,
  /**
   * Pickups (docs/25 §7): may the person who collected a unit also confirm its receipt at the workshop? Off: allowed
   * for small teams, with the reason recorded on the task (two separate events either way). On: another receiving
   * staff member must confirm it. To be confirmed by the provider.
   */
  pickup_independent_receiving_required: false,
  /**
   * docs/28, docs/34: the signed client evidence that acknowledges the work: always the Service Sheet (signed at the
   * visit, reviewed by a second person — "Signed Service Sheet review"). The earlier generic completion form is retired;
   * the key is kept only so stored settings still load. An accepted earlier form on a job stays valid as history.
   */
  work_acknowledgment_evidence: 'service_sheet',
  /** Service Sheet template: set when the company approves its own form (reference printed on the sheet). */
  service_sheet_template_approved: false,
  service_sheet_template_ref: '',
  /**
   * Issued documents before normal closure (service-sheet path): delivery = sent to the client from Messages, or a
   * recorded receipt. Client acknowledgment of receipt is required only when this company setting (or an agreement
   * handled as an exception) asks for it. Sent is never treated as received.
   */
  document_delivery_required_for_closure: true,
  document_receipt_required_for_closure: false,
};
export type Settings = typeof DEFAULT_SETTINGS;
export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

export async function getSettings(q: Queryable): Promise<Settings> {
  const rows = await q.query<{ key: string; value: unknown }>('select key, value from settings');
  const out = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  for (const r of rows) if (r.key in out) out[r.key] = r.value;
  return out as Settings;
}
