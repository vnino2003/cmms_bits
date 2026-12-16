import { apiUrl } from '@bsp/ui/api';

/**
 * docs/31: ask the server for the label PDF (one unit or a batch) and open it for printing. A preview records nothing;
 * a real print is recorded on each unit (a reprint carries the reason). Opened from a blob URL, never from scanned text.
 */
export async function openLabelsPdf(ids: string[], layout: 'single_50x30' | 'sheet_a4_3x8', reason: string, preview: boolean) {
  const win = window.open('', '_blank');
  const res = await fetch(apiUrl('/labels/print'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-bsp-request': '1' },
    body: JSON.stringify({ equipment_ids: ids, layout, reason, preview }),
  });
  if (!res.ok) {
    win?.close();
    let msg = 'The labels could not be printed.';
    try {
      msg = (await res.json()).error?.message ?? msg;
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  const url = URL.createObjectURL(await res.blob());
  if (win) win.location.href = url;
  else window.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
