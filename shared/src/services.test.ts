import { describe, expect, it } from 'vitest';
import { instrumentSuitability, serviceProfile, toCommonUnit, validateResult } from './index';

const base = { checklist_items: [], answers: [], references_count: 0, decision_rule: '', findings: 'Checked' };
const ver = { status: 'performed' as const, summary: 'Runs normally at three settings' };

describe('service profiles (docs/24)', () => {
  it('PM, repair and inspection do not get a calibration form by default', () => {
    for (const st of ['pm', 'repair', 'inspection']) {
      const p = serviceProfile(st);
      expect(p.measurements).toBe('optional');
      expect(p.kind).toBe('check');
      expect(p.conformity).toBe(false);
    }
    expect(serviceProfile('calibration')).toMatchObject({ measurements: 'required', kind: 'calibration_point', instruments: 'required' });
    expect(serviceProfile('electrical_safety')).toMatchObject({ measurements: 'required', kind: 'safety_test', instruments: 'required' });
  });
  it('a PM without measurements and without instruments is complete; an optional measurement needs only what it measures', () => {
    expect(validateResult({ ...base, service_type: 'pm', outcome: 'pass', readings: [], verification: ver })).toEqual([]);
    // No as-left, no setting, no instrument, no uncertainty asked of a PM check.
    expect(validateResult({ ...base, service_type: 'pm', outcome: 'pass', verification: ver, readings: [{ kind: 'check', parameter: 'Battery voltage', quantity: 'voltage', unit: 'V', as_found: '12.6', result: 'na' }] })).toEqual([]);
    const e = validateResult({ ...base, service_type: 'pm', outcome: 'pass', verification: ver, readings: [{ kind: 'check', parameter: 'Battery voltage', unit: 'V', as_found: '', result: 'pass' }] });
    expect(e).toContain('Measurement "Battery voltage" needs the value measured (or remove it)');
    expect(e).toContain('Measurement "Battery voltage" is judged pass but has no limit: enter the limit, or choose N/A');
  });
  it('rejects a measurement kind that does not belong to the service, and units of another quantity', () => {
    const e = validateResult({ ...base, service_type: 'pm', outcome: 'pass', verification: ver, readings: [{ kind: 'calibration_point', parameter: 'Flow', quantity: 'flow_rate', unit: 'mmHg', as_found: '10', result: 'na' }] });
    expect(e.some((x) => x.includes('does not belong to this service'))).toBe(true);
    expect(e).toContain('Measurement "Flow": mmHg is not a unit of Flow rate');
  });
  it('a required point that was not measured says why (N/A with a reason), never a blank pass', () => {
    const r = { kind: 'calibration_point' as const, parameter: 'Flow 25 mL/h', quantity: 'flow_rate', unit: 'mL/h', point_key: 'f25', required: true, result: 'na' as const, instrument_id: 'x' };
    expect(validateResult({ ...base, references_count: 1, service_type: 'calibration', outcome: 'measurements_only', readings: [r] })).toContain('Point "Flow 25 mL/h": say why it is not applicable');
    expect(validateResult({ ...base, references_count: 1, service_type: 'calibration', outcome: 'measurements_only', readings: [{ ...r, na_reason: 'Rate not used on this unit' }] })).toEqual([]);
  });
});

describe('instrument suitability (docs/24)', () => {
  const infusion = { tag: 'IDA-01', capabilities: [{ quantity: 'flow_rate', unit: 'mL/h', range_min: 1, range_max: 1000 }, { quantity: 'pressure', unit: 'mmHg', range_min: 0, range_max: 1500 }] };
  const esa = { tag: 'ESA-01', capabilities: [{ quantity: 'leakage_current', unit: 'µA', range_min: 0, range_max: 10000 }] };
  it('converts units of the same quantity only', () => {
    expect(toCommonUnit('flow_rate', '0.5', 'L/min')).toBe(30000);
    expect(toCommonUnit('flow_rate', '<0.1', 'mL/h')).toBeNull();
    expect(toCommonUnit('flow_rate', '10', 'mmHg')).toBeNull();
  });
  it('suitable when capability, range and certificate coverage agree', () => {
    expect(instrumentSuitability({ instrument: infusion, coveredQuantities: ['flow_rate', 'pressure'], measurement: { quantity: 'flow_rate', unit: 'mL/h', value: '100' } })).toEqual({ status: 'suitable', reasons: [] });
  });
  it('an infusion analyzer is not an electrical safety analyzer', () => {
    const s = instrumentSuitability({ instrument: infusion, coveredQuantities: ['flow_rate'], measurement: { quantity: 'leakage_current', unit: 'µA', value: '40' } });
    expect(s.status).toBe('unsuitable');
    expect(s.reasons[0]).toContain('not recorded as measuring Leakage current');
    expect(instrumentSuitability({ instrument: esa, coveredQuantities: ['leakage_current'], measurement: { quantity: 'leakage_current', unit: 'mA', value: '0.04' } }).status).toBe('suitable');
  });
  it('out of the recorded range, or not covered by the certificate, is unsuitable', () => {
    expect(instrumentSuitability({ instrument: infusion, coveredQuantities: ['flow_rate'], measurement: { quantity: 'flow_rate', unit: 'L/min', value: '2' } }).status).toBe('unsuitable');
    const c = instrumentSuitability({ instrument: infusion, coveredQuantities: ['flow_rate'], measurement: { quantity: 'pressure', unit: 'mmHg', value: '300' } });
    expect(c).toEqual({ status: 'unsuitable', reasons: ['The certificate in use does not cover Pressure'] });
  });
  it('missing data is "unverified" (reviewer confirms), neither silently suitable nor unusable', () => {
    expect(instrumentSuitability({ instrument: { tag: 'OLD-1', capabilities: [] }, coveredQuantities: null, measurement: { quantity: 'flow_rate', unit: 'mL/h', value: '100' } })).toEqual({ status: 'unverified', reasons: ['Capabilities not recorded', 'Certificate coverage not recorded'] });
    expect(instrumentSuitability({ instrument: infusion, coveredQuantities: ['flow_rate'], measurement: { quantity: null, unit: 'mL/h', value: '100' } }).status).toBe('unverified');
    expect(instrumentSuitability({ instrument: infusion, coveredQuantities: ['flow_rate'], measurement: { quantity: 'flow_rate', unit: 'mL/h', value: 'OL' } }).status).toBe('unverified');
  });
});
