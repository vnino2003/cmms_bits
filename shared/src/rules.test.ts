import { describe, expect, it } from 'vitest';
import { checkCertificateOn, computeQuoteTotals, jobTransition, parsePesoToCents, quoteAcceptable, standingOutcome, validateResult } from './rules';

describe('quotation arithmetic', () => {
  it('computes exact centavo totals with VAT on the discounted amount', () => {
    const t = computeQuoteTotals([{ qty: 10, unit_price_cents: 250000 }, { qty: 1, unit_price_cents: 99999 }], 10000, 1200);
    expect(t.subtotal_cents).toBe(2599999);
    expect(t.taxable_cents).toBe(2589999);
    expect(t.vat_cents).toBe(310800); // 310799.88 rounded half-up
    expect(t.total_cents).toBe(2900799);
  });
  it('rejects fractional quantities and excessive discounts', () => {
    expect(() => computeQuoteTotals([{ qty: 1.5, unit_price_cents: 100 }], 0, 1200)).toThrow();
    expect(() => computeQuoteTotals([{ qty: 1, unit_price_cents: 100 }], 101, 1200)).toThrow();
  });
  it('parses peso text', () => {
    expect(parsePesoToCents('1,500.5')).toBe(150050);
    expect(() => parsePesoToCents('1.555')).toThrow();
  });
});

describe('reference certificate validity on the service date', () => {
  const cert = { calibration_date: '2026-01-10', valid_until_stated: null, provider_due_date: '2027-01-10', status: 'active' as const };
  it('accepts a date inside the window and uses the earlier due date', () => {
    expect(checkCertificateOn(cert, '2026-06-01')).toEqual({ ok: true, due: '2027-01-10' });
    expect(checkCertificateOn({ ...cert, valid_until_stated: '2026-12-31' }, '2027-01-05').ok).toBe(false);
  });
  it('rejects work dated before calibration or after expiry, and invalidated certificates', () => {
    expect(checkCertificateOn(cert, '2026-01-09')).toMatchObject({ ok: false, reason: 'not_yet_calibrated' });
    expect(checkCertificateOn(cert, '2027-01-11')).toMatchObject({ ok: false, reason: 'expired' });
    expect(checkCertificateOn({ ...cert, status: 'invalidated' }, '2026-06-01')).toMatchObject({ ok: false, reason: 'invalidated' });
    expect(checkCertificateOn({ ...cert, provider_due_date: null }, '2026-06-01')).toMatchObject({ ok: false, reason: 'no_due_date' });
  });
});

describe('quotation acceptance', () => {
  it('refuses expired and non-issued revisions', () => {
    expect(quoteAcceptable({ status: 'issued', valid_until: '2026-12-01' }, '2026-12-02').ok).toBe(false);
    expect(quoteAcceptable({ status: 'superseded', valid_until: '2027-01-01' }, '2026-12-02').ok).toBe(false);
    expect(quoteAcceptable({ status: 'issued', valid_until: '2026-12-02' }, '2026-12-02').ok).toBe(true);
  });
});

describe('job state machine and outcomes', () => {
  it('allows only defined transitions', () => {
    expect(jobTransition('submit', 'in_progress')).toBe('awaiting_review');
    expect(jobTransition('close', 'awaiting_review')).toBeNull();
    expect(jobTransition('resume', 'on_hold')).toBe('previous');
    expect(jobTransition('cancel', 'in_progress')).toBeNull();
  });
  it('a newer unreviewed pass does not mask a reviewed failure', () => {
    expect(
      standingOutcome([
        { outcome: 'fail', status: 'approved', version: 1 },
        { outcome: 'pass', status: 'submitted', version: 2 },
      ]),
    ).toBe('fail');
  });
});

describe('result validation', () => {
  const base = { service_type: 'calibration', checklist_items: [], answers: [], references_count: 1, decision_rule: 'Per procedure limits', findings: 'ok' };
  it('blocks a pass with a failed reading and calibration without as-found or reference', () => {
    expect(validateResult({ ...base, outcome: 'pass', readings: [{ parameter: 'Flow', unit: 'mL/h', as_found: '98', as_left: '100', result: 'fail' }] })).toContain(
      'A failed checklist item or reading cannot be recorded with a passing outcome',
    );
    const e = validateResult({ ...base, outcome: 'pass', references_count: 0, readings: [{ parameter: 'Flow', unit: 'mL/h' }] });
    expect(e.some((x) => x.includes('as-found'))).toBe(true);
    expect(e.some((x) => x.includes('reference instrument'))).toBe(true);
  });
  it('requires required checklist items', () => {
    const e = validateResult({ ...base, service_type: 'pm', outcome: 'pass', readings: [], checklist_items: [{ key: 'a', label: 'Alarm test', kind: 'check', required: true }] });
    expect(e).toContain('Checklist item "Alarm test" is required');
  });
});

describe('service assessment decisions (docs/11)', () => {
  const base = { checklist_items: [], answers: [], readings: [], references_count: 1, decision_rule: 'Simple acceptance per IEC 62353 limits', findings: 'Checked' };
  it('D4: an electrical safety test needs measured value, limit, result and the test instrument', () => {
    const e = validateResult({ ...base, service_type: 'electrical_safety', outcome: 'pass', references_count: 0, readings: [{ parameter: 'Protective earth resistance', unit: 'Ω' }] });
    expect(e).toContain('Test "Protective earth resistance" needs the measured value');
    expect(e).toContain('Test "Protective earth resistance" needs the limit it is judged against');
    expect(e).toContain('Reading "Protective earth resistance" is not assessed yet: choose Pass, Fail or N/A');
    expect(e).toContain('Test "Protective earth resistance": choose the instrument that measured it');
    expect(e.some((x) => x.includes('test instrument'))).toBe(true);
    const ok = validateResult({ ...base, service_type: 'electrical_safety', outcome: 'pass', readings: [{ parameter: 'Protective earth resistance', unit: 'Ω', as_found: '0.12', limit_text: '≤ 0.3 Ω', result: 'pass', instrument_id: 'esa-1' }] });
    expect(ok).toEqual([]);
    expect(validateResult({ ...base, service_type: 'electrical_safety', outcome: 'pass', decision_rule: '', readings: [{ parameter: 'Leakage', unit: 'µA', as_found: '40', limit_text: '≤ 500 µA', result: 'pass' }] })).toContain('A pass/fail statement needs the decision rule from the test method');
  });
  it('D1: repair and PM results state the post-service verification', () => {
    expect(validateResult({ ...base, service_type: 'repair', outcome: 'pass' })).toContain('State the post-service verification (performed, not applicable or not performed)');
    expect(validateResult({ ...base, service_type: 'pm', outcome: 'pass', verification: { status: 'performed', summary: '' } })).toContain('Describe the verification performed and its result');
    expect(validateResult({ ...base, service_type: 'pm', outcome: 'pass', verification: { status: 'not_applicable', reason: '' } })).toContain('Give the reason the verification was not performed or does not apply');
    expect(validateResult({ ...base, service_type: 'repair', outcome: 'pass', verification: { status: 'performed', summary: 'Functional test at 3 settings, all within manufacturer limits' } })).toEqual([]);
    // Not needed when the work itself was not performed, nor for other service types.
    expect(validateResult({ ...base, service_type: 'repair', outcome: 'not_performed' })).toEqual([]);
    expect(validateResult({ ...base, service_type: 'inspection', outcome: 'pass' })).toEqual([]);
  });
});
