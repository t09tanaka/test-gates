// Run by `prepublishOnly`, before the build. A release is published from the commit its tag
// points at, and CI on GitHub has already run every check on that commit (lint, the tests, the
// heavy tests, the gates, the negative control and the full mutation run). So instead of running
// them all again here, this makes sure that what gets packed is that commit and that its run passed.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const fail = (message) => {
  console.error(`check-release: ${message}`);
  process.exit(1);
};

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const tag = `v${version}`;

if (run('git', ['status', '--porcelain']) !== '')
  fail('the working tree has changes. Publish from a clean checkout of the release tag.');

const head = run('git', ['rev-parse', 'HEAD']);
// The tag on GitHub, not a local one: CI ran on what was pushed.
const lines = run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`])
  .split('\n')
  .filter(Boolean)
  .map((line) => line.split('\t'));
// An annotated tag lists its commit under `^{}`; a lightweight one only under its own name.
const tagged = (lines.find(([, ref]) => ref.endsWith('^{}')) ?? lines[0])?.[0];
if (tagged === undefined)
  fail(`there is no tag ${tag} on origin. Create the GitHub Release first.`);
if (tagged !== head)
  fail(`HEAD is ${head.slice(0, 7)}, but ${tag} on origin is ${tagged.slice(0, 7)}.`);

const runs = JSON.parse(
  run('gh', [
    'api',
    `repos/{owner}/{repo}/commits/${head}/check-runs?per_page=100`,
    '--jq',
    '.check_runs',
  ])
);
if (runs.length === 0) fail(`CI has not run on ${head.slice(0, 7)}.`);
const pending = runs.filter((r) => r.status !== 'completed');
const failed = runs.filter(
  (r) => r.status === 'completed' && !['success', 'skipped', 'neutral'].includes(r.conclusion)
);
if (failed.length > 0)
  fail(
    `CI failed on ${head.slice(0, 7)}: ${failed.map((r) => `${r.name} (${r.conclusion})`).join(', ')}.`
  );
if (pending.length > 0)
  fail(
    `CI is still running on ${head.slice(0, 7)}: ${pending.map((r) => r.name).join(', ')}. Try again when it has finished.`
  );

console.log(
  `check-release: ${tag} is HEAD (${head.slice(0, 7)}) and all ${runs.length} CI checks on it passed.`
);
