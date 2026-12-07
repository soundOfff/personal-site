import { getCollection, type CollectionEntry } from 'astro:content';

export type LibraryEntry = CollectionEntry<'library'>;
type Highlight = LibraryEntry['data']['highlights'][number];

/** The share of a source that may be quoted. Mirrors QUOTE_LIMIT in extension/lib.js. */
export const QUOTE_LIMIT = 0.25;
/** The header links to the Library once it holds this many entries. */
export const NAV_THRESHOLD = 5;

export type EditionItem =
  | { kind: 'passage'; highlight: Highlight; note?: string }
  | { kind: 'bridge'; skipped: number; text?: string }
  | { kind: 'addition'; text: string; date: Date };

const date = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
export const formatDate = (value: Date) => date.format(value);

const countWords = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** Drafts are listed while developing, so an edition can be read before it is published. */
export async function publicLibrary() {
  return (await getCollection('library', ({ data }) => import.meta.env.DEV || !data.draft)).sort(
    (a, b) => b.data.lastAnnotated.valueOf() - a.data.lastAnnotated.valueOf(),
  );
}

export const isEdition = (entry: LibraryEntry) => entry.data.type === 'edition';

/**
 * An edition in reading order: quoted passages, a bridge for every skipped stretch of the
 * source, and Tomas's own paragraphs after the paragraph they answer.
 */
export function layoutEdition(data: LibraryEntry['data']) {
  const highlights = [...data.highlights].sort((a, b) => a.paragraph - b.paragraph);
  const total = Math.max(data.paragraphs ?? 0, (highlights.at(-1)?.paragraph ?? -1) + 1);
  const map = Array.from({ length: total }, (_, paragraph) =>
    highlights.some((highlight) => highlight.paragraph === paragraph),
  );
  const additions = [...data.additions].sort((a, b) => a.after - b.after);
  const items: EditionItem[] = [];
  let notes = 0;

  for (let start = 0; start < total; ) {
    let end = start;
    if (map[start]) {
      for (const highlight of highlights.filter((item) => item.paragraph === start)) {
        const note = highlight.note ? String(++notes).padStart(2, '0') : undefined;
        items.push({ kind: 'passage', highlight, note });
      }
    } else {
      while (end + 1 < total && !map[end + 1]) end++;
      const text = data.bridges
        .filter((bridge) => bridge.paragraph >= start && bridge.paragraph <= end)
        .map((bridge) => bridge.text)
        .join(' ');
      items.push({ kind: 'bridge', skipped: end - start + 1, text: text || undefined });
    }
    // The last stretch also takes additions placed past the end of the source.
    const last = end === total - 1;
    for (const addition of additions) {
      if (addition.after >= start && (addition.after <= end || last)) {
        items.push({ kind: 'addition', text: addition.text, date: addition.date });
      }
    }
    start = end + 1;
  }

  const quotedWords = highlights.reduce((sum, item) => sum + countWords(item.quote), 0);
  return {
    items,
    map,
    notes,
    quotedWords,
    share: data.words ? quotedWords / data.words : 0,
  };
}
