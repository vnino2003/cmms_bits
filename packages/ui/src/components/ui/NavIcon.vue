<script setup lang="ts">
import { computed } from 'vue';

/** One quiet line icon per navigation destination. */
const props = withDefaults(defineProps<{ name: string; size?: number }>(), { size: 20 });
const ICONS: Record<string, string[]> = {
  home: ['m3 10 9-7 9 7M5 9v12h14V9M9 21v-8h6v8'],
  today: ['M5 5h14v15H5z', 'M8 3v4m8-4v4M5 10h14', 'm9.5 15 2 2 3.5-3.5'],
  tasks: ['M9 6h11M9 12h11M9 18h11', 'm4 6 1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2'],
  equipment: ['M4 5h16v11H4z', 'M8 20h8M12 16v4', 'M7 11h2l1.5-3 2 5 1.5-2H17'],
  scan: ['M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3', 'M8 12h8'],
  workorders: ['M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.1-.6-.6-2.1 2.2-2.8Z'],
  review: ['M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z', 'm9 12 2 2 4-4'],
  calendar: ['M5 5h14v15H5z', 'M8 3v4m8-4v4M5 10h14m-10 4h2m2 3h2'],
  rounds: ['M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z', 'M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z'],
  plans: ['M12 7v5l3 2', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z'],
  checklists: ['M9 4h6v3H9z', 'M7 5H5v16h14V5h-2', 'm9 13 2 2 4-4'],
  reports: ['M5 20V10m7 10V4m7 16v-7'],
  audit: ['M6 3h8l4 4v14H6z', 'M14 3v5h4M9 12h6m-6 4h6'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87', 'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm3-3a4 4 0 0 1 0 8'],
  departments: ['M3 21h18M5 21V7l7-4 7 4v14', 'M9 21v-6h6v6M9 10h.01M15 10h.01'],
  catalog: ['M4 6h16M4 12h16M4 18h10'],
  settings: ['M4 7h16M4 17h16M8 4v6m8 4v6'],
  bell: ['M18 16v-5a6 6 0 1 0-12 0v5l-2 2h16l-2-2Z', 'M10 21h4'],
  external: ['M14 4h6v6M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
  approvals: ['M9 11l3 3 8-8', 'M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11'],
  purchases: ['M3 4h2l2.4 11h11.2L21 7H6.2', 'M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm9 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z'],
  property: ['M4 7l8-4 8 4v10l-8 4-8-4V7Z', 'M4 7l8 4 8-4M12 11v10'],
  safety: ['M12 3 2 20h20L12 3Z', 'M12 10v4m0 3h.01'],
  integrations: ['M9 3v5M15 3v5', 'M6 8h12v3a6 6 0 0 1-12 0V8Z', 'M12 17v4'],
  replace: ['M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5', 'M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5'],
  // Provider additions, same 24px line style.
  inbox: ['M4 13h4l1.5 3h5L16 13h4', 'M5.5 5h13L21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6l2.5-8Z'],
  requests: ['M7 3h7l5 5v13H7z', 'M14 3v5h5M10 13h6m-6 4h4'],
  quotations: ['M6 3h12v18l-3-2-3 2-3-2-3 2V3Z', 'M9 8h6m-6 4h6m-6 4h3'],
  receipts: ['M5 4h14v16H5z', 'm8.5 12 2.5 2.5 4.5-5'],
  documents: ['M8 3h8l4 4v14H8z', 'M16 3v4h4', 'M4 7v14h11'],
  complaints: ['M4 5h16v11H8l-4 4V5Z', 'M12 8v3m0 2.5h.01'],
  instruments: ['M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 'M12 13l3.5-3.5M12 5V3m-7 10H3m18 0h-2'],
  billing: ['M4 6h16v12H4z', 'M4 10h16M8 15h3'],
  clients: ['M3 21h18M5 21V5h9v16M14 9h5v12', 'M8 9h2m-2 4h2m-2 4h2'],
  applications: ['M15 19l2 2 4-4', 'M14 21H5v-2a5 5 0 0 1 5-5h1', 'M10 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
  accreditation: ['M12 3l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8L12 3Z'],
  visits: ['M5 5h14v15H5z', 'M8 3v4m8-4v4M5 10h14', 'M12 13v4m-2-2h4'],
  // Internal-first additions (docs/09), same 24px, 1.7 stroke, round caps.
  training: ['M3 9l9-5 9 5-9 5-9-5Z', 'M7 11.2V16c0 1.4 2.2 3 5 3s5-1.6 5-3v-4.8', 'M21 9v5'],
  mail: ['M4 6h16v12H4z', 'm4 7 8 6 8-6'],
  outbox: ['M4 13h4l1.5 3h5L16 13h4', 'M4 13v6a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6', 'M12 3v8m-3-5 3-3 3 3'],
  signature: ['M3 17c2.5 0 3.5-6 5.5-6s1 5 3 5 2.5-3 4-3 1.5 2 4.5 2', 'M3 21h18'],
  contact: ['M4 5h16v11H8l-4 4V5Z', 'M8 9h8m-8 3h5'],
  note: ['M5 4h14v12l-4 4H5z', 'M15 20v-4h4', 'M8 9h8m-8 3h5'],
  // Shell controls, same line style.
  search: ['M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z', 'm20 20-4-4'],
  plus: ['M12 5v14M5 12h14'],
  menu: ['M4 7h16M4 12h16M4 17h16'],
  close: ['M6 6l12 12M18 6 6 18'],
  signout: ['M15 4h4v16h-4', 'M10 8l-4 4 4 4M6 12h10'],
  key: ['M14 10a4 4 0 1 0-3.5 3.97L9 15.5V18H6.5v2H4v-2.5l6.03-6.03A4 4 0 0 0 14 10Z', 'M16 8h.01'],
  chevron: ['m9 6 6 6-6 6'],
  arrow: ['M5 12h14m-5-5 5 5-5 5'],
  // Redesign additions (docs/29): shell, field and feedback icons, same 24px / 1.7 line style.
  back: ['M19 12H5m6-6-6 6 6 6'],
  check: ['m5 12.5 4.5 4.5L19 7'],
  checkCircle: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'm8.5 12.5 2.5 2.5 4.5-5'],
  alert: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7.5v5.5m0 3.5h.01'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 11v5.5m0-9h.01'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7v5l3 2'],
  camera: ['M4 8h3l2-3h6l2 3h3v11H4z', 'M12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z'],
  save: ['M5 4h11l3 3v13H5z', 'M8 4v5h7V4M8 20v-6h8v6'],
  more: ['M5 12h.01M12 12h.01M19 12h.01'],
  filter: ['M4 6h16M7 12h10M10 18h4'],
  pin: ['M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z', 'M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z'],
  phone: ['M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1Z'],
  upload: ['M12 16V4m-5 5 5-5 5 5', 'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3'],
  download: ['M12 4v12m-5-5 5 5 5-5', 'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3'],
  print: ['M7 9V4h10v5', 'M7 17H4v-7h16v7h-3', 'M7 14h10v6H7z'],
  sheet: ['M6 3h9l4 4v14H6z', 'M15 3v4h4', 'M9 16c1.2 0 1.6-2.5 2.6-2.5s.6 2 1.6 2 1.2-1.2 2-1.2'],
  hold: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M10 9v6m4-6v6'],
  flow: ['M4 12h4m4 0h4m4 0h0', 'M8 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0Zm8 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0Z'],
  person: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M5 21a7 7 0 0 1 14 0'],
  layers: ['m12 3 9 5-9 5-9-5 9-5Z', 'm3 13 9 5 9-5'],
};
const lines = computed(() => ICONS[props.name] ?? ICONS.home!);
</script>

<template>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="shrink-0" :width="size" :height="size">
    <path v-for="line in lines" :key="line" :d="line" />
  </svg>
</template>
