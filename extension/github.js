/*
 * The only code that talks to GitHub. Commits are made as whoever owns the token, so a token
 * created by the repo owner's account puts that account on every commit.
 */
(() => {
  const API = 'https://api.github.com';

  async function call(settings, path, init = {}) {
    const response = await fetch(`${API}${path}`, {
      // A cached answer would carry the sha of the file before the last publish.
      cache: 'no-store',
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${settings.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...init.headers,
      },
    });
    if (response.status === 404) return null;
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = body.message || response.statusText || 'no reason given';
      throw new Error(`GitHub answered ${response.status}: ${reason}`);
    }
    return body;
  }

  function toBase64(text) {
    let binary = '';
    for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  /** The account the token belongs to, which is the account the commits will carry. */
  async function whoAmI(settings) {
    const user = await call(settings, '/user');
    if (!user) throw new Error('GitHub did not recognise this token.');
    return user.login;
  }

  function fromBase64(encoded) {
    const binary = atob(String(encoded ?? '').replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  }

  /** The file as the branch holds it now, or null when there is none. */
  async function readFile(settings, path) {
    const url = `/repos/${settings.repo}/contents/${path}?ref=${encodeURIComponent(settings.branch)}`;
    const file = await call(settings, url);
    return file ? { sha: file.sha, text: fromBase64(file.content) } : null;
  }

  /** Create one file, or replace the version with `sha`, in one commit, and report it. */
  async function commitFile(settings, { path, content, message, sha }) {
    const url = `/repos/${settings.repo}/contents/${path}`;
    const saved = await call(settings, url, {
      method: 'PUT',
      body: JSON.stringify({
        message,
        content: toBase64(content),
        branch: settings.branch,
        ...(sha ? { sha } : {}),
      }),
    });
    if (!saved) {
      throw new Error(
        `GitHub could not find ${settings.repo}. Check the repository name and that the token can write to it.`,
      );
    }
    return {
      sha: saved.commit.sha,
      url: saved.commit.html_url,
      author: saved.commit.author?.name ?? '',
    };
  }

  globalThis.LibraryGitHub = { whoAmI, readFile, commitFile };
})();
