// Required columns may exceed the viewport. Keep them and allow horizontal scroll.
export function fitGridColumns(
  columns: readonly { id: string; hideable?: boolean; accessor?: unknown }[],
  widths: Record<string, number>, available: number, sortId?: string,
) {
  const hidden = new Set<string>();
  const optional: string[] = [];
  columns.forEach(({ id, hideable, accessor }, i) => {
    if (!i || !accessor || hideable === false || id === sortId || /^(status|state|open|actions?|next|ref|item)$/i.test(id))
      available -= widths[id] ?? 140;
    else optional.push(id);
  });
  const priority = (id: string) => /^(due|customer|amount|balance|total|needed)$/i.test(id) ? 0 : 1;
  for (const id of optional.sort((a,b) => priority(a) - priority(b))) {
    const w = widths[id] ?? 140;
    if (w > available) hidden.add(id);
    else available -= w;
  }
  return hidden;
}
