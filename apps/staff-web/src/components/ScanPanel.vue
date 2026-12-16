<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { api } from '@bsp/ui/api';

/*
 * docs/31: find a unit by its label. Camera scanning (qr-scanner: decodes in a web worker, falls back to the browser's
 * BarcodeDetector where present) with honest states — camera not available, permission denied, no secure context,
 * nothing readable — and always a typed fallback (label code, serial number or asset tag).
 * The decoded text is only SENT to the server to look up; it is never opened as a link here.
 */
const props = defineProps<{ jobId?: string; autoStart?: boolean }>();
const emit = defineEmits<{ result: [any] }>();

type CamState = 'idle' | 'starting' | 'scanning' | 'denied' | 'unavailable' | 'insecure' | 'error';
const cam = ref<CamState>('idle');
const camMessage = ref('');
const video = ref<HTMLVideoElement | null>(null);
const typed = ref('');
const busy = ref(false);
const lookupError = ref('');
let scanner: any = null;
let lastText = '';
let lastAt = 0;

async function lookup(text: string, via: 'camera' | 'typed') {
  if (busy.value) return;
  busy.value = true;
  lookupError.value = '';
  try {
    const r = await api.post('/scan/resolve', { text, job_id: props.jobId, via });
    emit('result', { ...r, scanned: text, via });
    if (via === 'camera') stop();
  } catch (e: any) {
    lookupError.value = e?.message ?? 'The lookup failed. Try again.';
  } finally {
    busy.value = false;
  }
}

async function start() {
  camMessage.value = '';
  if (!window.isSecureContext) {
    cam.value = 'insecure';
    camMessage.value = 'The camera works only on a secure (https) address. Type the code below instead.';
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    cam.value = 'unavailable';
    camMessage.value = 'This browser cannot use a camera here. Type the code below instead.';
    return;
  }
  cam.value = 'starting';
  try {
    const { default: QrScanner } = await import('qr-scanner');
    if (!(await QrScanner.hasCamera())) {
      cam.value = 'unavailable';
      camMessage.value = 'No camera was found on this device. Type the code below instead.';
      return;
    }
    scanner = new QrScanner(
      video.value!,
      (res: { data: string }) => {
        const t = res.data?.trim();
        const now = Date.now();
        if (!t || (t === lastText && now - lastAt < 2500)) return; // the same code held in view
        lastText = t;
        lastAt = now;
        if (navigator.vibrate) navigator.vibrate(30);
        void lookup(t, 'camera');
      },
      { preferredCamera: 'environment', highlightScanRegion: true, highlightCodeOutline: true, maxScansPerSecond: 8, returnDetailedScanResult: true },
    );
    await scanner.start();
    cam.value = 'scanning';
  } catch (e: any) {
    console.warn('Camera start failed:', e?.name, e?.message ?? e);
    const name = String(e?.name ?? e ?? '');
    if (/NotAllowed|Permission|denied/i.test(name) || /denied|permission/i.test(String(e?.message ?? e))) {
      cam.value = 'denied';
      camMessage.value = 'Camera permission was refused. Allow the camera for this site in the browser settings, or type the code below.';
    } else {
      cam.value = 'error';
      camMessage.value = 'The camera could not start (it may be in use by another app). Type the code below, or try again.';
    }
    stop();
  }
}
function stop() {
  try {
    scanner?.stop();
    scanner?.destroy();
  } catch {
    /* already stopped */
  }
  scanner = null;
  if (cam.value === 'scanning' || cam.value === 'starting') cam.value = 'idle';
}
function submitTyped() {
  const t = typed.value.trim();
  if (t) void lookup(t, 'typed');
}
onBeforeUnmount(stop);
if (props.autoStart) queueMicrotask(() => void start());
defineExpose({ start, stop });
</script>

<template>
  <div class="space-y-3" data-scan-panel :data-cam="cam">
    <div class="scan-frame relative overflow-hidden rounded-xl border border-line bg-ink/90" :class="cam === 'scanning' || cam === 'starting' ? 'aspect-[4/3] sm:aspect-video' : 'hidden'">
      <video ref="video" class="h-full w-full object-cover" muted playsinline aria-label="Camera view" />
      <p v-if="cam === 'starting'" class="absolute inset-0 grid place-items-center text-[14px] text-white/90">Starting the camera…</p>
      <p v-if="cam === 'scanning'" class="absolute inset-x-0 bottom-0 bg-ink/60 px-3 py-2 text-center text-[13px] text-white" role="status">Point at the QR label. It reads on its own.</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <button v-if="cam !== 'scanning' && cam !== 'starting'" type="button" class="btn btn-primary btn-lg grow sm:grow-0" data-start-camera @click="start">{{ cam === 'idle' ? 'Scan with the camera' : 'Try the camera again' }}</button>
      <button v-else type="button" class="btn btn-lg grow sm:grow-0" @click="stop">Stop the camera</button>
    </div>
    <p v-if="camMessage" class="rounded-lg border border-warn/30 bg-warn-soft/60 px-3 py-2 text-[13.5px] text-ink-2" role="alert" data-cam-message>{{ camMessage }}</p>
    <form class="space-y-1.5" @submit.prevent="submitTyped">
      <label class="label" for="scan-typed">Or type the label code, serial number or asset tag</label>
      <div class="flex gap-2">
        <input id="scan-typed" v-model="typed" class="input input-lg min-w-0 flex-1 font-mono" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="search" placeholder="EQ K7M2-Q9XA" data-scan-typed />
        <button class="btn btn-lg" :disabled="busy || !typed.trim()">Find</button>
      </div>
    </form>
    <p v-if="busy" class="text-[13px] text-ink-3" role="status">Looking it up…</p>
    <p v-if="lookupError" class="text-[13px] text-bad" role="alert">{{ lookupError }}</p>
  </div>
</template>
