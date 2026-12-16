#!/usr/bin/env node
// Commits a package's review records, and keeps its review working files
// out of git.
//
//   node commit-records.mjs <package folder> [-m "<message>"]
//
// The records are what a later run or a later reader needs and nothing can
// rebuild: review/provenance.yaml (where each item of the contract came
// from) and review/attention.json (the ratings a re-rating starts from).
// Everything else in review/, and findings/, is working state: answers and
// questions that are applied and removed, the server's own files, a
// reviewer's findings list that each review run replaces.
//
// A decision on a reviewer's finding (a finding:<id> entry of the provenance
// record) can describe a weakness that is still there, so it is left out of
// the commit until the finding's outcome is fixed or moot, as the `findings`
// command has it (DONE). The file itself keeps it, and shows as changed.
//
// It commits only the records (and the .gitignore lines it adds), whatever
// else is staged or changed, so it is safe to run while a contract is
// under review. It prints one line:
//
//   COMMITTED <sha> <paths>   the records are in a new commit
//   UNCHANGED                 they were already committed as they are
//   NO-HISTORY <why>          they could not be committed; tell the person
//
// and, before it, a HELD line for each decision left out, and an IGNORED
// line for each record the repository's ignore rules keep out. A repository that ignores spec/ keeps the contract out
// on purpose, and the records stay out with it.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const RECORDS = ['review/provenance.yaml', 'review/attention.json'];

// `review/*` and not `review/`, or the records could not be re-included.
export const IGNORE_LINES = [
  'review/*',
  ...RECORDS.map((record) => `!${record}`),
  'findings/',
];
const IGNORE_COMMENT = '# Review working files. The review records are committed.';

function git(dir, args, { index, input } = {}) {
  try {
    const out = execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'], ...(index ? { env: { ...process.env, GIT_INDEX_FILE: index } } : {}) });
    return { code: 0, out };
  } catch (error) {
    if (typeof error.status !== 'number') throw error;
    return { code: error.status, out: String(error.stdout ?? ''), err: String(error.stderr ?? '') };
  }
}

function must(dir, args, opts) {
  const result = git(dir, args, opts);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.err || result.out).trim()}`);
  return result.out;
}

const ignored = (dir, file) => git(dir, ['check-ignore', '-q', '--', file]).code === 0;
const tracked = (dir, file) => must(dir, ['ls-files', '--', file]).trim() !== '';

// A merge, rebase or cherry-pick that has stopped: a commit now would land
// in the middle of it.
function inProgress(dir) {
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    const file = must(dir, ['rev-parse', '--git-path', name]).trim();
    if (fs.existsSync(path.isAbsolute(file) ? file : path.join(dir, file))) return name;
  }
  return null;
}

// Adds the ignore lines the folder's .gitignore lacks. Returns whether it
// wrote anything.
function ensureIgnoreLines(dir, lines) {
  const file = path.join(dir, '.gitignore');
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const have = new Set(before.split(/\r?\n/).map((line) => line.trim()));
  if (lines.every((line) => have.has(line))) return false;
  const gap = before === '' || before.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(file, `${before}${gap}${before === '' ? '' : '\n'}${IGNORE_COMMENT}\n${lines.join('\n')}\n`);
  return true;
}

const PROVENANCE = 'review/provenance.yaml';

// The provenance record without the decisions on findings that aren't in
// `settled`, every other byte as it was: { text, held }, or null when there is nothing to leave out.
function withoutOpen(file, settled) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!text.includes('finding:')) return null;
  const doc = createRequire(import.meta.url)('yaml').parseDocument(text);
  const pairs = doc.contents?.items;
  if (doc.errors.length || !Array.isArray(pairs) || doc.contents.flow) throw new Error(`${PROVENANCE} can't be read entry by entry, and may hold decisions on open findings. Nothing was committed.`);
  const starts = pairs.map((p) => p.key.range[0]);
  const held = [];
  let out = text.slice(0, starts[0]);
  pairs.forEach((p, i) => {
    const key = String(p.key.value);
    if (key.startsWith('finding:') && !settled.has(key.slice('finding:'.length))) held.push(key);
    else out += text.slice(starts[i], starts[i + 1] ?? text.length);
  });
  return held.length ? { text: out, held } : null;
}

// Commits `paths` with `text` in place of the provenance record's, from an
// index of its own, so neither the file nor what is staged is touched.
// Returns whether there was anything to commit.
function commitWith(dir, paths, text, message) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-records-index-'));
  const own = { index: path.join(tmp, 'index') };
  try {
    if (git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).code === 0) must(dir, ['read-tree', 'HEAD'], own);
    const others = paths.filter((p) => p !== PROVENANCE);
    if (others.length) must(dir, ['add', '-A', '-f', '--', ...others], own);
    const at = `${must(dir, ['rev-parse', '--show-prefix']).trim()}${PROVENANCE}`;
    if (text.trim()) {
      const blob = must(dir, ['hash-object', '-w', '--stdin', `--path=${PROVENANCE}`], { input: text }).trim();
      must(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${at}`], own);
    } else git(dir, ['rm', '-q', '--cached', '--ignore-unmatch', '--', PROVENANCE], own);
    if (git(dir, ['diff', '--cached', '--quiet', '--', ...paths], own).code === 0) return false;
    must(dir, ['commit', '-q', '-m', message], own);
    git(dir, ['reset', '-q', '--', ...paths]); // the real index follows the commit
    return true;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// `settled`: the ids of the findings whose outcome is fixed or moot.
export function commitRecords(folder, {
  message = 'Record where the contract came from and its review ratings',
  records = RECORDS,
  ignoreLines = IGNORE_LINES,
  settled = new Set(),
} = {}) {
  const dir = path.resolve(folder);
  const notes = [];
  if (!fs.existsSync(dir)) throw new Error(`No such folder: ${dir}`);
  if (git(dir, ['rev-parse', '--is-inside-work-tree']).code !== 0) {
    return { status: 'NO-HISTORY', detail: `${dir} is not in a git repository`, notes };
  }
  // A path inside spec/, so `spec/`, `spec/*` and `spec/**` all count,
  // whether or not the folder exists yet.
  if (ignored(dir, 'spec/contents')) {
    return { status: 'NO-HISTORY', detail: 'this repository ignores spec/, so the contract and its review records are kept out of it', notes };
  }
  const stopped = inProgress(dir);
  if (stopped) throw new Error(`A merge, rebase or cherry-pick is in progress in this repository (${stopped}). Finish or abort it, then run this again. Nothing was changed.`);
  // A record that is gone from disk but still tracked counts: its deletion
  // is committed, so git doesn't keep answers that were applied and removed.
  const present = records.filter((record) => fs.existsSync(path.join(dir, record)) || tracked(dir, record));
  if (!present.length) return { status: 'UNCHANGED', detail: '(no review records written yet)', notes };

  const kept = present.filter((record) => !ignored(dir, record));
  for (const record of present) {
    if (!kept.includes(record)) notes.push(`IGNORED ${record} (the repository's ignore rules keep it out)`);
  }
  if (!kept.length) {
    return { status: 'NO-HISTORY', detail: "this repository's ignore rules keep the review records out (review/ is ignored), though not the contract", notes };
  }

  const paths = [...kept];
  const open = kept.includes(PROVENANCE) ? withoutOpen(path.join(dir, PROVENANCE), settled) : null;
  for (const key of open?.held ?? []) notes.push(`HELD ${key} (its outcome isn't fixed or moot, so git doesn't get it yet: run this again when it is)`);
  // Leave the ignore file alone where the repository already has its own
  // rule for a record, and never fold the person's uncommitted edits to it
  // into this commit.
  if (ignoreLines && kept.length === present.length) {
    const clean = must(dir, ['status', '--porcelain', '--', '.gitignore']).trim() === '';
    if (ensureIgnoreLines(dir, ignoreLines)) {
      if (clean) paths.push('.gitignore');
      else notes.push('NOTE .gitignore had uncommitted changes, so the lines added to it are left for you to commit');
    }
  }

  // -f: a record that is already tracked can sit under a directory rule
  // check-ignore doesn't report. -A: a tracked record deleted from disk.
  if (open) {
    if (!commitWith(dir, paths, open.text, message)) return { status: 'UNCHANGED', notes };
  } else {
    must(dir, ['add', '-A', '-f', '--', ...paths]);
    if (git(dir, ['diff', '--cached', '--quiet', '--', ...paths]).code === 0) {
      return { status: 'UNCHANGED', notes };
    }
    must(dir, ['commit', '-q', '-m', message, '--only', '--', ...paths]);
  }
  const sha = must(dir, ['rev-parse', '--short', 'HEAD']).trim();
  return { status: 'COMMITTED', detail: `${sha} ${paths.join(' ')}`, notes };
}

// The findings the review page has as fixed or moot; none when that can't be told.
async function settledIn(dir) {
  try {
    const [{ findingsNow }, { default: adapter }] = await Promise.all([import('review-viewer/review-server.mjs'), import('./review-adapter.mjs')]);
    const { findings, broken } = await findingsNow(dir, { adapter });
    return new Set(broken.length ? [] : findings.filter((f) => f.does === 'done').map((f) => f.id));
  } catch {
    return new Set();
  }
}

export async function runCli(argv, options) {
  const args = argv.slice(2);
  let message;
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-m' || args[i] === '--message') message = args[++i];
    else rest.push(args[i]);
  }
  if (rest.length !== 1 || (message !== undefined && !message)) {
    console.error('Usage: node commit-records.mjs <folder> [-m "<message>"]');
    return 2;
  }
  try {
    const provenance = path.join(path.resolve(rest[0]), PROVENANCE);
    const decisions = fs.existsSync(provenance) && fs.readFileSync(provenance, 'utf8').includes('finding:');
    const result = commitRecords(rest[0], { ...(decisions ? { settled: await settledIn(rest[0]) } : {}), ...options, ...(message ? { message } : {}) });
    for (const note of result.notes) console.log(note);
    console.log(result.detail ? `${result.status} ${result.detail}` : result.status);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

// The real path, so it also runs when started through a link to the
// skill's folder.
const startedAs = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : '';
if (startedAs && import.meta.url === pathToFileURL(startedAs).href) {
  process.exitCode = await runCli(process.argv);
}
