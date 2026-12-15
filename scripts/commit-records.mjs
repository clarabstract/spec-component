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
// It commits only the records (and the .gitignore lines it adds), whatever
// else is staged or changed, so it is safe to run while a contract is
// under review. It prints one line:
//
//   COMMITTED <sha> <paths>   the records are in a new commit
//   UNCHANGED                 they were already committed as they are
//   NO-HISTORY <why>          they could not be committed; tell the person
//
// and, before it, an IGNORED line for each record the repository's ignore
// rules keep out. A repository that ignores spec/ keeps the contract out
// on purpose, and the records stay out with it.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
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

function git(dir, args) {
  try {
    const out = execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (error) {
    if (typeof error.status !== 'number') throw error;
    return { code: error.status, out: String(error.stdout ?? ''), err: String(error.stderr ?? '') };
  }
}

function must(dir, args) {
  const result = git(dir, args);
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

export function commitRecords(folder, {
  message = 'Record where the contract came from and its review ratings',
  records = RECORDS,
  ignoreLines = IGNORE_LINES,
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
  must(dir, ['add', '-A', '-f', '--', ...paths]);
  if (git(dir, ['diff', '--cached', '--quiet', '--', ...paths]).code === 0) {
    return { status: 'UNCHANGED', notes };
  }
  must(dir, ['commit', '-q', '-m', message, '--only', '--', ...paths]);
  const sha = must(dir, ['rev-parse', '--short', 'HEAD']).trim();
  return { status: 'COMMITTED', detail: `${sha} ${paths.join(' ')}`, notes };
}

export function runCli(argv, options) {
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
    const result = commitRecords(rest[0], { ...options, ...(message ? { message } : {}) });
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
  process.exitCode = runCli(process.argv);
}
