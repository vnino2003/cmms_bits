<script setup lang="ts">
import { reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime } from '@bsp/ui/format';
import LocationSelect from './LocationSelect.vue';

/*
 * Where a company asset is and who answers for it (docs/26 §2):
 *  - location: a managed company place;
 *  - custodian: the staff member accountable for it (not a role; none = "unassigned");
 *  - holder: who physically has it right now (e.g. taken to a site), checked out and back in.
 * None of these is technical use: that is only what a technician records on a result.
 */
const props = defineProps<{ asset: any; canEdit: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { busy, error, ok, run } = useAction();
const opts = ref<{ staff: any[]; jobs: any[]; locations: any[] } | null>(null);
const dialog = ref<'' | 'move' | 'checkout'>('');
const f = reactive({ location_id: null as string | null, custodian_user_id: '', reason: '', holder_user_id: '', job_id: '', note: '' });
async function open(kind: 'move' | 'checkout') {
  if (!opts.value) opts.value = await api.get('/inventory/options');
  Object.assign(f, { location_id: props.asset.location_id ?? null, custodian_user_id: props.asset.custodian_user_id ?? '', reason: '', holder_user_id: '', job_id: '', note: '' });
  dialog.value = kind;
}
const save = () =>
  run(async () => {
    const body: Record<string, unknown> = { reason: f.reason };
    if ((f.location_id ?? null) !== (props.asset.location_id ?? null)) body.location_id = f.location_id;
    if ((f.custodian_user_id || null) !== (props.asset.custodian_user_id ?? null)) body.custodian_user_id = f.custodian_user_id || null;
    await api.patch(`/inventory/${props.asset.id}`, body);
    dialog.value = '';
    emit('changed');
  }, 'Saved; the change is kept in the movement history');
const checkout = () =>
  run(async () => {
    await api.post(`/inventory/${props.asset.id}/checkout`, { holder_user_id: f.holder_user_id, job_id: f.job_id || null, note: f.note });
    dialog.value = '';
    emit('changed');
  }, 'Handed out');
const checkin = () =>
  run(async () => {
    await api.post(`/inventory/${props.asset.id}/checkin`, {});
    emit('changed');
  }, 'Back in');
</script>

<template>
  <div class="space-y-2" data-asset-panel>
    <dl class="factlist">
      <div><dt>Asset tag</dt><dd class="font-mono">{{ asset.asset_tag }}</dd></div>
      <div><dt>Location</dt><dd>{{ asset.location_name ?? (asset.location_text ? `${asset.location_text} (not yet a managed location)` : 'Not recorded') }}</dd></div>
      <div><dt>Custodian</dt><dd>{{ asset.custodian_name ?? 'Unassigned' }}<span v-if="asset.custodian_name && asset.custodian_active === false" class="text-warn"> · account deactivated: assign another custodian</span></dd></div>
      <div><dt>Now with</dt><dd><template v-if="asset.holder_name">{{ asset.holder_name }} since {{ dateTime(asset.holder_since) }}<template v-if="asset.holder_job_number"> · for <RouterLink class="link" :to="`/jobs/${asset.holder_job_id}`">{{ asset.holder_job_number }}</RouterLink></template><template v-if="asset.holder_note"> · {{ asset.holder_note }}</template></template><template v-else>At its location</template></dd></div>
    </dl>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>
    <div v-if="canEdit" class="flex flex-wrap gap-2">
      <button class="btn btn-sm" type="button" data-move-asset @click="open('move')">Change location or custodian…</button>
      <button v-if="!asset.holder_user_id" class="btn btn-sm" type="button" @click="open('checkout')">Hand out…</button>
      <button v-else class="btn btn-sm" type="button" :disabled="busy" @click="checkin">Record it back</button>
    </div>

    <UiDialog :open="dialog === 'move'" title="Location and custodian" description="The custodian answers for the asset; it is not a login or a role. Each change is kept with its reason." @close="dialog = ''">
      <div><label class="label" for="as-loc">Location</label><LocationSelect id="as-loc" v-model="f.location_id" :locations="opts?.locations ?? []" can-add @added="(l) => opts?.locations.push(l)" /></div>
      <div><label class="label" for="as-cus">Custodian</label><select id="as-cus" v-model="f.custodian_user_id" class="input"><option value="">Unassigned</option><option v-for="u in opts?.staff ?? []" :key="u.id" :value="u.id">{{ u.full_name }}{{ u.position_title ? ` — ${u.position_title}` : '' }}</option></select></div>
      <div><label class="label" for="as-why">Reason <span class="font-normal text-ink-3">(optional)</span></label><input id="as-why" v-model="f.reason" class="input" /></div>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy" @click="save">Save</button></template>
    </UiDialog>
    <UiDialog :open="dialog === 'checkout'" title="Hand out" description="Who takes it now (e.g. to a hospital). This is not a record of use: the technician confirms actual use on the result." @close="dialog = ''">
      <div><label class="label" for="co-who">Taken by</label><select id="co-who" v-model="f.holder_user_id" class="input"><option value="" disabled>Choose…</option><option v-for="u in opts?.staff ?? []" :key="u.id" :value="u.id">{{ u.full_name }}</option></select></div>
      <div><label class="label" for="co-job">For job <span class="font-normal text-ink-3">(optional)</span></label><select id="co-job" v-model="f.job_id" class="input"><option value="">None</option><option v-for="j in opts?.jobs ?? []" :key="j.id" :value="j.id">{{ j.number }} · {{ j.client_name }}</option></select></div>
      <div><label class="label" for="co-note">Note</label><input id="co-note" v-model="f.note" class="input" /></div>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.holder_user_id" @click="checkout">Hand out</button></template>
    </UiDialog>
  </div>
</template>
