// Tests for publishing, against an in-memory fake of the GitHub REST API.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { GitHubClient, fileUrls, validatePath } = require('../src/github');

// A tiny fake of the endpoints the client uses. files: Map of branch -> Map of path -> content.
function fakeGitHub({ branches = {}, conflicts = 0, refFailure = null, raceOnRef = false } = {}) {
  const state = new Map(Object.entries(branches).map(([b, files]) => [b, new Map(Object.entries(files))]));
  const calls = [];
  let pendingConflicts = conflicts;
  const sha = (s) => `sha-${Buffer.from(s).toString('hex').slice(0, 12)}`;
  const json = (status, data) => ({ status, text: async () => (data === undefined ? '' : JSON.stringify(data)) });
  let lastTree = null;

  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push(`${init.method} ${u.pathname}`);
    assert.equal(init.headers.Authorization, 'Bearer tok');
    let m;
    if ((m = u.pathname.match(/^\/repos\/o\/r\/contents\/(.+)$/))) {
      const path = m[1].split('/').map(decodeURIComponent).join('/');
      if (init.method === 'GET') {
        const files = state.get(u.searchParams.get('ref'));
        if (!files || !files.has(path)) return json(404, { message: 'Not Found' });
        const c = files.get(path);
        // GitHub wraps base64 at 60 columns.
        const b64 = Buffer.from(c).toString('base64').replace(/(.{60})/g, '$1\n');
        return json(200, { sha: sha(c), content: b64 });
      }
      if (init.method === 'PUT') {
        const files = state.get(body.branch);
        if (!files) return json(404, { message: 'Branch not found' });
        if (pendingConflicts > 0) {
          pendingConflicts--;
          return json(409, { message: 'conflict' });
        }
        const existed = files.has(path);
        if (existed && body.sha !== sha(files.get(path))) return json(409, { message: 'sha mismatch' });
        files.set(path, Buffer.from(body.content, 'base64').toString('utf8'));
        return json(existed ? 200 : 201, {});
      }
    }
    if ((m = u.pathname.match(/^\/repos\/o\/r\/branches\/(.+)$/))) {
      return state.has(decodeURIComponent(m[1])) ? json(200, {}) : json(404, { message: 'Branch not found' });
    }
    if (u.pathname === '/repos/o/r/git/trees') {
      lastTree = body.tree;
      return json(201, { sha: 'tree1' });
    }
    if (u.pathname === '/repos/o/r/git/commits') {
      assert.deepEqual(body.parents, []);
      return json(201, { sha: 'commit1' });
    }
    if (u.pathname === '/repos/o/r/git/refs') {
      const b = body.ref.replace('refs/heads/', '');
      if (refFailure) return json(422, { message: refFailure });
      if (state.has(b)) return json(422, { message: 'Reference already exists' });
      if (raceOnRef) {
        state.set(b, new Map());
        return json(422, { message: 'Reference already exists' });
      }
      state.set(b, new Map(lastTree.map((t) => [t.path, t.content])));
      return json(201, {});
    }
    throw new Error(`unexpected request ${init.method} ${url}`);
  };
  return { fetchImpl, state, calls };
}

const client = (fake) => new GitHubClient({ token: 'tok', fetchImpl: fake.fetchImpl, retryDelayMs: 1 });
const put = (fake, content, path = 'master/a.svg') =>
  client(fake).putFile({ repo: 'o/r', branch: 'badges', path, content, message: 'm' });

test('creates an orphan branch when it does not exist', async () => {
  const fake = fakeGitHub();
  assert.equal(await put(fake, '<svg/>'), 'created-branch');
  assert.equal(fake.state.get('badges').get('master/a.svg'), '<svg/>');
});

test('handles a branch created between checking and creating its ref', async () => {
  const fake = fakeGitHub({ raceOnRef: true });
  assert.equal(await put(fake, '<svg/>'), 'created');
  assert.equal(fake.state.get('badges').get('master/a.svg'), '<svg/>');
});

test('preserves a branch creation validation error when no branch exists', async () => {
  const fake = fakeGitHub({ refFailure: 'Invalid branch name' });
  await assert.rejects(put(fake, '<svg/>'), /Creating branch failed with HTTP 422: Invalid branch name/);
  assert.equal(fake.calls.filter((call) => call === 'POST /repos/o/r/git/trees').length, 1);
});

test('creates, updates, and skips unchanged files', async () => {
  const fake = fakeGitHub({ branches: { badges: {} } });
  assert.equal(await put(fake, 'one'), 'created');
  assert.equal(await put(fake, 'two'), 'updated');
  assert.equal(await put(fake, 'two'), 'unchanged');
  assert.equal(fake.state.get('badges').get('master/a.svg'), 'two');
});

test('retries when a parallel job pushed first', async () => {
  const fake = fakeGitHub({ branches: { badges: { 'master/a.svg': 'old' } }, conflicts: 2 });
  assert.equal(await put(fake, 'new'), 'updated');
  assert.equal(fake.calls.filter((c) => c.startsWith('PUT')).length, 3);
});

test('encodes path segments', async () => {
  const fake = fakeGitHub({ branches: { badges: {} } });
  assert.equal(await put(fake, 'x', 'feature x/a b.svg'), 'created');
  assert.ok(fake.calls.includes('PUT /repos/o/r/contents/feature%20x/a%20b.svg'));
});

test('explains permission errors', async () => {
  const fetchImpl = async () => ({ status: 403, text: async () => JSON.stringify({ message: 'Resource not accessible by integration' }) });
  const c = new GitHubClient({ token: 'tok', fetchImpl });
  await assert.rejects(
    c.putFile({ repo: 'o/r', branch: 'badges', path: 'a.svg', content: 'x', message: 'm' }),
    /HTTP 403.*contents: write/,
  );
});

test('rejects bad paths', () => {
  for (const p of ['', '/a.svg', 'a/../b.svg', 'a//b.svg', 'dir/']) assert.throws(() => validatePath(p));
  assert.equal(validatePath('master/a.svg'), 'master/a.svg');
});

test('urls', () => {
  assert.deepEqual(fileUrls({ repo: 'o/r', branch: 'badges', path: 'master/a.svg' }), {
    raw: 'https://raw.githubusercontent.com/o/r/badges/master/a.svg',
    blob: 'https://github.com/o/r/blob/badges/master/a.svg?raw=true',
  });
});
