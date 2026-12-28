// Old Git previews exposed copies of acquired assets under od-resources/.
// Reserve only generated aliases. A failed binding check must never fall
// back to a stale copy, even for a request with an encoded path separator.
export function gitPreviewResourcePath(name: string): string {
  return /^od-resources\/(?:git|vela|web)-[a-f0-9]{64}(?:\/|$)/i.test(name)
    ? '.od-resources/' + name.slice('od-resources/'.length) : name;
}
