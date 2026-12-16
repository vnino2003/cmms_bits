<script setup lang="ts">
/*
 * Register a client unit. The site and department lists come from the chosen client only, so a unit
 * cannot be filed under another hospital (the server checks the same). A duplicate (same client, model
 * and serial) links to the existing record. The same model and serial under ANOTHER client needs an
 * explicit confirmation. The model comes from the catalog picker, which can add a missing entry (docs/18 §6).
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api, ApiError } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import ModelPicker, { type ModelChoice } from './ModelPicker.vue';

const props = defineProps<{ clientId?: string }>();
const emit = defineEmits<{ registered: [id: string] }>();
const clients = ref<any[]>([]);
const org = ref<any | null>(null);
const model = ref<ModelChoice>({ model_id: '', manufacturer_name: '', model_name: '', category: '', confirm_new: false });
const dupCatalog = ref<{ what: string; names: string[] } | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const duplicateId = ref<string | null>(null);
const needConfirm = ref(false);
const done = ref<string | null>(null);
const f = reactive({ client_org_id: props.clientId ?? '', site_id: '', department_id: '', serial_no: '', asset_tag: '', description: '', confirm_other_client: false });

async function loadOrg() {
  org.value = f.client_org_id ? await api.get(`/clients/${f.client_org_id}`) : null;
  f.site_id = org.value?.sites.length === 1 ? org.value.sites[0].id : '';
  f.department_id = '';
}
onMounted(async () => {
  if (!props.clientId) clients.value = (await api.get('/clients')).items.filter((c: any) => c.is_active !== false);
  await loadOrg();
});
watch(() => f.client_org_id, loadOrg);
watch(() => f.site_id, () => (f.department_id = ''));
const departments = computed(() => (org.value?.departments ?? []).filter((d: any) => d.site_id === f.site_id));
watch(() => [f.serial_no, model.value.model_id, model.value.manufacturer_name, model.value.model_name], () => {
  if (!model.value.confirm_new) dupCatalog.value = null;
  needConfirm.value = false;
  f.confirm_other_client = false;
  duplicateId.value = null;
});

async function submit() {
  busy.value = true;
  error.value = null;
  done.value = null;
  try {
    const r = await api.post('/equipment', {
      client_org_id: f.client_org_id,
      site_id: f.site_id,
      department_id: f.department_id || null,
      ...(model.value.model_id
        ? { model_id: model.value.model_id }
        : { model_id: null, manufacturer_name: model.value.manufacturer_name, model_name: model.value.model_name, category: model.value.category, confirm_new: model.value.confirm_new }),
      serial_no: f.serial_no,
      asset_tag: f.asset_tag,
      description: f.description,
      confirm_other_client: f.confirm_other_client,
    });
    done.value = 'Unit registered.';
    dupCatalog.value = null;
    void r;
    Object.assign(f, { serial_no: '', asset_tag: '', description: '', confirm_other_client: false });
    emit('registered', r.id);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'duplicate_unit') duplicateId.value = (e.fields as any)?.equipment_id ?? null;
    if (e instanceof ApiError && e.code === 'serial_at_other_client') needConfirm.value = true;
    if (e instanceof ApiError && e.code === 'possible_duplicate') dupCatalog.value = { what: (e.fields as any)?.what ?? 'entry', names: (e.details as any) ?? [] };
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="space-y-3" @submit.prevent="submit">
    <div class="grid gap-3 md:grid-cols-3">
      <div v-if="!clientId">
        <label class="label" for="rg-client">Client *</label>
        <select id="rg-client" v-model="f.client_org_id" class="input" required><option value="" disabled>Choose…</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.name }}</option></select>
      </div>
      <div>
        <label class="label" for="rg-site">Site *</label>
        <select id="rg-site" v-model="f.site_id" class="input" required :disabled="!org"><option value="" disabled>{{ org ? 'Choose…' : 'Choose a client first' }}</option><option v-for="x in org?.sites ?? []" :key="x.id" :value="x.id">{{ x.name }}</option></select>
      </div>
      <div>
        <label class="label" for="rg-dept">Department</label>
        <select id="rg-dept" v-model="f.department_id" class="input" :disabled="!f.site_id"><option value="">{{ departments.length ? 'None' : 'No departments at this site' }}</option><option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option></select>
      </div>
    </div>
    <div class="grid gap-3 md:grid-cols-3">
      <div class="md:col-span-3"><ModelPicker id="rg-model" v-model="model" :duplicate="dupCatalog" /></div>
      <div><label class="label" for="rg-sn">Serial number *</label><input id="rg-sn" v-model="f.serial_no" class="input font-mono" required maxlength="100" /></div>
      <div><label class="label" for="rg-tag">Hospital asset tag</label><input id="rg-tag" v-model="f.asset_tag" class="input" maxlength="100" /></div>
      <div><label class="label" for="rg-desc">Description</label><input id="rg-desc" v-model="f.description" class="input" maxlength="500" /></div>
    </div>
    <ErrorBox :error="error" />
    <p v-if="duplicateId" class="text-sm">Open the existing record: <RouterLink class="link" :to="`/equipment/${duplicateId}`">registered unit</RouterLink></p>
    <label v-if="needConfirm" class="flex items-start gap-2 rounded border border-warn p-2 text-sm"><input v-model="f.confirm_other_client" type="checkbox" class="mt-1" /> I checked the serial plate: this is a different unit, or a unit transferred to this client. Register it for this client.</label>
    <p v-if="done" class="text-sm text-ok" role="status">{{ done }}</p>
    <button class="btn btn-primary" :disabled="busy || !f.client_org_id || !f.site_id || !f.serial_no.trim() || (!model.model_id && (!model.manufacturer_name.trim() || !model.model_name.trim())) || (needConfirm && !f.confirm_other_client)">Register unit</button>
  </form>
</template>
