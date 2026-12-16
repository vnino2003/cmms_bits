<script setup lang="ts">
import { ref, useId } from 'vue';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import DocScanner from './DocScanner.vue';

/** Uploads by staff are internal supporting files (docs/22): sharing one is a deliberate send, not a setting here. */
const props = defineProps<{ ownerKind: string; ownerId: string; kind?: string; label?: string; accept?: string; capture?: 'environment' | 'user'; noScan?: boolean }>();
/* docs/34: paper documents can be photographed and cleaned up first (crop, straighten, whiten). */
const DOC_KINDS = ['signed_completion', 'signed_receipt', 'handover', 'client_authorization', 'calibration_certificate', 'purchase_order', 'supporting'];
const canScan = !props.noScan && DOC_KINDS.includes(props.kind ?? '');
const scanning = ref(false);
const emit = defineEmits<{ uploaded: [file: { id: string }] }>();
const busy = ref(false);
const error = ref<string | null>(null);
const id = useId();
const picked = ref('');
async function pick(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    await send(file);
  } finally {
    input.value = '';
  }
}
async function send(file: File) {
  picked.value = file.name;
  busy.value = true;
  error.value = null;
  try {
    const fd = new FormData();
    fd.set('file', file);
    fd.set('owner_kind', props.ownerKind);
    fd.set('owner_id', props.ownerId);
    fd.set('kind', props.kind ?? 'attachment');
    const res = await api.postForm('/files', fd);
    emit('uploaded', res);
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="text-sm">
    <label class="label" :for="id">{{ label ?? 'Attach file (PDF, image)' }}</label>
    <div class="flex flex-wrap items-center gap-2">
      <!-- Styled picker: the real input stays focusable (visually hidden); the button is a second label for it. -->
      <label :for="id" class="btn has-[+input:focus-visible]:outline-2 has-[+input:focus-visible]:outline-accent" :class="busy ? 'pointer-events-none opacity-70' : 'cursor-pointer'" aria-hidden="true">
        <svg class="size-4 text-ink-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4m0 0-4 4m4-4 4 4" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
        {{ busy ? 'Uploading…' : 'Choose file' }}
      </label>
      <input :id="id" type="file" class="peer sr-only" :accept="accept ?? '.pdf,.jpg,.jpeg,.png,.webp'" :capture="capture" :disabled="busy" @change="pick" />
      <button v-if="canScan" type="button" class="btn" :disabled="busy" data-scan-document @click="scanning = true">
        <svg class="size-4 text-ink-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><path d="M7 12h10" /></svg>
        Scan document
      </button>
      <span class="min-w-0 truncate text-[12.5px] text-ink-3 peer-focus-visible:text-ink">{{ picked || (accept?.includes('.csv') ? 'PDF, JPG, PNG, WebP, CSV or TXT' : 'PDF, JPG, PNG or WebP') }}</span>
    </div>
    <ErrorBox :error="error" />
    <DocScanner v-if="canScan" :open="scanning" :title="label" @close="scanning = false" @done="(f) => void send(f)" />
  </div>
</template>
