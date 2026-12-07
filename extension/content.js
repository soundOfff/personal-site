/*
 * Runs on every page but stays silent until the page has a draft (started from the panel).
 * Then a text selection offers "Highlight", and the saved highlight goes into that draft.
 */
(() => {
  const { LABELS, clean, countWords, findParagraph, splitParagraphs, today } = globalThis.Library;
  const store = globalThis.LibraryStore;

  let article = null;
  let host = null;
  let box = null;
  /** Holds the popover's content and undoes the page zoom, so it stays one size. */
  let inner = null;
  let zoom = 1;
  let pending = null;
  /** While a note is being written, only Save, Cancel and Escape close the popover. */
  let composing = false;

  const bodyText = () => {
    const body = document.querySelector('article') || document.querySelector('main');
    return (body || document.body).innerText;
  };
  const paragraphs = () => splitParagraphs(bodyText());

  /** The start and the end of the page, where a date or a byline usually sits. */
  function excerpt() {
    const text = bodyText()
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return text.length > 2400 ? `${text.slice(0, 1800)}\n[…]\n${text.slice(-600)}` : text;
  }

  function pageInfo() {
    const meta = (selector) => document.querySelector(selector)?.content ?? '';
    const blocks = paragraphs();
    return {
      url: location.href,
      title: meta('meta[property="og:title"]') || document.title,
      author: meta('meta[name="author"]'),
      published: meta('meta[property="article:published_time"]').slice(0, 10),
      paragraphs: blocks.length,
      words: blocks.reduce((sum, block) => sum + countWords(block), 0),
      excerpt: excerpt(),
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type === 'library:page') respond(pageInfo());
  });

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  /** Fonts declared inside a shadow root are ignored, so they are added to the page instead. */
  function loadFonts() {
    const faces = [
      ['Library Geist', 'geist-latin-wght-normal.woff2', 'normal', '100 900'],
      ['Library Newsreader', 'newsreader-latin-wght-normal.woff2', 'normal', '200 800'],
      ['Library Mono', 'jetbrains-mono-latin-wght-normal.woff2', 'normal', '100 800'],
    ];
    for (const [family, file, style, weight] of faces) {
      const source = `url(${chrome.runtime.getURL(`fonts/${file}`)})`;
      new FontFace(family, source, { style, weight })
        .load()
        .then((face) => document.fonts.add(face))
        // A page may forbid extension fonts. The fallbacks in tokens.css take over.
        .catch(() => {});
    }
  }

  async function mount() {
    if (host) return;
    host = el('div');
    host.style.cssText = 'position:absolute;top:0;left:0;z-index:2147483647';
    const root = host.attachShadow({ mode: 'open' });
    const sheets = await Promise.all(
      ['tokens.css', 'content.css'].map((file) =>
        fetch(chrome.runtime.getURL(file)).then((response) => response.text()),
      ),
    );
    inner = el('div');
    box = el('div', { className: 'box', hidden: true }, inner);
    root.append(el('style', {}, sheets.join('\n')), box);
    document.documentElement.append(host);
    loadFonts();
  }

  function hide() {
    pending = null;
    composing = false;
    if (box) box.hidden = true;
  }

  function place(rect) {
    // Lengths inside `inner` are divided by the page zoom; these two are in page pixels.
    inner.style.zoom = String(1 / zoom);
    inner.style.setProperty('--room', `${(window.innerWidth - 32) * zoom}px`);
    const width = Math.min(360 / zoom, window.innerWidth - 32);
    const left = Math.max(16, Math.min(rect.left, window.innerWidth - width - 16));
    box.style.left = `${left + window.scrollX}px`;
    box.style.top = `${rect.bottom + window.scrollY + 8}px`;
    box.hidden = false;
  }

  function showButton(rect) {
    const button = el('button', { className: 'button primary', type: 'button' }, 'Highlight');
    button.addEventListener('click', () => showComposer(rect));
    inner.replaceChildren(button);
    place(rect);
  }

  function showComposer(rect) {
    composing = true;
    let label = '';
    const chips = LABELS.map((name) => {
      const chip = el(
        'button',
        { className: 'chip mono', type: 'button', ariaPressed: 'false' },
        name[0].toUpperCase() + name.slice(1),
      );
      chip.addEventListener('click', () => {
        label = label === name ? '' : name;
        chips.forEach((other, index) => {
          other.ariaPressed = String(LABELS[index] === label);
        });
      });
      return chip;
    });
    const note = el('textarea', { id: 'library-note', rows: 2 });
    const save = el('button', { className: 'button primary', type: 'button' }, 'Save highlight');
    const cancel = el('button', { className: 'button', type: 'button' }, 'Cancel');
    save.addEventListener('click', () => saveHighlight(label, note.value));
    cancel.addEventListener('click', hide);

    const words = countWords(pending.quote);
    inner.replaceChildren(
      el(
        'div',
        { className: 'card' },
        el('p', { className: 'eyebrow mono' }, `New highlight / ${words} words`),
        el('p', { className: 'quote' }, pending.quote),
        el('div', { className: 'chips', role: 'group', ariaLabel: 'Kind of note' }, ...chips),
        el(
          'div',
          {},
          el('label', { htmlFor: 'library-note' }, 'Your note'),
          note,
          el('p', { className: 'hint mono' }, 'A highlight with no note is allowed.'),
        ),
        el('div', { className: 'row' }, save, cancel),
      ),
    );
    place(rect);
    note.focus();
  }

  async function saveHighlight(label, note) {
    const quote = pending?.quote;
    const draft = await store.forPage(location.href);
    if (!quote || !draft) return hide();
    draft.highlights.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      paragraph: Math.max(findParagraph(paragraphs(), quote), 0),
      quote,
      label,
      note: clean(note),
      date: today(),
    });
    draft.lastAnnotated = today();
    draft.dirty = true;
    await store.saveArticle(draft);
    document.getSelection()?.removeAllRanges();
    hide();
  }

  async function readSelection() {
    const selection = document.getSelection();
    const quote = clean(selection?.toString());
    if (!selection || selection.isCollapsed || countWords(quote) < 2) return hide();
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    await mount();
    zoom = await chrome.runtime.sendMessage({ type: 'library:zoom' }).catch(() => 1);
    if (!(zoom > 0)) zoom = 1;
    pending = { quote };
    showButton(rect);
  }

  document.addEventListener('mouseup', (event) => {
    // Clicks inside the popover arrive retargeted to its host and must not close it.
    if (!article || composing || event.target === host) return;
    setTimeout(readSelection, 0);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });

  async function refresh() {
    article = await store.forPage(location.href);
    if (!article) hide();
  }
  store.onChange(refresh);
  refresh();
})();
