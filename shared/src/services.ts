import type { ServiceType } from './domain';

/**
 * Service-aware work orders (docs/24). One work-order layout, tailored per service: which sections appear, what
 * a measurement looks like, what is required, optional or not applicable. The same profile drives the technician
 * screen, the server validation and the generated document, so the three never disagree.
 */

/** How a measurement is recorded. A PM check is not a calibration point and not a safety test. */
export const MEASUREMENT_KINDS = ['calibration_point', 'safety_test', 'check'] as const;
export type MeasurementKind = (typeof MEASUREMENT_KINDS)[number];

/**
 * Measured quantities with the units a value may be typed in. `factor` converts to the first unit of the list
 * (scale only), so a range can be compared across units of the SAME quantity. `other` has no units and no
 * automatic comparison.
 */
export const QUANTITIES = {
  flow_rate: { label: 'Flow rate', units: { 'mL/h': 1, 'L/min': 60000 } },
  volume: { label: 'Volume', units: { mL: 1, L: 1000 } },
  pressure: { label: 'Pressure', units: { mmHg: 1, kPa: 7.50062, cmH2O: 0.735559 } },
  temperature: { label: 'Temperature', units: { '°C': 1 } },
  humidity: { label: 'Relative humidity', units: { '%RH': 1 } },
  spo2: { label: 'Oxygen saturation (SpO2)', units: { '%': 1 } },
  heart_rate: { label: 'Heart / pulse rate', units: { bpm: 1 } },
  energy: { label: 'Energy', units: { J: 1 } },
  voltage: { label: 'Voltage', units: { V: 1, mV: 0.001 } },
  current: { label: 'Current', units: { A: 1, mA: 0.001 } },
  protective_earth_resistance: { label: 'Protective earth resistance', units: { 'Ω': 1, 'mΩ': 0.001 } },
  insulation_resistance: { label: 'Insulation resistance', units: { 'MΩ': 1 } },
  leakage_current: { label: 'Leakage current', units: { 'µA': 1, mA: 1000 } },
  time: { label: 'Time', units: { s: 1, ms: 0.001, min: 60 } },
  mass: { label: 'Mass', units: { g: 1, kg: 1000 } },
  sound_level: { label: 'Sound level', units: { 'dB(A)': 1 } },
  other: { label: 'Other (no automatic check)', units: {} as Record<string, number> },
} as const satisfies Record<string, { label: string; units: Record<string, number> }>;
export type QuantityKey = keyof typeof QUANTITIES;
export const QUANTITY_KEYS = Object.keys(QUANTITIES) as QuantityKey[];
export const unitsOf = (q: string): string[] => Object.keys((QUANTITIES as Record<string, { units: Record<string, number> }>)[q]?.units ?? {});

/** A value in the quantity's first unit, or null when it cannot be compared automatically. */
export function toCommonUnit(quantity: string, value: string | number | null | undefined, unit: string): number | null {
  const q = (QUANTITIES as Record<string, { units: Record<string, number> }>)[quantity];
  const f = q?.units[unit];
  if (f === undefined || value === null || value === undefined) return null;
  const s = String(value).trim().replace(',', '.');
  if (!/^[-+]?\d+(\.\d+)?$/.test(s)) return null; // "<0.1", "OL", text: never guessed
  return Number(s) * f;
}

export type Need = 'required' | 'optional' | 'none';
export interface ServiceProfile {
  /** Measurements: required (the service IS measuring), optional (only when actually measured). */
  measurements: Exclude<Need, 'none'>;
  kind: MeasurementKind;
  /** Reference/test instruments: required for every measurement, or only when something was measured. */
  instruments: 'required' | 'when_measured';
  verification: boolean;
  parts: 'fitted' | 'replaced' | 'none';
  limitations: Need;
  /** Decision rule, uncertainty and accreditation scope items (conformity statements). */
  conformity: boolean;
  labels: { findings: string; findingsHint: string; work: string; readingsStep: string; reading: string; add: string; help: string };
}

const optionalCheck = (labels: ServiceProfile['labels'], o: Partial<ServiceProfile> = {}): ServiceProfile => ({
  measurements: 'optional',
  kind: 'check',
  instruments: 'when_measured',
  verification: false,
  parts: 'none',
  limitations: 'optional',
  conformity: false,
  labels,
  ...o,
});

export const SERVICE_PROFILES: Record<ServiceType, ServiceProfile> = {
  calibration: {
    measurements: 'required',
    kind: 'calibration_point',
    instruments: 'required',
    verification: false,
    parts: 'none',
    limitations: 'optional',
    conformity: true,
    labels: {
      findings: 'Condition as received',
      findingsHint: 'Condition of the unit when received, and anything affecting the calibration',
      work: 'Adjustments made',
      readingsStep: 'Measurement points',
      reading: 'Point',
      add: 'Add measurement point',
      help: 'For each point: the setting, the value as found, the value as left after any adjustment, the limit from the method, the reference instrument used and the result.',
    },
  },
  electrical_safety: {
    measurements: 'required',
    kind: 'safety_test',
    instruments: 'required',
    verification: false,
    parts: 'none',
    limitations: 'optional',
    conformity: true,
    labels: {
      findings: 'Condition and observations',
      findingsHint: 'Class of the unit, applied parts, visible damage to cord or plug',
      work: 'Notes on how the tests were done',
      readingsStep: 'Safety tests',
      reading: 'Test',
      add: 'Add test',
      help: 'For each test: the measured value and unit, the limit it is judged against, the analyzer used and the result.',
    },
  },
  pm: optionalCheck(
    {
      findings: 'Condition found',
      findingsHint: 'Condition of the unit before maintenance, and any fault found',
      work: 'Maintenance performed',
      readingsStep: 'Measurements (only if taken)',
      reading: 'Measurement',
      add: 'Add a measurement',
      help: 'Only if you measured something during the maintenance (for example a battery voltage or a flow check). Otherwise skip this step.',
    },
    { verification: true, parts: 'replaced' },
  ),
  repair: optionalCheck(
    {
      findings: 'Diagnosis / findings',
      findingsHint: 'What caused the reported fault',
      work: 'Corrective work performed',
      readingsStep: 'Measurements (only if taken)',
      reading: 'Measurement',
      add: 'Add a measurement',
      help: 'Only if you measured something to diagnose or verify the repair. Otherwise skip this step.',
    },
    { verification: true, parts: 'fitted' },
  ),
  inspection: optionalCheck({
    findings: 'Observations',
    findingsHint: 'What you observed during the assigned checks',
    work: 'Checks performed',
    readingsStep: 'Measurements (only if applicable)',
    reading: 'Measurement',
    add: 'Add a measurement',
    help: 'Only measurements the checks call for. Otherwise skip this step.',
  }),
  assessment: optionalCheck(
    {
      findings: 'What you found',
      findingsHint: 'Condition of the unit and the fault, as found',
      work: 'Checks you performed (no repair under this job)',
      readingsStep: 'Measurements (only if taken)',
      reading: 'Measurement',
      add: 'Add a measurement',
      help: 'Only if you measured something to diagnose the fault. Otherwise skip this step.',
    },
    { limitations: 'none' }, // the assessment has its own required limitations field (docs/23)
  ),
  other: optionalCheck(
    {
      findings: 'Findings',
      findingsHint: 'Condition of the unit and anything found',
      work: 'Work performed',
      readingsStep: 'Measurements (only if taken)',
      reading: 'Measurement',
      add: 'Add a measurement',
      help: 'Only if you measured something. Otherwise skip this step.',
    },
    { parts: 'fitted' },
  ),
};
export const serviceProfile = (st: string): ServiceProfile => SERVICE_PROFILES[st as ServiceType] ?? SERVICE_PROFILES.other;

/** A measurement point required by a service checklist template (docs/24): the values are entered on the job. */
export interface MeasurementPoint {
  key: string;
  label: string;
  quantity: QuantityKey;
  unit: string;
  nominal?: string;
  limit_text?: string;
  required: boolean;
}

/* ------------------------------------------------------------------ instrument suitability */

export interface InstrumentCapability { quantity: string; unit: string; range_min: number | string | null; range_max: number | string | null }
export interface SuitabilityInput {
  instrument: { tag: string; capabilities: InstrumentCapability[] };
  /** Quantities the certificate in use covers; null = coverage not recorded (older certificates). */
  coveredQuantities: string[] | null;
  measurement: { quantity?: string | null; unit?: string; value?: string | null };
}
export type SuitabilityStatus = 'suitable' | 'unverified' | 'unsuitable';
export interface Suitability { status: SuitabilityStatus; reasons: string[] }

/**
 * What the recorded data can and cannot show about an instrument for one measurement. It is a screen of the
 * recorded capability and certificate coverage, not proof of metrological suitability:
 *  - unsuitable: the instrument's recorded capabilities exclude the quantity, the value is outside the recorded
 *    range, or the certificate's recorded coverage excludes the quantity (hard rules, enforced by the server);
 *  - unverified: something needed for the check is not recorded (no capabilities, coverage not recorded,
 *    measurement type not stated, value or unit not comparable): the Technical reviewer must confirm it;
 *  - suitable: capability, range (where comparable) and certificate coverage agree.
 */
export function instrumentSuitability(x: SuitabilityInput): Suitability {
  const { instrument: i, coveredQuantities: cov, measurement: m } = x;
  const q = m.quantity && m.quantity !== 'other' ? m.quantity : null;
  const label = q ? (QUANTITIES as Record<string, { label: string }>)[q]?.label ?? q : null;
  const unverified: string[] = [];
  if (!q) return { status: 'unverified', reasons: ['Measurement type not stated: suitability cannot be checked automatically'] };
  if (!i.capabilities.length) unverified.push('Capabilities not recorded');
  else {
    const caps = i.capabilities.filter((c) => c.quantity === q);
    if (!caps.length) return { status: 'unsuitable', reasons: [`${i.tag} is not recorded as measuring ${label}`] };
    const v = m.value != null && m.unit ? toCommonUnit(q, m.value, m.unit) : null;
    if (v === null) {
      if (m.value != null && String(m.value).trim()) unverified.push('Value or unit cannot be compared with the recorded range');
    } else {
      const inRange = caps.some((c) => {
        const lo = c.range_min === null || c.range_min === '' ? null : toCommonUnit(q, c.range_min, c.unit);
        const hi = c.range_max === null || c.range_max === '' ? null : toCommonUnit(q, c.range_max, c.unit);
        return (lo === null || v >= lo) && (hi === null || v <= hi);
      });
      if (!inRange) {
        const r = caps.map((c) => `${c.range_min ?? '…'}–${c.range_max ?? '…'} ${c.unit}`).join(', ');
        return { status: 'unsuitable', reasons: [`${m.value} ${m.unit} is outside the recorded range of ${i.tag} (${r})`] };
      }
      if (caps.every((c) => (c.range_min === null || c.range_min === '') && (c.range_max === null || c.range_max === ''))) unverified.push(`Range for ${label} not recorded`);
    }
  }
  if (cov === null) unverified.push('Certificate coverage not recorded');
  else if (!cov.includes(q)) return { status: 'unsuitable', reasons: [`The certificate in use does not cover ${label}`] };
  return unverified.length ? { status: 'unverified', reasons: unverified } : { status: 'suitable', reasons: [] };
}
