/** Tracks opener relationships for this task, independently of file persistence. */
export class FileTabNavigation {
  private generation = 0;
  private active = false;
  private selected: string | null = null;
  private openers = new Map<string, { opener: string; generation: number }>();

  opened(id: string, opener: string | null) {
    if (!opener || opener === id) return;
    this.openers.set(id, { opener, generation: this.generation });
    this.active = true;
    this.selected = opener;
  }

  selectedTab(id: string) {
    const previous = this.selected;
    this.selected = id;
    const belongs = this.openers.get(id)?.generation === this.generation
      || [...this.openers.values()].some(value => value.opener === id && value.generation === this.generation);
    if (!belongs || (previous && previous !== id
      && !this.descends(previous, id) && !this.descends(id, previous)
      && this.root(previous) !== this.root(id))) {
      this.active = false;
      this.generation += 1;
    }
  }

  afterClose(ids: readonly string[], closing: string, fallback: string): string {
    const relationship = this.openers.get(closing);
    if (this.active && relationship?.generation === this.generation) {
      if (ids.includes(relationship.opener)) return relationship.opener;
      const index = ids.indexOf(closing);
      const related = ids.filter(id => id !== closing && this.descends(id, relationship.opener)
        && this.openers.get(id)?.generation === this.generation);
      return related.find(id => ids.indexOf(id) > index) ?? related.at(-1) ?? this.neighbor(ids, closing, fallback);
    }
    return this.neighbor(ids, closing, fallback);
  }

  moved() {
    this.active = false;
    this.generation += 1;
    this.openers.clear();
  }

  closed(id: string) {
    const remove = [id];
    while (remove.length) {
      const next = remove.pop()!;
      for (const [key, value] of this.openers) if (value.opener === next) remove.push(key);
      this.openers.delete(next);
    }
  }

  private neighbor(ids: readonly string[], closing: string, fallback: string) {
    const index = ids.indexOf(closing);
    return index < 0 ? fallback : ids[index + 1] ?? ids[index - 1] ?? fallback;
  }

  private descends(id: string, ancestor: string) {
    const visited = new Set<string>();
    for (let next = this.openers.get(id)?.opener; next && !visited.has(next); next = this.openers.get(next)?.opener) {
      if (next === ancestor) return true;
      visited.add(next);
    }
    return false;
  }

  private root(id: string) {
    const visited = new Set<string>();
    let next = id;
    while (this.openers.has(next) && !visited.has(next)) {
      visited.add(next);
      next = this.openers.get(next)!.opener;
    }
    return next;
  }
}
