/*
 * Drafts and settings live in this browser only (chrome.storage.local). Nothing reaches the
 * repository until Publish is pressed in the panel.
 */
(() => {
  const { DEFAULT_SETTINGS, pageKey } = globalThis.Library;

  async function articles() {
    const { articles: saved = {} } = await chrome.storage.local.get('articles');
    return saved;
  }

  async function saveArticle(article) {
    const all = await articles();
    all[article.slug] = article;
    await chrome.storage.local.set({ articles: all });
  }

  async function removeArticle(slug) {
    const all = await articles();
    delete all[slug];
    await chrome.storage.local.set({ articles: all });
  }

  async function forPage(url) {
    const key = pageKey(url);
    return Object.values(await articles()).find((article) => article.url === key) ?? null;
  }

  /** What the agent answered for each page, by address, so no page is asked about twice. */
  async function fills() {
    const { fills: saved = {} } = await chrome.storage.local.get('fills');
    return saved;
  }

  async function saveFill(url, fill) {
    await chrome.storage.local.set({ fills: { ...(await fills()), [url]: fill } });
  }

  async function settings() {
    const { settings: saved = {} } = await chrome.storage.local.get('settings');
    return { ...DEFAULT_SETTINGS, ...saved };
  }

  async function saveSettings(next) {
    await chrome.storage.local.set({ settings: next });
  }

  function onChange(callback) {
    chrome.storage.onChanged.addListener((_changes, area) => {
      if (area === 'local') callback();
    });
  }

  globalThis.LibraryStore = {
    articles,
    saveArticle,
    removeArticle,
    forPage,
    fills,
    saveFill,
    settings,
    saveSettings,
    onChange,
  };
})();
