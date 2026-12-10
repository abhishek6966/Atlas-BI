// Page planner for the print report: decides where each page of cards starts.
// Pure (it only reads each card's height), so it can be tested without a browser.

/** Space between cards, in px; the report grid uses the same value. */
export const GAP = 12;

/**
 * Decide where each page of cards starts. Every card is measured at its final width, then the
 * cards are laid out page by page: two half-width cards share a row, a card that does not fit
 * in the space left is swapped for a later one that does (within its dashboard), and a page
 * break is only added when nothing fits. A dashboard may start part-way down a page when at
 * least 40% of it is left. A card taller than a page (a long table) continues on the next page.
 */
export function planPages(
  grid: { querySelectorAll(sel: string): ArrayLike<HTMLElement> },
  pageH: number,
): { breaks: Set<string>; order: string[]; pages: number } {
  const safe = pageH - 14;
  const gap = GAP;
  type Item = {
    id: string;
    dash: string;
    head: boolean;
    full: boolean;
    split: boolean;
    h: number;
  };
  const items: Item[] = Array.from(grid.querySelectorAll("[data-pack]")).map(
    (el) => ({
      id: el.dataset.id || "",
      dash: el.dataset.dash || "",
      head: el.dataset.pack === "head",
      full: el.dataset.full === "1",
      split: el.dataset.split === "1",
      h: el.offsetHeight,
    }),
  );
  const breaks = new Set<string>();
  const order: string[] = [];
  let pos = 0;
  let pages = 1;
  type Row = { ids: string[]; h: number; split: boolean };
  const newPage = (ids: string[]) => {
    ids.forEach((id) => breaks.add(id));
    pos = 0;
    pages++;
  };
  const fits = (r: Row) =>
    r.h > safe
      ? pos === 0 || safe - pos - gap >= 160
      : pos === 0 || pos + gap + r.h <= safe;
  const put = (r: Row) => {
    if (pos > 0 && !fits(r)) newPage(r.ids);
    const before = pos > 0 ? gap : 0;
    order.push(...r.ids);
    const total = pos + before + r.h;
    if (total > safe) {
      // Continues over page breaks (header rows repeat, hence the allowance).
      const extra = Math.ceil(total / safe) - 1;
      // Header rows repeat and a row that does not fit moves over, so assume a little more is used.
      pos = Math.min(safe, total - extra * safe + extra * 40 + 24);
      pages += extra;
    } else pos = total;
  };
  const dashes = Array.from(new Set(items.map((i) => i.dash)));
  for (const d of dashes) {
    const group = items.filter((i) => i.dash === d);
    const head = group.find((i) => i.head)!;
    const charts = group.filter((i) => !i.head);
    // Rows: half-width cards in pairs, the rest alone.
    const rows: Row[] = [];
    for (let i = 0; i < charts.length; i++) {
      const c = charts[i];
      const n = charts[i + 1];
      if (!c.full && n && !n.full) {
        rows.push({ ids: [c.id, n.id], h: Math.max(c.h, n.h), split: false });
        i++;
      } else rows.push({ ids: [c.id], h: c.h, split: c.split });
    }
    // The heading stays with the first row; a new dashboard starts on a fresh page unless 40% of this one is free.
    const first = rows[0];
    // The row after the heading can be any of the first few (the layout below picks one that fits).
    const smallest = rows
      .slice(0, 6)
      .filter((r) => !r.split)
      .reduce(
        (a, r) => Math.min(a, r.h),
        first ? Math.min(first.h, safe * 0.5) : 0,
      );
    const need = head.h + (first ? gap + smallest : 0);
    if (pos > 0 && (safe - pos < safe * 0.4 || pos + gap + need > safe))
      newPage([head.id]);
    put({ ids: [head.id], h: head.h, split: false });
    const pending = rows.slice();
    while (pending.length) {
      let r = pending[0];
      if (pos > 0 && !fits(r)) {
        const j = pending.findIndex(
          (x, k) => k > 0 && k <= 5 && !x.split && fits(x),
        );
        if (j > 0) r = pending[j];
      }
      pending.splice(pending.indexOf(r), 1);
      put(r);
    }
  }
  return { breaks, order, pages };
}
