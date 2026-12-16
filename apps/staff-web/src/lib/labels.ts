import type { ServiceType } from '@bsp/shared';

/**
 * Short service names for dense rows and phone lists (docs/29). The full names in
 * SERVICE_TYPE_LABEL (shared) stay on records, documents and forms.
 */
export const SERVICE_SHORT: Record<ServiceType, string> = {
  repair: 'Repair',
  pm: 'Preventive maintenance',
  inspection: 'Inspection',
  calibration: 'Calibration',
  electrical_safety: 'Electrical safety test',
  assessment: 'Assessment',
  other: 'Other service',
};
export const serviceShort = (t: string | null | undefined) => (t ? SERVICE_SHORT[t as ServiceType] ?? t : '');

/** "Manufacturer Model" for a unit, or a fallback. */
export const unitName = (j: { manufacturer?: string | null; model?: string | null }) => [j.manufacturer, j.model].filter(Boolean).join(' ') || 'Unit';

/** Queue item titles from the server read "JOB-… · calibration": show the service in words. */
export const readableTitle = (title: string) =>
  title
    .split(' · ')
    .map((part) => (part in SERVICE_SHORT ? SERVICE_SHORT[part as ServiceType] : part))
    .join(' · ');
