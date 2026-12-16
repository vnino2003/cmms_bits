import { defineStore } from 'pinia';

/*
 * What the shell shows about the page on screen (docs/29 §3.3, §14): a record page registers its identity
 * (e.g. "JOB-2026-00019", its state and progress) so the top bar keeps naming the open record after the
 * record header scrolls away. Cleared on every route change by the shell; presentation only.
 */
export interface PageRecord {
  /** The record's number or name, as in its header. */
  label: string;
  /** The record's state in words (optional). */
  state?: string | null;
}
export interface PageProgress {
  done: number;
  total: number;
  /** The current step's label, e.g. "Technical review". */
  current?: string | null;
}

export const usePageContext = defineStore('pageContext', {
  state: () => ({ record: null as PageRecord | null, path: '', progress: null as PageProgress | null, headerHidden: false, ownsBottom: false }),
  actions: {
    setRecord(path: string, record: PageRecord | null) {
      if (path !== this.path) this.progress = null;
      this.path = path;
      this.record = record;
    },
    setProgress(path: string, p: PageProgress | null) {
      if (path === this.path) this.progress = p;
    },
    /** docs/31: a page with its own sticky bottom actions (the work form) keeps the bottom edge; the mobile nav steps aside. */
    setOwnsBottom(v: boolean) {
      this.ownsBottom = v;
    },
    setHeaderHidden(path: string, hidden: boolean) {
      if (path === this.path) this.headerHidden = hidden;
    },
    clear() {
      this.record = null;
      this.path = '';
      this.progress = null;
      this.headerHidden = false;
    },
  },
});
