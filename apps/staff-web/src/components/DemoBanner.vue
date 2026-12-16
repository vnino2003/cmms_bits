<script setup lang="ts">
import { usePublicInfo } from '@bsp/ui/site/usePublicInfo';

/*
 * Shown only on a hosted client-demo deployment (BSP_DEPLOYMENT=demo, docs/CLIENT-DEMO-DEPLOYMENT.md),
 * so testers never mistake fictional records or held e-mail for real ones. The server decides; nothing
 * here can switch it on or off.
 */
const info = usePublicInfo();
</script>
<template>
  <p v-if="info?.demo_environment" role="note" class="demo-banner border-b border-warn/30 bg-warn-soft px-4 py-1.5 text-center text-[13px] leading-snug text-ink">
    <strong>Demo environment.</strong> All clients, equipment and records are fictional.
    {{ info.demo_email === 'allowlist' ? 'E-mail is delivered only to approved test addresses.' : 'E-mail is held on the server and never delivered.' }}
  </p>
</template>
