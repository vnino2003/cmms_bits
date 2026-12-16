import type { Queryable } from '../db/types';
import { conflict } from '../http/errors';
import type { CurrentUser } from '../http/context';

/** The asset record of an instrument (created with it), for instruments registered from the Reference instruments page. */
export async function createAssetForInstrument(q: Queryable, u: CurrentUser, instrumentId: string, at: Date) {
  const [ri] = await q.query<{ tag: string; description: string; manufacturer: string; model: string; serial_no: string }>('select * from reference_instruments where id = $1', [instrumentId]);
  const [taken] = await q.query('select 1 from inventory_items where lower(asset_tag) = lower($1)', [ri!.tag]);
  if (taken) throw conflict(`Asset tag ${ri!.tag} is already used by another asset`);
  const [row] = await q.query<{ id: string }>(
    `insert into inventory_items (asset_tag, name, category, manufacturer, model, serial_no, created_by, instrument_id) values ($1,$2,'reference_instrument',$3,$4,$5,$6,$7) returning id`,
    [ri!.tag, ri!.description, ri!.manufacturer, ri!.model, ri!.serial_no, u.id, instrumentId],
  );
  await q.query(`insert into inventory_status_events (item_id, from_status, to_status, reason, actor_user_id, at) values ($1,null,'in_service','Registered with the reference instrument',$2,$3)`, [row!.id, u.id, at]);
  return row!.id;
}

