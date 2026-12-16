import { formatPeso } from '@bsp/shared';

export const peso = (cents: number | null | undefined) => (cents == null ? '—' : formatPeso(Number(cents)));
export const label = (s: string | null | undefined) => (s ? s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '—');
/** A date-only value as written; a timestamp as its date in Manila (not the UTC date). */
export const date = (v: string | null | undefined) => {
  if (!v) return '—';
  const s = String(v);
  return s.length > 10 && s.includes('T') ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(s)) : s.slice(0, 10);
};
export const dateTime = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
export const equipmentName = (r: { manufacturer?: string; model?: string; serial_no?: string; asset_tag?: string }) =>
  `${r.manufacturer ?? ''} ${r.model ?? ''}`.trim() + (r.serial_no ? ` · SN ${r.serial_no}` : '') + (r.asset_tag ? ` · ${r.asset_tag}` : '');
