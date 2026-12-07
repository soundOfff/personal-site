/*
 * Shared by the content script, the side panel and Node checks. A classic script, because
 * content scripts cannot be ES modules: everything hangs off `globalThis.Library`.
 */
(() => {
  /** The share of an article that may be quoted before the panel warns. */
  const QUOTE_LIMIT = 0.25;
  const LABELS = ['question', 'disagree', 'connection', 'experience'];
  /** Mirrors PILLARS in src/lib/pillars.ts, which the site's schema checks against. */
  const TOPICS = [
    'Backend & AI systems',
    'Algorithms & competitive programming',
    'Build logs',
    'Startup engineering & opinions',
  ];
  const DEFAULT_SETTINGS = {
    token: '',
    repo: 'soundOfff/personal-site',
    branch: 'main',
    /** OpenRouter key and model for the agent that fills in the author, date and topic. */
    aiKey: '',
    aiModel: 'google/gemini-2.5-flash-lite',
  };

  const clean = (text) =>
    String(text ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  const countWords = (text) => (clean(text) ? clean(text).split(' ').length : 0);
  const today = () => new Date().toLocaleDateString('en-CA');

  function slugify(title) {
    const slug = clean(title)
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80);
    return slug || 'untitled';
  }

  /** The same page with or without a #fragment is one article. */
  function pageKey(url) {
    try {
      const parsed = new URL(url);
      parsed.hash = '';
      return parsed.href;
    } catch {
      return String(url);
    }
  }

  /** Blocks of prose, from rendered text where blank lines separate paragraphs. */
  function splitParagraphs(text) {
    return String(text ?? '')
      .split(/\n\s*\n/)
      .map(clean)
      .filter((block) => countWords(block) >= 8);
  }

  /**
   * Index of the paragraph a quote starts in, or -1 when it is not found. A selection that
   * runs on into the next paragraph only shares its first words with the one it starts in,
   * so the opening is shortened until some paragraph contains it.
   */
  function findParagraph(paragraphs, quote) {
    const head = clean(quote).slice(0, 60);
    for (let length = head.length; length >= Math.min(12, head.length) && length > 0; length--) {
      const index = paragraphs.findIndex((paragraph) => paragraph.includes(head.slice(0, length)));
      if (index >= 0) return index;
    }
    // Too few shared words to match on: find the paragraph the quote runs into instead.
    const text = clean(quote);
    for (let at = text.indexOf(' '); at > 0 && at < 60; at = text.indexOf(' ', at + 1)) {
      const rest = text.slice(at + 1, at + 41);
      if (rest.length < 12) break;
      const next = paragraphs.findIndex((paragraph) => paragraph.startsWith(rest));
      if (next > 0) return next - 1;
    }
    return -1;
  }

  function quotedWords(article) {
    return (article.highlights ?? []).reduce((sum, item) => sum + countWords(item.quote), 0);
  }

  function budget(article) {
    const quoted = quotedWords(article);
    const total = Number(article.words) || 0;
    const share = total ? quoted / total : 0;
    return { quoted, total, share, over: share > QUOTE_LIMIT };
  }

  /** What stops an article from being published, as sentences the panel can show. */
  function problems(article) {
    const found = [];
    if (!clean(article.title)) found.push('Add a title.');
    if (!clean(article.author)) found.push('Add the author.');
    if (!clean(article.sentence)) found.push('Write your one sentence for the shelf.');
    return found;
  }

  function filePath(slug) {
    return `src/content/library/${slug}.json`;
  }

  /**
   * The keys this extension writes. Anything else in a published file was added by hand
   * (bridges, additions, a highlight's heading) and Publish keeps it. `draft` is listed and
   * never written, because publishing from here means the page goes live.
   */
  const FILE_KEYS = [
    'title',
    'author',
    'url',
    'published',
    'paragraphs',
    'words',
    'firstRead',
    'lastAnnotated',
    'sentence',
    'topic',
    'type',
    'highlights',
    'closing',
    'draft',
  ];
  const HIGHLIGHT_KEYS = ['paragraph', 'quote', 'label', 'note', 'date'];

  const handAdded = (object, own) =>
    Object.fromEntries(Object.entries(object ?? {}).filter(([key]) => !own.includes(key)));

  /**
   * The file the site reads. Keys the draft left empty are left out, not written as blanks.
   * `published` is the file already in the repository, parsed, when there is one.
   */
  function toFile(article, published = null) {
    const before = Array.isArray(published?.highlights) ? published.highlights : [];
    const highlights = [...(article.highlights ?? [])]
      .sort((a, b) => a.paragraph - b.paragraph)
      .map((item) => {
        const out = { paragraph: item.paragraph, quote: clean(item.quote) };
        if (LABELS.includes(item.label)) out.label = item.label;
        if (clean(item.note)) out.note = clean(item.note);
        out.date = item.date;
        const same = before.find((other) => clean(other.quote) === out.quote);
        return { ...out, ...handAdded(same, HIGHLIGHT_KEYS) };
      });
    const file = {
      title: clean(article.title),
      author: clean(article.author),
      url: article.url,
    };
    // The site's schema takes whole numbers only.
    const size = (value) => Math.round(Number(value)) || 0;
    if (clean(article.published)) file.published = clean(article.published);
    if (size(article.paragraphs) > 0) file.paragraphs = size(article.paragraphs);
    if (size(article.words) > 0) file.words = size(article.words);
    file.firstRead = article.firstRead;
    file.lastAnnotated = article.lastAnnotated || article.firstRead;
    file.sentence = clean(article.sentence);
    if (TOPICS.includes(article.topic)) file.topic = article.topic;
    file.type = highlights.length ? 'edition' : 'shelf';
    file.highlights = highlights;
    if (clean(article.closing)) file.closing = clean(article.closing);
    return `${JSON.stringify({ ...file, ...handAdded(published, FILE_KEYS) }, null, 2)}\n`;
  }

  /**
   * A draft started again for a page that is already published takes in what the published
   * file holds, so publishing it cannot remove highlights that are on the site.
   */
  function adopt(article, published) {
    const have = new Set(article.highlights.map((item) => clean(item.quote)));
    const missing = (published.highlights ?? [])
      .filter((item) => !have.has(clean(item.quote)))
      .map((item, index) => ({
        id: `published-${index}-${Date.now()}`,
        paragraph: Number(item.paragraph) || 0,
        quote: clean(item.quote),
        label: LABELS.includes(item.label) ? item.label : '',
        note: clean(item.note),
        date: String(item.date ?? today()).slice(0, 10),
      }));
    const keep = (key) => clean(article[key]) || clean(published[key]);
    return {
      ...article,
      author: keep('author'),
      published: keep('published'),
      sentence: keep('sentence'),
      closing: keep('closing'),
      topic: keep('topic'),
      firstRead: String(published.firstRead ?? article.firstRead).slice(0, 10),
      highlights: [...article.highlights, ...missing],
      state: 'published',
      dirty: true,
    };
  }

  function newArticle(page) {
    const title = clean(page.title) || 'Untitled';
    return {
      slug: slugify(title),
      url: pageKey(page.url),
      title,
      author: clean(page.author),
      published: clean(page.published),
      paragraphs: page.paragraphs || 0,
      words: page.words || 0,
      firstRead: today(),
      lastAnnotated: today(),
      sentence: '',
      topic: '',
      closing: '',
      highlights: [],
      state: 'draft',
      dirty: true,
      commit: null,
      /** True once the agent has filled this draft in, so it is asked only once. */
      filled: false,
    };
  }

  globalThis.Library = {
    QUOTE_LIMIT,
    LABELS,
    TOPICS,
    DEFAULT_SETTINGS,
    clean,
    countWords,
    today,
    slugify,
    pageKey,
    splitParagraphs,
    findParagraph,
    quotedWords,
    budget,
    problems,
    filePath,
    toFile,
    adopt,
    newArticle,
  };
})();
