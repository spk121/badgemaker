// Entry point for the badgemaker GitHub Action. No dependencies: inputs and
// outputs use the runner's environment-variable and file protocols directly.

'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { makeBadge, makeTextPanel, excerpt } = require('./svg');
const { GitHubClient, fileUrls, validatePath } = require('./github');

function getInput(name, fallback = '') {
  const v = process.env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

function getBool(name, fallback) {
  const v = getInput(name, '').toLowerCase();
  if (v === '') return fallback;
  if (['true', 'yes', '1', 'on'].includes(v)) return true;
  if (['false', 'no', '0', 'off'].includes(v)) return false;
  throw new Error(`Input ${name} must be true or false, got ${JSON.stringify(v)}`);
}

function getCount(name, fallback) {
  const v = getInput(name, String(fallback));
  if (!/^\d+$/.test(v)) throw new Error(`Input ${name} must be a non-negative integer, got ${JSON.stringify(v)}`);
  return parseInt(v, 10);
}

function appendFileCommand(envName, text) {
  const file = process.env[envName];
  if (file) fs.appendFileSync(file, text);
}

function setOutput(name, value) {
  const delim = `ghadelim_${crypto.randomUUID()}`;
  appendFileCommand('GITHUB_OUTPUT', `${name}<<${delim}\n${value}\n${delim}\n`);
}

function markdownImage(alt, url) {
  const escapedAlt = String(alt).replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  return `![${escapedAlt}](<${url}>)`;
}

function buildSvg() {
  const type = getInput('type', 'badge').toLowerCase();
  if (type === 'badge') {
    return {
      svg: makeBadge({ label: getInput('label'), status: getInput('status'), color: getInput('color') }),
      what: `${getInput('label')} ${getInput('status')}`.trim(),
    };
  }
  if (type === 'text') {
    const missing = getInput('missing-text', 'No output');
    const noMatch = getInput('no-match-text', missing);
    const maxLines = getCount('max-lines', 50);
    const maxColumns = getCount('max-columns', 200);
    const file = getInput('text-file');
    let shown;
    if (file && !fs.existsSync(file)) {
      console.log(`::warning::text-file ${file} not found; using missing-text`);
      shown = missing;
    } else {
      const text = file ? fs.readFileSync(file, 'utf8') : process.env.INPUT_TEXT || '';
      shown = excerpt(text, {
        startPattern: getInput('start-pattern'),
        startMatch: getInput('start-match', 'last').toLowerCase(),
        maxLines,
      });
      if (shown === null) {
        console.log('::warning::start-pattern not found; using no-match-text');
        shown = noMatch;
      }
    }
    return { svg: makeTextPanel(shown, { maxColumns }), what: 'text panel' };
  }
  throw new Error(`Input type must be "badge" or "text", got ${JSON.stringify(type)}`);
}

async function run() {
  const { svg, what } = buildSvg();

  const outputFile = getInput('output-file');
  if (outputFile) {
    fs.writeFileSync(outputFile, svg);
    console.log(`Wrote ${outputFile}`);
  }
  setOutput('svg', svg);

  if (!getBool('publish', true)) {
    console.log('publish is false; not pushing anything');
    return;
  }

  const filename = getInput('filename');
  if (!filename) throw new Error('Input filename is required when publish is true (e.g. "msys.svg")');
  const directory = getInput('directory').replace(/^\/+|\/+$/g, '');
  const path = validatePath(directory ? `${directory}/${filename}` : filename);
  const repo = getInput('repository', process.env.GITHUB_REPOSITORY || '');
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`Invalid repository: ${JSON.stringify(repo)}`);
  const branch = getInput('branch', 'badges');
  const message = getInput('commit-message', `Update ${path}${what ? ` (${what})` : ''}`);

  const client = new GitHubClient({
    token: getInput('token'),
    apiUrl: process.env.GITHUB_API_URL || 'https://api.github.com',
  });
  const result = await client.putFile({ repo, branch, path, content: svg, message });
  const urls = fileUrls({ serverUrl: process.env.GITHUB_SERVER_URL, repo, branch, path });
  const alt = what || filename;
  const markdown = markdownImage(alt, urls.raw);

  console.log(`${result}: ${repo}@${branch}:${path}`);
  console.log(`URL: ${urls.raw}`);
  setOutput('result', result);
  setOutput('path', path);
  setOutput('url', urls.raw);
  setOutput('blob-url', urls.blob);
  setOutput('markdown', markdown);
  appendFileCommand(
    'GITHUB_STEP_SUMMARY',
    `### badgemaker: \`${path}\` (${result})\n\n${markdown}\n\n` +
      '```markdown\n' + markdown + '\n```\n\n' +
      `For a private repository use \`${urls.blob}\` instead.\n\n`,
  );
}

if (require.main === module) {
  run().catch((err) => {
    console.log(`::error::${String(err && err.message ? err.message : err).replace(/\r?\n/g, '%0A')}`);
    process.exitCode = 1;
  });
}

module.exports = { markdownImage };
