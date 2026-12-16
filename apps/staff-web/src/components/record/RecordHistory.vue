<script setup lang="ts">
/*
 * Readable timeline of one record (docs/17 §6): who (and their roles), when (Manila time), what changed
 * (from → to), the reason, and links to related records and document revisions. Read-only: the history
 * is append-only on the server and nothing here can edit or delete it.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '@bsp/ui/api';
import { label } from '@bsp/ui/format';
import { actionLabel, kindLabel, recordLink } from '../../lib/history';

const props = withDefaults(defineProps<{ kind: string; id: string; limit?: number; refreshKey?: unknown }>(), { limit: 8 });
const items = ref<any[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const all = ref(false);
async function load() {
  error.value = null;
  try {
    items.value = (await api.get<any>(`/history/${props.kind}/${props.id}`)).items;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(() => [props.id, props.refreshKey], load);
defineExpose({ count: computed(() => items.value.length), reload: load });

const day = (v: string) => new Date(v).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', weekday: 'short', year: 'numeric', month: 'short', day: '2-digit' });
const time = (v: string) => new Date(v).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit' });
const shown = computed(() => (all.value ? items.value : items.value.slice(0, props.limit)));
const days = computed(() => {
  const out: { day: string; entries: any[] }[] = [];
  for (const e of shown.value) {
    const d = day(e.at);
    if (out.at(-1)?.day !== d) out.push({ day: d, entries: [] });
    out.at(-1)!.entries.push(e);
  }
  return out;
});
const SKIP = new Set(['from', 'to', 'from_status', 'to_status', 'status', 'reason', 'note']);
const facts = (e: any) =>
  Object.entries(e.details ?? {})
    .filter(([k, v]) => !SKIP.has(k) && v !== null && v !== '' && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => [k.replace(/_/g, ' '), typeof v === 'object' ? JSON.stringify(v) : String(v)] as const);
// Entries about this record itself need no link; related records (documents, receipts, revisions…) get one.
const RELATED = new Set(['document', 'receipt', 'completion_form', 'correspondence', 'quotation_revision', 'request_line', 'site', 'department', 'contract', 'client_authority', 'user', 'quotation', 'inquiry']);
const own = (e: any) => e.record.link_kind === props.kind && e.record.link_id === props.id && !RELATED.has(e.record.kind);
</script>

<template>
  <div class="rhist">
    <p v-if="loading" class="text-[13px] text-ink-3">Loading history…</p>
    <p v-else-if="error" class="text-[13px] text-bad" role="alert">{{ error }}</p>
    <p v-else-if="!items.length" class="text-[13px] text-ink-3">No recorded history yet.</p>
    <template v-else>
      <div v-for="g in days" :key="g.day" class="rhist-day">
        <h3 class="rhist-date">{{ g.day }}</h3>
        <ol class="rhist-list">
          <li v-for="e in g.entries" :key="e.id" class="rhist-item">
            <span class="rhist-dot" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <p class="rhist-line">
                <time class="rhist-time tnum" :datetime="e.at">{{ time(e.at) }}</time>
                <span class="font-medium text-ink">{{ actionLabel(e.action) }}</span>
                <span v-if="e.from || e.to" class="rhist-change">
                  <template v-if="e.from">{{ label(e.from) }} → </template>{{ e.to ? label(e.to) : '' }}
                </span>
              </p>
              <p v-if="e.reason" class="rhist-reason">“{{ e.reason }}”</p>
              <p class="rhist-meta">
                <span>{{ e.actor ?? 'System' }}</span><span v-if="e.actor_roles?.length" class="text-ink-3"> · {{ e.actor_roles.join(', ') }}</span>
                <template v-if="!own(e)">
                  <span class="mr-1 text-ink-3"> · {{ kindLabel(e.record.kind) }}</span>
                  <RouterLink v-if="recordLink(e.record.link_kind, e.record.link_id, e.record.ref)" class="link font-mono" :to="recordLink(e.record.link_kind, e.record.link_id, e.record.ref)!"> {{ e.record.ref ?? 'open' }}</RouterLink>
                  <span v-else-if="e.record.ref" class="font-mono"> {{ e.record.ref }}</span>
                </template>
              </p>
              <details v-if="facts(e).length" class="rhist-details">
                <summary>Recorded details</summary>
                <dl>
                  <template v-for="[k, v] in facts(e)" :key="k"><dt>{{ k }}</dt><dd>{{ v }}</dd></template>
                </dl>
              </details>
            </div>
          </li>
        </ol>
      </div>
      <button v-if="items.length > limit" type="button" class="btn mt-2 h-8!" @click="all = !all">{{ all ? 'Show recent only' : `Show all ${items.length} entries` }}</button>
    </template>
  </div>
</template>
