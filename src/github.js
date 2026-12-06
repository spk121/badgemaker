// Writes a file to a branch through the GitHub REST API, creating the branch
// as an orphan (no shared history) if it does not exist yet.
//
// python/badgemaker.py contains a port of this logic.

'use strict';

const MAX_ATTEMPTS = 6;

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

function validatePath(path) {
  const p = String(path || '');
  if (p === '' || p.startsWith('/') || p.endsWith('/') || p.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(`Invalid path in branch: ${JSON.stringify(p)}`);
  }
  return p;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class GitHubClient {
  constructor({ token, apiUrl = 'https://api.github.com', fetchImpl = globalThis.fetch, retryDelayMs = 1000 }) {
    if (!token) throw new Error('A GitHub token is required to publish');
    this.token = token;
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.fetch = fetchImpl;
    this.retryDelayMs = retryDelayMs;
  }

  async request(method, route, body) {
    const res = await this.fetch(`${this.apiUrl}${route}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'badgemaker',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data };
  }

  fail(what, res) {
    const msg = res.data && res.data.message ? res.data.message : JSON.stringify(res.data);
    let hint = '';
    if (res.status === 403 || res.status === 404) {
      hint =
        ' (does the token have contents: write permission on this repository? ' +
        'Add "permissions: contents: write" to the job, or use a token that can write to the target repository.)';
    }
    return new Error(`${what} failed with HTTP ${res.status}: ${msg}${hint}`);
  }

  async createOrphanBranch(repo, branch, path, content, message) {
    const tree = await this.request('POST', `/repos/${repo}/git/trees`, {
      tree: [{ path, mode: '100644', type: 'blob', content }],
    });
    if (tree.status !== 201) throw this.fail('Creating tree', tree);
    const commit = await this.request('POST', `/repos/${repo}/git/commits`, {
      message,
      tree: tree.data.sha,
      parents: [],
    });
    if (commit.status !== 201) throw this.fail('Creating commit', commit);
    const ref = await this.request('POST', `/repos/${repo}/git/refs`, {
      ref: `refs/heads/${branch}`,
      sha: commit.data.sha,
    });
    if (ref.status === 201) return true;
    if (ref.status === 422) {
      const branchRef = await this.request('GET', `/repos/${repo}/branches/${encodeURIComponent(branch)}`);
      if (branchRef.status === 200) return false; // someone else created the branch first
    }
    throw this.fail('Creating branch', ref);
  }

  // Returns 'unchanged', 'created-branch', 'created' or 'updated'.
  async putFile({ repo, branch, path, content, message }) {
    validatePath(path);
    const route = `/repos/${repo}/contents/${encodePath(path)}`;
    const ref = `?ref=${encodeURIComponent(branch)}`;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let sha;
      const got = await this.request('GET', route + ref);
      if (got.status === 200) {
        if (Array.isArray(got.data)) throw new Error(`${path} is a directory in branch ${branch}`);
        const current = Buffer.from(String(got.data.content || '').replace(/\s/g, ''), 'base64').toString('utf8');
        if (current === content) return 'unchanged';
        sha = got.data.sha;
      } else if (got.status === 404) {
        const br = await this.request('GET', `/repos/${repo}/branches/${encodeURIComponent(branch)}`);
        if (br.status === 404) {
          if (await this.createOrphanBranch(repo, branch, path, content, message)) return 'created-branch';
          continue; // lost the race to create it; try again as an update
        }
        if (br.status !== 200) throw this.fail(`Reading branch ${branch}`, br);
      } else {
        throw this.fail(`Reading ${path}`, got);
      }

      const put = await this.request('PUT', route, {
        message,
        content: Buffer.from(content, 'utf8').toString('base64'),
        branch,
        ...(sha ? { sha } : {}),
      });
      if (put.status === 200) return 'updated';
      if (put.status === 201) return 'created';
      // 409: branch moved under us; 422: sha mismatch. Both mean a parallel
      // job pushed first. Back off and retry against the new head.
      if (put.status !== 409 && put.status !== 422) throw this.fail(`Writing ${path}`, put);
      await sleep(this.retryDelayMs * attempt + Math.floor(Math.random() * this.retryDelayMs));
    }
    throw new Error(`Gave up writing ${path} after ${MAX_ATTEMPTS} attempts (too many concurrent updates?)`);
  }
}

function fileUrls({ serverUrl = 'https://github.com', repo, branch, path }) {
  const p = encodePath(path);
  const b = encodePath(branch);
  const raw =
    serverUrl.replace(/\/+$/, '') === 'https://github.com'
      ? `https://raw.githubusercontent.com/${repo}/${b}/${p}`
      : `${serverUrl.replace(/\/+$/, '')}/${repo}/raw/${b}/${p}`;
  return { raw, blob: `${serverUrl.replace(/\/+$/, '')}/${repo}/blob/${b}/${p}?raw=true` };
}

module.exports = { GitHubClient, fileUrls, validatePath };
