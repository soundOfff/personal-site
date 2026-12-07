/*
 * The side panel: the draft for the page in view, the list of every draft, and settings.
 * Drafts stay in this browser. Publish is the only thing that writes to the repository.
 */
(() => {
  const L = globalThis.Library;
  const store = globalThis.LibraryStore;
  const github = globalThis.LibraryGitHub;
  const agent = globalThis.LibraryAgent;
  /** What the agent may write. Never the sentence for the shelf: that is the reader's own. */
  const AGENT_FIELDS = ['author', 'published', 'topic'];
  const AGENT_NAMES = { author: 'author', published: 'date', topic: 'topic' };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const app = document.getElementById('app');

  const state = {
    view: 'page',
    page: null,
    pageError: '',
    articles: {},
    settings: { ...L.DEFAULT_SETTINGS },
    /** One status line per place: an article slug, or 'settings'. */
    notes: {},
    /** The agent's progress per article slug: reading, typing, done or error. */
    agent: {},
    busy: '',
    confirmDelete: '',
  };
  /** Field edits are saved in order, and Publish waits for the last one. */
  let saving = Promise.resolve();

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (value !== undefined && value !== null && value !== false) node[key] = value;
    }
    node.append(
      ...children.flat(Infinity).filter((child) => child !== null && child !== undefined),
    );
    return node;
  }

  function say(where, text, tone = '') {
    state.notes[where] = { text, tone };
    render();
  }

  function update(slug, patch) {
    // The copy on screen changes at once, and what the status line said is out of date.
    if (state.articles[slug]) Object.assign(state.articles[slug], patch, { dirty: true });
    delete state.notes[slug];
    saving = saving.then(async () => {
      const current = (await store.articles())[slug];
      if (current) await store.saveArticle({ ...current, ...patch, dirty: true });
    });
    return saving;
  }

  // Reading the tab in view

  async function readTab() {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    state.page = null;
    state.pageError = '';
    if (!tab?.id || !/^https?:/.test(tab.url ?? '')) {
      state.pageError = 'Open an article in this tab to start a draft.';
    } else {
      try {
        state.page = await chrome.tabs.sendMessage(tab.id, { type: 'library:page' });
      } catch {
        state.pageError =
          'This page loaded before the extension did. Reload the page, then try again.';
      }
    }
    render();
  }

  async function load() {
    const before = state.articles;
    [state.articles, state.settings] = await Promise.all([store.articles(), store.settings()]);
    // A highlight saved from the page makes "Published" out of date.
    for (const [slug, article] of Object.entries(state.articles)) {
      if (article.dirty && before[slug] && !before[slug].dirty) delete state.notes[slug];
    }
    render();
  }

  // Actions

  async function startDraft() {
    const draft = L.newArticle(state.page);
    const taken = (slug) => state.articles[slug] && state.articles[slug].url !== draft.url;
    const base = draft.slug;
    for (let n = 2; taken(draft.slug); n++) draft.slug = `${base}-${n}`;
    await store.saveArticle(draft);
    fillDraft(draft.slug);
  }

  /**
   * Fills the empty author, date and topic of a draft. The model is asked once per page:
   * its answer is kept by address, so a draft started again costs nothing.
   */
  async function fillDraft(slug) {
    const article = (await store.articles())[slug];
    if (!article) return;
    let fill = (await store.fills())[article.url];
    if (!fill) {
      const settings = await store.settings();
      const page = state.page && L.pageKey(state.page.url) === article.url ? state.page : null;
      if (!settings.aiKey) return;
      if (!page) {
        state.agent[slug] = { phase: 'error', text: 'Open the article in this tab first.' };
        return render();
      }
      state.agent[slug] = { phase: 'reading' };
      render();
      try {
        fill = await agent.fill(settings, page);
        await store.saveFill(article.url, fill);
      } catch (error) {
        state.agent[slug] = { phase: 'error', text: error.message };
        return render();
      }
    }
    // Only empty fields are filled: what the page stated or you typed stays.
    await saving;
    const current = (await store.articles())[slug];
    if (!current) return;
    const keys = AGENT_FIELDS.filter((key) => !L.clean(current[key]) && fill[key]);
    state.agent[slug] = { phase: 'typing', keys };
    render();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const key of keys) {
        const steps = key === 'topic' ? [fill[key].length] : [...fill[key]].map((_, i) => i + 1);
        for (const length of steps) {
          // Looked up each time: a redraw in between replaces the field.
          const input = document.getElementById(`${key}-${slug}`);
          if (input) input.value = fill[key].slice(0, length);
          await wait(key === 'topic' ? 160 : 26);
        }
      }
    }
    await update(slug, {
      ...Object.fromEntries(keys.map((key) => [key, fill[key]])),
      filled: true,
    });
    const text = keys.length
      ? `Filled in by the agent: ${keys.map((key) => AGENT_NAMES[key]).join(', ')}. Check ${keys.length === 1 ? 'it' : 'them'}.`
      : 'The agent found nothing to add.';
    state.agent[slug] = { phase: 'done', keys, text, settle: true };
    render();
    setTimeout(() => {
      if (state.agent[slug]) state.agent[slug].settle = false;
    }, 1000);
  }

  async function publish(slug) {
    await saving;
    const article = (await store.articles())[slug];
    if (!article) return;
    const missing = L.problems(article);
    if (missing.length) return say(slug, missing.join(' '), 'error');
    const settings = await store.settings();
    if (!settings.token) {
      state.view = 'settings';
      return say('settings', 'Add your GitHub token, then publish again.', 'error');
    }
    state.busy = slug;
    say(slug, 'Publishing…');
    try {
      const path = L.filePath(slug);
      const existing = await github.readFile(settings, path);
      let published = null;
      try {
        published = existing ? JSON.parse(existing.text) : null;
      } catch {
        // A file that is not JSON is treated as someone else's page.
      }
      // A file a draft has never seen is either this page, published before the draft was
      // started again, or another article with the same title.
      if (existing && article.state !== 'published') {
        state.busy = '';
        if (published?.url === article.url) {
          await store.saveArticle(L.adopt(article, published));
          return say(
            slug,
            'This page is already on the site. What it holds was added to this draft. Check it, then publish the changes.',
          );
        }
        let n = 2;
        while ((await store.articles())[`${slug}-${n}`]) n++;
        await store.removeArticle(slug);
        await store.saveArticle({ ...article, slug: `${slug}-${n}` });
        return publish(`${slug}-${n}`);
      }
      const content = L.toFile(article, published);
      const commit = await github.commitFile(settings, {
        path,
        content,
        message: `feat(library): ${existing ? 'update' : 'add'} ${L.clean(article.title)}`,
        sha: existing?.sha,
      });
      // Edits made while the request was in flight stay, as changes not published yet.
      saving = saving.then(async () => {
        const latest = (await store.articles())[slug] ?? article;
        await store.saveArticle({
          ...latest,
          state: 'published',
          dirty: L.toFile(latest, published) !== content,
          commit: { sha: commit.sha, url: commit.url, author: commit.author },
        });
      });
      await saving;
      state.busy = '';
      say(
        slug,
        `Published as ${commit.author || 'you'}. The site rebuilds in about a minute.`,
        'ok',
      );
    } catch (error) {
      state.busy = '';
      say(slug, `Nothing was published. ${error.message}`, 'error');
    }
  }

  async function saveSettings(form) {
    const next = {
      ...state.settings,
      token: form.token.value.trim(),
      repo: form.repo.value.trim() || L.DEFAULT_SETTINGS.repo,
      branch: form.branch.value.trim() || L.DEFAULT_SETTINGS.branch,
      aiKey: form.aiKey.value.trim(),
    };
    await store.saveSettings(next);
    if (!next.token) return say('settings', 'Paste a token to publish.', 'error');
    say('settings', 'Checking the token…');
    try {
      const login = await github.whoAmI(next);
      const owner = next.repo.split('/')[0];
      const same = login.toLowerCase() === owner.toLowerCase();
      say(
        'settings',
        same
          ? `Commits will be made as ${login}.`
          : `This token belongs to ${login}, not ${owner}. Commits would be made as ${login}.`,
        same ? 'ok' : 'warn',
      );
    } catch (error) {
      say('settings', error.message, 'error');
    }
  }

  // Pieces

  const STAR =
    'M3 0h1v1H3zM1 1h1v1H1zM3 1h1v1H3zM5 1h1v1H5zM2 2h3v1H2zM0 3h7v1H0zM2 4h3v1H2zM1 5h1v1H1zM3 5h1v1H3zM5 5h1v1H5zM3 6h1v1H3z';

  function star() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 7 7');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('class', 'star');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', STAR);
    svg.append(path);
    return svg;
  }

  function header() {
    const tab = (view, text) =>
      el(
        'button',
        {
          type: 'button',
          ariaCurrent: state.view === view ? 'page' : undefined,
          onclick: () => {
            state.view = view;
            render();
          },
        },
        el('span', { ariaHidden: 'true' }, '('),
        ` ${text} `,
        el('span', { ariaHidden: 'true' }, ')'),
      );
    return el(
      'header',
      { className: 'top' },
      el('span', { className: 'wordmark' }, 'Tomas Brasca'),
      star(),
      el(
        'nav',
        { ariaLabel: 'Library views' },
        tab('page', 'This page'),
        tab('list', 'Drafts'),
        tab('settings', 'Settings'),
      ),
    );
  }

  function status(where, fallback) {
    const note = state.notes[where];
    return el(
      'p',
      { className: `mono status ${note?.tone ?? ''} ${note ? '' : 'muted'}`, role: 'status' },
      note?.text ?? fallback,
    );
  }

  function standing(article) {
    if (article.state !== 'published') return 'Draft, only in this browser';
    const commit = article.commit?.sha.slice(0, 7) ?? '';
    return article.dirty
      ? 'Published, with changes not published yet'
      : `Published, commit ${commit}`;
  }

  /**
   * Saves a field when it is left. `change` alone is not enough: a field redrawn while it
   * was being typed in holds text the browser no longer counts as a change.
   */
  function saveOnLeave(slug, key) {
    const save = (event) => {
      const article = state.articles[slug];
      if (article && event.target.value !== String(article[key] ?? '')) {
        update(slug, { [key]: event.target.value });
      }
    };
    return { onchange: save, onblur: save };
  }

  function field(slug, key, text, props = {}) {
    const id = `${key}-${slug}`;
    const input = el('input', {
      id,
      type: 'text',
      value: state.articles[slug][key] ?? '',
      ...saveOnLeave(slug, key),
      ...props,
    });
    return el(
      'div',
      { className: fieldClass(slug, key) },
      el('label', { htmlFor: id }, text),
      input,
    );
  }

  /** Marching cells under a field the agent is reading for, a blue rule once it writes. */
  function fieldClass(slug, key) {
    const run = state.agent[slug];
    const waiting =
      run?.phase === 'reading' && AGENT_FIELDS.includes(key) && !L.clean(state.articles[slug][key]);
    const written = run?.keys?.includes(key);
    return [
      'field',
      waiting && 'reading',
      written && run.phase === 'typing' && 'writing',
      written && run.settle && 'settle',
    ]
      .filter(Boolean)
      .join(' ');
  }

  function agentLine(article) {
    const slug = article.slug;
    const run = state.agent[slug];
    const start = (text) =>
      el(
        'button',
        { className: 'small-link', type: 'button', onclick: () => fillDraft(slug) },
        text,
      );
    if (run?.phase === 'reading' || run?.phase === 'typing') {
      return el(
        'p',
        { className: 'mono agent', ariaLive: 'polite' },
        el('span', { className: 'march', ariaHidden: 'true' }),
        run.phase === 'reading' ? 'The agent is reading the page' : 'The agent is filling in',
      );
    }
    if (run?.phase === 'error') {
      return el(
        'div',
        { className: 'actions' },
        el('p', { className: 'note' }, `The agent could not fill this in. ${run.text}`),
        start('Try again'),
      );
    }
    if (run?.phase === 'done') {
      return el('p', { className: 'mono agent', ariaLive: 'polite' }, run.text);
    }
    if (article.filled) return null;
    return state.settings.aiKey
      ? el('div', { className: 'actions' }, start('Fill in the author, date and topic'))
      : el(
          'p',
          { className: 'mono muted' },
          'With an OpenRouter key in Settings, the author, date and topic fill in by themselves.',
        );
  }

  function quoteLimit(article) {
    const { quoted, total, share, over } = L.budget(article);
    // Rounded up, so the cells cross the mark as soon as the limit is passed.
    const used = quoted ? Math.min(20, Math.ceil(share * 20)) : 0;
    const percent = Math.round(share * 100);
    const line = total
      ? `${quoted} of about ${total} words quoted / ${percent}% / limit ${L.QUOTE_LIMIT * 100}%`
      : `${quoted} words quoted. Add the article's word count to see the limit.`;
    return [
      el(
        'div',
        { className: 'cells', ariaHidden: 'true' },
        el('span', { className: 'all' }),
        el('span', { className: 'used', style: `width:${used ? used * 15 - 3 : 0}px` }),
        el('span', { className: 'limit' }),
      ),
      el('p', { className: 'mono muted' }, line),
      over
        ? el(
            'p',
            { className: 'note' },
            'You have quoted more than a quarter of the article. Remove a highlight or shorten one.',
          )
        : null,
    ];
  }

  function highlightRow(article, item, index) {
    const label = item.label ? item.label[0].toUpperCase() + item.label.slice(1) : 'Highlight';
    const remove = () =>
      update(article.slug, {
        highlights: article.highlights.filter((other) => other.id !== item.id),
      });
    return el(
      'div',
      { className: 'row' },
      el(
        'div',
        { className: 'row-top' },
        el('span', { className: 'mono' }, `${String(index + 1).padStart(2, '0')} / ${label}`),
        el('button', { className: 'small-link', type: 'button', onclick: remove }, 'Remove'),
      ),
      el('p', { className: 'quote' }, item.quote),
      item.note ? el('p', { className: 'note' }, item.note) : null,
    );
  }

  function publishRow(article) {
    const busy = state.busy === article.slug;
    const clean = article.state === 'published' && !article.dirty;
    return el(
      'div',
      { className: 'actions' },
      el(
        'button',
        {
          className: 'button primary',
          type: 'button',
          disabled: busy || clean,
          onclick: () => publish(article.slug),
        },
        busy ? 'Publishing…' : article.state === 'published' ? 'Publish changes' : 'Publish',
      ),
      status(article.slug, standing(article)),
      article.commit?.url && clean
        ? el(
            'a',
            { className: 'mono', href: article.commit.url, target: '_blank', rel: 'noopener' },
            'See the commit',
          )
        : null,
    );
  }

  function deleteRow(article) {
    if (state.confirmDelete !== article.slug) {
      const ask = () => {
        state.confirmDelete = article.slug;
        render();
      };
      return el(
        'button',
        { className: 'small-link', type: 'button', onclick: ask },
        'Delete draft',
      );
    }
    const keep = () => {
      state.confirmDelete = '';
      render();
    };
    const gone = async () => {
      state.confirmDelete = '';
      await store.removeArticle(article.slug);
    };
    const warning =
      article.state === 'published'
        ? 'This removes the draft from this browser. The published page stays on the site.'
        : 'This removes the draft and its highlights from this browser.';
    return el(
      'div',
      { className: 'actions' },
      el('p', { className: 'note' }, warning),
      el('button', { className: 'button', type: 'button', onclick: gone }, 'Delete draft'),
      el('button', { className: 'small-link', type: 'button', onclick: keep }, 'Keep it'),
    );
  }

  // Views

  function editor(article) {
    const slug = article.slug;
    const sorted = [...article.highlights].sort((a, b) => a.paragraph - b.paragraph);
    const topic = el(
      'select',
      { id: `topic-${slug}`, ...saveOnLeave(slug, 'topic') },
      el('option', { value: '' }, 'No topic'),
      L.TOPICS.map((name) => el('option', { value: name, selected: article.topic === name }, name)),
    );
    const closing = el('textarea', {
      id: `closing-${slug}`,
      rows: 4,
      value: article.closing ?? '',
      ...saveOnLeave(slug, 'closing'),
    });
    return [
      el('p', { className: 'eyebrow' }, 'Reading now'),
      el('h2', { className: 'title' }, article.title),
      el(
        'section',
        { className: 'block' },
        agentLine(article),
        field(slug, 'title', 'Title'),
        field(slug, 'author', 'Author'),
        field(slug, 'published', 'Published, for example May 2008'),
        el(
          'div',
          { className: 'pair' },
          field(slug, 'paragraphs', 'Paragraphs', { type: 'number', min: 0 }),
          field(slug, 'words', 'Words', { type: 'number', min: 0 }),
        ),
      ),
      el(
        'section',
        { className: 'block' },
        field(slug, 'sentence', 'One sentence for the shelf'),
        el(
          'div',
          { className: fieldClass(slug, 'topic') },
          el('label', { htmlFor: topic.id }, 'Topic'),
          topic,
        ),
      ),
      el(
        'section',
        { className: 'block' },
        el('p', { className: 'mono' }, `Highlights / ${sorted.length}`),
        quoteLimit(article),
        el(
          'div',
          { className: 'rows' },
          sorted.length
            ? sorted.map((item, index) => highlightRow(article, item, index))
            : el('p', { className: 'empty' }, 'No highlights yet. Select a passage on the page.'),
        ),
      ),
      el(
        'section',
        { className: 'block' },
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: closing.id }, 'What I take from it'),
          closing,
        ),
      ),
      el('section', { className: 'block' }, publishRow(article), deleteRow(article)),
    ];
  }

  function pageView() {
    if (state.pageError) return el('p', { className: 'empty' }, state.pageError);
    if (!state.page) return el('p', { className: 'empty' }, 'Reading the page…');
    const key = L.pageKey(state.page.url);
    const article = Object.values(state.articles).find((item) => item.url === key);
    if (article) return editor(article);
    return [
      el('p', { className: 'eyebrow' }, 'This page'),
      el('h2', { className: 'title' }, L.clean(state.page.title) || 'Untitled'),
      el(
        'section',
        { className: 'block' },
        el('p', { className: 'note' }, 'Start a draft to highlight passages on this page.'),
        el(
          'div',
          { className: 'actions' },
          el(
            'button',
            { className: 'button primary', type: 'button', onclick: startDraft },
            'Start a draft',
          ),
        ),
      ),
    ];
  }

  function listRow(article) {
    const count = article.highlights.length;
    const open = () => chrome.tabs.create({ url: article.url });
    return el(
      'div',
      { className: 'row' },
      el('h3', { className: 'article-name' }, article.title),
      el(
        'p',
        { className: 'mono muted' },
        `${article.author || 'No author yet'} / ${count} ${count === 1 ? 'highlight' : 'highlights'}`,
      ),
      publishRow(article),
      el(
        'div',
        { className: 'actions' },
        el(
          'button',
          { className: 'small-link', type: 'button', onclick: open },
          'Open the article',
        ),
      ),
    );
  }

  function listView() {
    const all = Object.values(state.articles).sort((a, b) =>
      b.lastAnnotated.localeCompare(a.lastAnnotated),
    );
    const waiting = all.filter((article) => article.state !== 'published' || article.dirty);
    const live = all.filter((article) => article.state === 'published' && !article.dirty);
    const group = (title, items, emptyText) => [
      el('p', { className: 'eyebrow group-title' }, `${title} / ${items.length}`),
      el(
        'div',
        { className: 'rows' },
        items.length ? items.map(listRow) : el('p', { className: 'empty' }, emptyText),
      ),
    ];
    return [
      el('h2', { className: 'title' }, 'Drafts'),
      group('Not published', waiting, 'No drafts. Open an article and start one from This page.'),
      group('Published', live, 'Nothing published yet.'),
    ];
  }

  function settingsView() {
    const { token, repo, branch, aiKey } = state.settings;
    const input = (name, text, value, type = 'text') =>
      el(
        'div',
        { className: 'field' },
        el('label', { htmlFor: name }, text),
        el('input', { id: name, name, type, value, autocomplete: 'off', spellcheck: false }),
      );
    const form = el(
      'form',
      {
        className: 'block',
        onsubmit: (event) => {
          event.preventDefault();
          saveSettings(event.target);
        },
      },
      input('token', 'GitHub token', token, 'password'),
      input('repo', 'Repository', repo),
      input('branch', 'Branch', branch),
      input('aiKey', 'OpenRouter key, for the agent', aiKey, 'password'),
      el(
        'div',
        { className: 'actions' },
        el('button', { className: 'button primary', type: 'submit' }, 'Save and check'),
        status('settings', token ? 'Token saved in this browser' : 'No token yet'),
      ),
    );
    return [
      el('h2', { className: 'title' }, 'Settings'),
      form,
      el(
        'p',
        { className: 'note muted' },
        'Create a fine-grained token in your GitHub account: Settings, Developer settings, Fine-grained tokens. Give it this repository only, with Contents set to Read and write. Commits are made as the account that owns the token.',
      ),
      el(
        'p',
        { className: 'note muted' },
        'The OpenRouter key is optional. With it, an agent fills in the author, date and topic when you start a draft. It reads the start and end of the page once per article, with a small model, and the answer is kept in this browser. Create the key at openrouter.ai/keys.',
      ),
    ];
  }

  /** A redraw between press and release would replace the button and swallow the click. */
  let pressing = false;
  let redraw = false;
  document.addEventListener('pointerdown', () => {
    pressing = true;
  });
  // The timeout lets the click run first. A press released outside the panel ends on blur.
  const release = () =>
    setTimeout(() => {
      pressing = false;
      if (redraw) render();
    }, 0);
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);
  window.addEventListener('blur', release);

  function render() {
    if (pressing) {
      redraw = true;
      return;
    }
    redraw = false;
    // The field being typed in keeps its focus, its text and its caret through the redraw.
    const active = app.contains(document.activeElement) ? document.activeElement : null;
    const typing = active?.id
      ? {
          id: active.id,
          value: active.value,
          start: active.selectionStart,
          end: active.selectionEnd,
        }
      : null;
    const views = { page: pageView, list: listView, settings: settingsView };
    app.replaceChildren(header(), el('main', {}, views[state.view]()));
    const field = typing && document.getElementById(typing.id);
    if (!field) return;
    if (typing.value !== undefined) field.value = typing.value;
    field.focus();
    try {
      field.setSelectionRange(typing.start, typing.end);
    } catch {
      // Number fields and selects have no caret to restore.
    }
  }

  store.onChange(load);
  chrome.tabs.onActivated.addListener(readTab);
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (tab.active && change.status === 'complete') readTab();
  });
  load();
  readTab();
})();
