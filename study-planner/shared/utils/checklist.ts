/** Items with each subject's tasks next to each other: subjects in order of first appearance, stable within a subject. */
export function groupBySubject<T extends { subject: string }>(items: readonly T[]): T[] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = item.subject.trim().toLowerCase()
    const list = groups.get(key)
    if (list) list.push(item)
    else groups.set(key, [item])
  }
  return [...groups.values()].flat()
}
