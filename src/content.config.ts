import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';
import { PILLARS } from './lib/pillars';

const blog = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/blog' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    pillar: z.enum(PILLARS),
    tags: z.array(z.string()).default([]),
    /** e.g. "9 min", shown in the writing rows. */
    readingTime: z.string(),
    draft: z.boolean().default(false),
  }),
});

// 02 · work · index + the case-study pages: single source of truth.
const work = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/work' }),
  schema: z.object({
    /** index number shown in the table, e.g. "01". */
    n: z.string(),
    title: z.string(),
    description: z.string(),
    /** short mono stack tags, e.g. "Routing · evals". */
    stack: z.string(),
    year: z.string(),
    /** Flagship shows real code; employer case studies are narrative-only. */
    code: z.boolean().default(false),
    draft: z.boolean().default(false),
  }),
});

// Library: one JSON file per article someone else wrote, published by the browser extension
// in extension/ (see toFile in extension/lib.js). The extension writes the capture fields;
// `draft`, `heading`, `motif`, `bridges` and `additions` are added by hand when finishing an edition.
const library = defineCollection({
  loader: glob({ pattern: '**/*.json', base: './src/content/library' }),
  schema: z.object({
    title: z.string(),
    author: z.string(),
    url: z.string().url(),
    /** As the source prints it, e.g. "May 2008". */
    published: z.string().optional(),
    /** Size of the source, for the map of the essay and the quote limit. */
    paragraphs: z.number().int().positive().optional(),
    words: z.number().int().positive().optional(),
    firstRead: z.coerce.date(),
    lastAnnotated: z.coerce.date(),
    /** The one sentence shown on the shelf. */
    sentence: z.string(),
    topic: z.enum(PILLARS).optional(),
    /** A shelf entry has no highlights; an edition has at least one. */
    type: z.enum(['shelf', 'edition']),
    highlights: z
      .array(
        z.object({
          /** Position of the quoted paragraph in the source, from 0. */
          paragraph: z.number().int().nonnegative(),
          quote: z.string(),
          label: z.enum(['question', 'disagree', 'connection', 'experience']).optional(),
          note: z.string().optional(),
          date: z.coerce.date(),
          /** Names the passage instead of its paragraph number, e.g. "New York". */
          heading: z.string().optional(),
          /** The edition's one motif, shown beside the heading, e.g. coordinates. */
          motif: z.string().optional(),
        }),
      )
      .default([]),
    /** One line for a skipped stretch: `paragraph` is any paragraph inside it. */
    bridges: z
      .array(z.object({ paragraph: z.number().int().nonnegative(), text: z.string() }))
      .default([]),
    /** Tomas's own paragraphs, each placed after the source paragraph `after`. */
    additions: z
      .array(
        z.object({
          after: z.number().int().nonnegative(),
          text: z.string(),
          date: z.coerce.date(),
        }),
      )
      .default([]),
    /** "What I take from it". */
    closing: z.string().optional(),
    /** Drafts show in `astro dev` only. */
    draft: z.boolean().default(false),
  }),
});

export const collections = { blog, work, library };
