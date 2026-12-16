<script setup lang="ts">
import { fileUrl } from '@bsp/ui/api';
import { FILE_KIND_LABEL } from '@bsp/shared';
import { dateTime } from '@bsp/ui/format';
/** A file's record shows whether it was actually SENT (a ticked file in an outgoing message), never a visibility flag. */
defineProps<{ files: { id: string; original_name: string; kind: string; visibility?: string; created_at: string; sha256?: string; sent?: { to: string[]; at: string; status: string }[] | null }[] }>();
</script>
<template>
  <ul v-if="files.length" class="space-y-1 text-sm">
    <li v-for="f in files" :key="f.id">
      <a class="link" :href="fileUrl(f.id)" target="_blank" rel="noopener">{{ f.original_name }}</a>
      <span class="ml-2 text-xs text-ink-3">{{ FILE_KIND_LABEL[f.kind] ?? f.kind }}<template v-if="f.sent?.length"> · <span class="text-ink-2">sent to {{ f.sent.map((x) => x.to.join(', ')).join('; ') }} · {{ dateTime(f.sent[f.sent.length - 1]!.at) }}</span></template> · {{ dateTime(f.created_at) }}<template v-if="f.sha256"> · SHA-256 {{ f.sha256.slice(0, 12) }}…</template></span>
    </li>
  </ul>
  <p v-else class="muted">No files.</p>
</template>
