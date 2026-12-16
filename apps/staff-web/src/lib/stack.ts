import type { Directive } from 'vue';

/**
 * v-stack on a <table class="tbl">: adds .tbl-stack and copies each column's header text into its
 * cells' data-label, so on phones every row reads as a labelled card (styles/records.css). Cells that
 * already carry data-label keep it; data-label="" hides the label (e.g. an actions cell).
 */
function label(table: HTMLTableElement) {
  const heads = [...table.querySelectorAll<HTMLTableCellElement>(':scope > thead > tr:last-child > th')];
  const names: string[] = [];
  for (const th of heads) {
    const text = (th.getAttribute('aria-label') ?? th.textContent ?? '').trim();
    for (let i = 0; i < (th.colSpan || 1); i++) names.push(text);
  }
  for (const tr of table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')) {
    let col = 0;
    for (const td of tr.cells) {
      if (!td.hasAttribute('data-label-set') && !td.hasAttribute('data-label')) {
        td.setAttribute('data-label', names[col] ?? '');
        td.setAttribute('data-label-set', '');
      } else if (td.hasAttribute('data-label-set')) {
        td.setAttribute('data-label', names[col] ?? '');
      }
      col += td.colSpan || 1;
    }
  }
}

export const vStack: Directive<HTMLTableElement> = {
  mounted(el) {
    el.classList.add('tbl-stack');
    label(el);
  },
  updated(el) {
    label(el);
  },
};

declare module 'vue' {
  interface GlobalDirectives {
    vStack: typeof vStack;
  }
}
