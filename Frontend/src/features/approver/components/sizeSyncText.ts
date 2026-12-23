/** What the backend corrected to match the Size Master, e.g. "added XS; removed 3XL, 4XL". '' = nothing. */
export function sizeSyncText(list: { added: string[]; removed: string[] }[] | null | undefined): string {
  const added = [...new Set((list ?? []).flatMap((s) => s.added))];
  const removed = [...new Set((list ?? []).flatMap((s) => s.removed))];
  return [
    added.length ? `added ${added.join(', ')}` : '',
    removed.length ? `removed ${removed.join(', ')}` : '',
  ].filter(Boolean).join('; ');
}
