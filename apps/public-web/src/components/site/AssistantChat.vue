<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

/*
 * Assistant chat on the public website: DISPLAY ONLY for now.
 * No AI model, no server call, no storage: replies are scripted answers drawn from this website's own
 * pages (services, process, training, contact), picked by keywords, and every reply points to the real
 * page. Nothing the visitor types leaves the browser, and the panel says so. Swapping in a real
 * assistant later means replacing reply() with a call to a backend endpoint (not built yet).
 */
interface Link { to: string; label: string }
interface Msg { from: 'bot' | 'me'; text: string; links?: Link[] }

const open = ref(false);
const typing = ref(false);
const draft = ref('');
const launcher = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
const log = ref<HTMLElement | null>(null);

/*
 * On a phone the launcher sits over the page. While the visitor is typing in one of the page's own
 * form fields (an inquiry, a registration), it steps aside so it never covers a field or its keyboard.
 */
const pageTyping = ref(false);
function onFocusChange() {
  const el = document.activeElement;
  pageTyping.value = Boolean(el && el.matches('input, textarea, select') && !panel.value?.contains(el));
}
onMounted(() => {
  document.addEventListener('focusin', onFocusChange);
  document.addEventListener('focusout', onFocusLeave);
});
function onFocusLeave() {
  setTimeout(onFocusChange, 0);
}
onBeforeUnmount(() => {
  document.removeEventListener('focusin', onFocusChange);
  document.removeEventListener('focusout', onFocusLeave);
});

const welcome: Msg = {
  from: 'bot',
  text: 'Hi! I can help you find the right service, request a quote or register for training. What do you need today?',
};
const messages = ref<Msg[]>([welcome]);
const suggestions = ['Request a quote', 'What services do you offer?', 'Training sessions', 'How does service work?'];

const QUOTE: Link = { to: '/inquiry', label: 'Request a quote' };
const CONTACT: Link = { to: '/contact', label: 'Contact us' };
const TRAINING: Link = { to: '/training', label: 'See training sessions' };

/** Scripted answers, taken from what the website itself states. No prices, dates or promises. */
function reply(q: string): Msg {
  const t = q.toLowerCase();
  const has = (...w: string[]) => w.some((x) => t.includes(x));
  if (has('quote', 'quotation', 'price', 'cost', 'how much', 'magkano'))
    return { from: 'bot', text: 'List the units and the service each one needs in the quotation request. No account is needed; serial numbers can come later. The provider replies with a quotation through the contact details you give.', links: [QUOTE] };
  if (has('electrical', 'leakage', 'ground resistance', 'earth', 'safety test'))
    return { from: 'bot', text: 'Electrical safety testing measures ground resistance and leakage current on each unit. Every measurement is recorded with the limit it was compared against and issued in a test report.', links: [QUOTE, { to: '/#electrical-safety', label: 'About electrical safety testing' }] };
  if (has('calibrat', 'testing', 'certificate'))
    return { from: 'bot', text: 'Calibration and testing measures each unit against reference instruments. As-found and as-left readings are recorded on a certificate released after technical review; a pass or fail statement is added only where a decision rule has been agreed.', links: [QUOTE, { to: '/#calibration', label: 'About calibration' }] };
  if (has('repair', 'broken', 'sira', 'fault', 'not working'))
    return { from: 'bot', text: 'Repairs start with a diagnosis. You see the findings and the cost of parts and labour before the work goes ahead.', links: [QUOTE, { to: '/#repair', label: 'About repair' }] };
  if (has('maintenance', 'preventive', 'pm'))
    return { from: 'bot', text: 'Preventive maintenance is planned inspection, cleaning and functional checks, with findings recorded per unit. Functional and safety checks after the visit are part of the job and go into the service report; a calibration certificate is quoted separately when you need one.', links: [QUOTE, { to: '/#maintenance', label: 'About maintenance' }] };
  if (has('train', 'seminar', 'course', 'register'))
    return { from: 'bot', text: 'Open training sessions are listed with dates and seats. You can register yourself or several participants without an account; the training team confirms each registration separately.', links: [TRAINING] };
  if (has('service', 'offer', 'do you'))
    return { from: 'bot', text: 'The services are calibration and testing, electrical safety testing, repair, preventive maintenance, technical support and training, on site at your hospital or in the laboratory.', links: [{ to: '/#services', label: 'View services' }, QUOTE] };
  if (has('how', 'process', 'step', 'work'))
    return { from: 'bot', text: 'Every request follows six steps: request, scope and quotation, written authorization, service, technical review and release, then a signed completion form.', links: [{ to: '/#process', label: 'How service works' }] };
  if (has('on site', 'onsite', 'laboratory', 'lab', 'pickup', 'location'))
    return { from: 'bot', text: 'Work is done on site at your hospital or in the laboratory, depending on the equipment and the service. The quotation states the location for every line.', links: [QUOTE] };
  if (has('contact', 'call', 'email', 'e-mail', 'phone', 'address', 'human', 'person', 'agent'))
    return { from: 'bot', text: 'To reach a person, send a message through the contact page. This chat is a preview and cannot pass your message to our team yet.', links: [CONTACT] };
  if (has('patient'))
    return { from: 'bot', text: 'Please do not share patient information here or in any form on this website.' };
  if (has('hi', 'hello', 'hey', 'good morning', 'good afternoon', 'kumusta'))
    return { from: 'bot', text: 'Hello! Ask me about services, quotations or training.' };
  return { from: 'bot', text: "I'm not sure about that one yet. You can request a quote, or send your question to our team through the contact page.", links: [QUOTE, CONTACT] };
}

let timer: ReturnType<typeof setTimeout> | null = null;
async function scrollDown() {
  await nextTick();
  log.value?.scrollTo({ top: log.value.scrollHeight, behavior: 'smooth' });
}
function send(text?: string) {
  const q = (text ?? draft.value).trim();
  if (!q || typing.value) return;
  messages.value.push({ from: 'me', text: q.slice(0, 500) });
  draft.value = '';
  typing.value = true;
  void scrollDown();
  timer = setTimeout(() => {
    messages.value.push(reply(q));
    typing.value = false;
    void scrollDown();
  }, 700 + Math.random() * 500);
}
function reset() {
  if (timer) clearTimeout(timer);
  typing.value = false;
  messages.value = [welcome];
}

function close() {
  open.value = false;
  void nextTick(() => launcher.value?.focus());
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) {
    e.preventDefault();
    close();
  }
}
watch(open, async (v) => {
  if (v) {
    document.addEventListener('keydown', onKey);
    await nextTick();
    input.value?.focus();
    void scrollDown();
  } else document.removeEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey);
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <div class="site pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col items-end gap-3 sm:right-6 sm:bottom-6" style="background: transparent">
    <Transition name="chat">
      <section
        v-if="open"
        id="assistant-chat"
        ref="panel"
        role="dialog"
        aria-modal="false"
        aria-labelledby="assistant-title"
        class="pointer-events-auto flex h-[min(560px,calc(100dvh-110px))] w-[min(380px,calc(100vw-32px))] flex-col overflow-hidden border-t-2 border-[var(--site-green)] bg-white shadow-[0_30px_70px_-20px_rgb(17_22_19/0.45)]"
        data-testid="assistant-chat"
      >
        <!-- Header -->
        <header class="on-dark site-pegboard flex items-center gap-3 px-5 py-4 text-white">
          <span class="relative flex size-10 shrink-0 items-center justify-center bg-[var(--site-green)]" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>
          </span>
          <div class="min-w-0 flex-1">
            <h2 id="assistant-title" class="text-[15px] font-semibold tracking-[-0.01em]">Service desk assistant</h2>
            <p class="mt-0.5 text-[10.5px] font-semibold tracking-[0.16em] text-[var(--site-green-bright)] uppercase">Preview · automated answers</p>
          </div>
          <button type="button" class="p-2 text-[10.5px] font-semibold tracking-[0.14em] text-white/60 uppercase hover:text-white" @click="reset">Restart</button>
          <button type="button" class="flex size-9 items-center justify-center text-white/70 hover:text-white" aria-label="Close chat" @click="close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>

        <!-- Messages -->
        <div ref="log" class="flex-1 space-y-4 overflow-y-auto bg-[var(--site-canvas)] px-4 py-5" role="log" aria-live="polite" aria-label="Chat messages">
          <p class="mx-auto max-w-[290px] text-center text-[11.5px] leading-relaxed text-[var(--site-muted)]">This preview answers from this website only. Nothing you type is sent or saved. Do not share patient information.</p>
          <div v-for="(m, i) in messages" :key="i" class="chat-msg flex" :class="m.from === 'me' ? 'justify-end' : 'justify-start'">
            <div class="max-w-[85%]">
              <p class="px-4 py-3 text-[14px] leading-relaxed" :class="m.from === 'me' ? 'bg-[var(--site-ink)] text-white' : 'border border-[var(--site-line)] bg-white text-[var(--site-text)]'">
                <span class="sr-only">{{ m.from === 'me' ? 'You:' : 'Assistant:' }} </span>{{ m.text }}
              </p>
              <div v-if="m.links?.length" class="mt-2 flex flex-wrap gap-2">
                <RouterLink v-for="l in m.links" :key="l.to" :to="l.to" class="border border-[var(--site-green)] bg-white px-3 py-1.5 text-[10.5px] font-semibold tracking-[0.14em] text-[var(--site-green)] uppercase transition-colors hover:bg-[var(--site-green)] hover:text-white" @click="open = false">{{ l.label }}</RouterLink>
              </div>
            </div>
          </div>
          <div v-if="typing" class="flex justify-start" aria-label="Assistant is typing">
            <span class="flex gap-1.5 border border-[var(--site-line)] bg-white px-4 py-3.5">
              <span v-for="d in 3" :key="d" class="chat-dot size-1.5 bg-[var(--site-green)]" :style="{ animationDelay: `${d * 0.15}s` }" />
            </span>
          </div>
          <div v-if="messages.length === 1 && !typing" class="flex flex-wrap gap-2 pt-1">
            <button v-for="s in suggestions" :key="s" type="button" class="border border-[var(--site-line-strong)] bg-white px-3 py-2 text-left text-[12.5px] text-[var(--site-ink)] transition-colors hover:border-[var(--site-ink)]" @click="send(s)">{{ s }}</button>
          </div>
        </div>

        <!-- Composer -->
        <form class="flex items-center gap-2 border-t border-[var(--site-line)] bg-white p-3" @submit.prevent="send()">
          <label for="assistant-input" class="sr-only">Type your question</label>
          <input id="assistant-input" ref="input" v-model="draft" class="min-h-11 min-w-0 flex-1 bg-transparent px-2 text-[16px] text-[var(--site-ink)] outline-none placeholder:text-[var(--site-muted)] sm:text-[14.5px]" placeholder="Ask about services, quotes, training…" maxlength="500" autocomplete="off" />
          <button type="submit" class="flex size-11 shrink-0 items-center justify-center bg-[var(--site-green)] text-white transition-colors hover:bg-[var(--site-green-hover)] disabled:opacity-40" :disabled="!draft.trim() || typing" aria-label="Send">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
          </button>
        </form>
      </section>
    </Transition>

    <button
      ref="launcher"
      type="button"
      :data-stepped-aside="pageTyping && !open ? 'true' : undefined"
      class="chat-launcher pointer-events-auto group flex h-14 items-center gap-3 bg-[var(--site-ink)] pr-5 pl-4 text-white shadow-[0_18px_40px_-14px_rgb(17_22_19/0.6)] transition-colors hover:bg-[var(--site-green)]"
      aria-controls="assistant-chat"
      :aria-expanded="open"
      @click="open ? close() : (open = true)"
    >
      <span class="relative flex size-8 items-center justify-center bg-[var(--site-green)] transition-colors group-hover:bg-white/15" aria-hidden="true">
        <svg v-if="!open" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>
        <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </span>
      <span class="hidden text-[11px] font-semibold tracking-[0.16em] uppercase sm:inline">{{ open ? 'Close' : 'Ask the assistant' }}</span>
      <span class="sr-only sm:hidden">{{ open ? 'Close chat' : 'Ask the assistant' }}</span>
    </button>
  </div>
</template>

<style scoped>
.chat-enter-active, .chat-leave-active { transition: opacity 0.35s cubic-bezier(0.22, 1, 0.36, 1), transform 0.45s cubic-bezier(0.22, 1, 0.36, 1); transform-origin: bottom right; }
.chat-enter-from, .chat-leave-to { opacity: 0; transform: translateY(14px) scale(0.98); }
.chat-msg { animation: chat-in 0.45s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes chat-in { from { opacity: 0; transform: translateY(8px); } }
.chat-dot { animation: chat-bounce 1s ease-in-out infinite; }
@keyframes chat-bounce { 0%, 80%, 100% { opacity: 0.3; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
.chat-launcher { animation: chat-launch 0.8s cubic-bezier(0.22, 1, 0.36, 1) 1.2s both; }
@media (max-width: 639px) {
  .chat-launcher { transition: transform 0.25s cubic-bezier(0.2, 0, 0.38, 0.9), opacity 0.2s ease; }
  .chat-launcher[data-stepped-aside='true'] { transform: translateY(calc(100% + 24px)); opacity: 0; pointer-events: none; }
}
@keyframes chat-launch { from { opacity: 0; transform: translateY(20px); } }
@media (prefers-reduced-motion: reduce) {
  .chat-enter-active, .chat-leave-active, .chat-msg, .chat-dot, .chat-launcher { transition: none; animation: none; }
}
</style>
