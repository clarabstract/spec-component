#!/usr/bin/env node
// Commits the review records of a package or of a solution folder, and
// keeps a package's review working files out of git. This is the one copy:
// solution-planner, the orchestrator's threads and anyone else who commits
// review records run this script.
//
//   node commit-records.mjs <folder> [--kind package|plan] [-m "<message>"]
//
// --kind defaults to `plan` for a solution folder (one with
// spec/solution-spec.yaml or its .draft) and to `package` otherwise.
//
// The records are what a later run or a later reader needs and nothing can
// rebuild. Which files they are is set in one place, RECORD_FILES below:
// review/provenance.yaml (where each item came from), review/attention.json
// (the ratings a re-rating starts from), the reviewer's ticks file, and in
// a solution folder review/answers.yaml (the reviewer's verdicts on what is
// still on the page, which later stages wait for). Everything else in
// review/, and findings/, is working state: in a package, answers and
// questions that are applied and removed, the server's own files, a
// reviewer's findings list that each review run replaces. A package's
// .gitignore gets the lines that keep it out; a solution folder's comes
// from solution-planner's assets.
//
// A decision on a reviewer's finding can describe a weakness that is still
// there, so while the finding is open its entry is in a file git never gets,
// review/findings-provenance.yaml. Once the finding is fixed or moot, as the
// `findings` command has it, this moves the entry to the provenance record
// and commits it with the rest.
//
// It commits only the records (and the .gitignore lines it adds), whatever
// else is staged or changed, so it is safe to run while a contract or plan
// is under review. It prints one line:
//
//   COMMITTED <sha> <paths>   the records are in a new commit
//   UNCHANGED                 they were already committed as they are
//   NO-HISTORY <why>          they could not be committed; tell the person
//
// and, before it, a MOVED line for each decision moved, and an IGNORED
// line for each record the repository's ignore rules keep out. A
// repository that ignores spec/ keeps the contract or plan out on purpose,
// and the records stay out with it.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The record files, by kind of folder. To add a record file, add it here
// and nowhere else: the package's .gitignore lines are made from this list.
// TICKS is the reviewer's "cases reviewed" ticks, which review-viewer is
// moving out of answers.yaml into a file of their own; set its name here
// once that is fixed.
export const TICKS = 'review/ticks.yaml';
export const RECORD_FILES = {
  package: ['review/provenance.yaml', 'review/attention.json', TICKS],
  plan: ['review/provenance.yaml', 'review/attention.json', 'review/answers.yaml', TICKS],
};
export const RECORDS = RECORD_FILES.package;

// `review/*` and not `review/`, or the records could not be re-included.
const ignoreLinesFor = (records) => ['review/*', ...records.map((record) => `!${record}`), 'findings/'];
export const IGNORE_LINES = ignoreLinesFor(RECORDS);

export const KINDS = {
  package: {
    records: RECORD_FILES.package,
    ignoreLines: IGNORE_LINES,
    message: 'Record where the contract came from and its review ratings',
    what: 'contract',
  },
  // A solution folder's .gitignore comes from solution-planner's assets, so
  // no lines of its own are added.
  plan: {
    records: RECORD_FILES.plan,
    ignoreLines: null,
    message: "Record where the plan came from, its review ratings and the reviewer's answers",
    what: 'plan',
  },
};

// A solution folder has the plan's spec, approved or drafted.
export const kindOf = (folder) => (['spec/solution-spec.yaml', 'spec/solution-spec.draft.yaml']
  .some((file) => fs.existsSync(path.join(path.resolve(folder), file))) ? 'plan' : 'package');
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

// Adds the ignore lines the folder's .gitignore lacks, under the comment
// the first time and on their own after that (a record added to the list
// later only needs its `!` line). Returns whether it wrote anything.
function ensureIgnoreLines(dir, lines) {
  const file = path.join(dir, '.gitignore');
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const have = new Set(before.split(/\r?\n/).map((line) => line.trim()));
  const missing = lines.filter((line) => !have.has(line));
  if (!missing.length) return false;
  const gap = before === '' || before.endsWith('\n') ? '' : '\n';
  const block = have.has(IGNORE_COMMENT) ? missing : [...(before === '' ? [] : ['']), IGNORE_COMMENT, ...missing];
  fs.writeFileSync(file, `${before}${gap}${block.join('\n')}\n`);
  return true;
}

// Whether the folder's .gitignore has this script's block already.
const hasOwnBlock = (dir) => {
  const file = path.join(dir, '.gitignore');
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').split(/\r?\n/).some((line) => line.trim() === IGNORE_COMMENT);
};

const PROVENANCE = 'review/provenance.yaml';
export const OPEN_DECISIONS = 'review/findings-provenance.yaml';

// Moves the decisions on findings in `settled` (their ids) from the file of
// open ones to the provenance record, which git gets. As data: a comment in
// the open file stays behind. The record is written first, so a decision is
// never in neither file. Returns the keys moved.
function moveSettled(dir, settled) {
  const from = path.join(dir, OPEN_DECISIONS);
  if (!settled.size || !fs.existsSync(from)) return [];
  const { isMap, parseDocument, stringify } = createRequire(import.meta.url)('yaml');
  const read = (file) => {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const doc = parseDocument(text);
    if (doc.errors.length || (doc.contents && !isMap(doc.contents))) throw new Error(`${path.relative(dir, file).replace(/\\/g, '/')} can't be read as a mapping of entries. Nothing was moved or committed.`);
    return { text, doc, entries: doc.toJS() ?? {} };
  };
  const open = read(from);
  const keys = Object.keys(open.entries).filter((k) => k.startsWith('finding:') && settled.has(k.slice('finding:'.length)));
  if (!keys.length) return [];
  const to = path.join(dir, PROVENANCE);
  const record = read(to);
  const moved = Object.fromEntries(keys.map((k) => [k, open.entries[k]]));
  let text;
  if (record.doc.contents?.flow || keys.some((k) => k in record.entries)) {
    for (const k of keys) record.doc.set(k, record.doc.createNode(moved[k]));
    text = record.doc.toString({ lineWidth: 0 });
  } else text = `${record.text}${!record.text || record.text.endsWith('\n') ? '' : '\n'}${stringify(moved, { lineWidth: 0 })}`; // every other byte as it was
  fs.writeFileSync(to, text);
  for (const k of keys) open.doc.delete(k);
  if (open.doc.contents.items.length) fs.writeFileSync(from, open.doc.toString({ lineWidth: 0 }));
  else fs.rmSync(from);
  return keys;
}

// `settled`: the ids of the findings whose outcome is fixed or moot.
export function commitRecords(folder, options = {}) {
  const kind = options.kind ?? kindOf(folder);
  if (!KINDS[kind]) throw new Error(`Unknown kind ${kind}: use ${Object.keys(KINDS).join(' or ')}.`);
  const {
    message = KINDS[kind].message,
    records = KINDS[kind].records,
    ignoreLines = KINDS[kind].ignoreLines,
    settled = new Set(),
  } = options;
  const { what } = KINDS[kind];
  const dir = path.resolve(folder);
  const notes = [];
  if (!fs.existsSync(dir)) throw new Error(`No such folder: ${dir}`);
  if (git(dir, ['rev-parse', '--is-inside-work-tree']).code !== 0) {
    return { status: 'NO-HISTORY', detail: `${dir} is not in a git repository`, notes };
  }
  // A path inside spec/, so `spec/`, `spec/*` and `spec/**` all count,
  // whether or not the folder exists yet.
  if (ignored(dir, 'spec/contents')) {
    return { status: 'NO-HISTORY', detail: `this repository ignores spec/, so the ${what} and its review records are kept out of it`, notes };
  }
  const stopped = inProgress(dir);
  if (stopped) throw new Error(`A merge, rebase or cherry-pick is in progress in this repository (${stopped}). Finish or abort it, then run this again. Nothing was changed.`);
  for (const key of moveSettled(dir, settled)) notes.push(`MOVED ${key} to ${PROVENANCE} (it's fixed or moot)`);
  // A record that is gone from disk but still tracked counts: its deletion
  // is committed, so git doesn't keep answers that were applied and removed.
  const present = records.filter((record) => fs.existsSync(path.join(dir, record)) || tracked(dir, record));
  if (!present.length) return { status: 'UNCHANGED', detail: '(no review records written yet)', notes };

  // Never fold the person's uncommitted edits to the ignore file into this
  // commit. Where the block is this script's own, a record added to the
  // list since gets its line before anything is checked, or the block's
  // `review/*` would keep it out.
  const ignoreClean = !ignoreLines || must(dir, ['status', '--porcelain', '--', '.gitignore']).trim() === '';
  const ownBlock = Boolean(ignoreLines) && hasOwnBlock(dir);
  let wroteIgnore = ownBlock && ensureIgnoreLines(dir, ignoreLines);

  const kept = present.filter((record) => !ignored(dir, record));
  for (const record of present) {
    if (!kept.includes(record)) notes.push(`IGNORED ${record} (the repository's ignore rules keep it out)`);
  }
  if (!kept.length) {
    return { status: 'NO-HISTORY', detail: `this repository's ignore rules keep the review records out (review/ is ignored), though not the ${what}`, notes };
  }

  const paths = [...kept];
  // Leave the ignore file alone where the repository already has its own
  // rule for a record.
  if (ignoreLines && !ownBlock && kept.length === present.length) wroteIgnore = ensureIgnoreLines(dir, ignoreLines);
  if (wroteIgnore) {
    if (ignoreClean) paths.push('.gitignore');
    else notes.push('NOTE .gitignore had uncommitted changes, so the lines added to it are left for you to commit');
  }

  if (fs.existsSync(path.join(dir, OPEN_DECISIONS)) && (!ignored(dir, OPEN_DECISIONS) || tracked(dir, OPEN_DECISIONS))) notes.push(`NOTE git doesn't ignore ${OPEN_DECISIONS}, which may describe open weaknesses: ignore it, and don't commit it`);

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

// The findings the review page has as fixed or moot; none when that can't be told.
async function settledIn(dir) {
  try {
    const [{ findingsNow }, { default: adapter }] = await Promise.all([import('review-viewer/review-server.mjs'), import('./review-adapter.mjs')]);
    const { findings, broken } = await findingsNow(dir, { adapter });
    return new Set(broken.length ? [] : findings.filter((f) => f.finished).map((f) => f.id));
  } catch {
    return new Set();
  }
}

export async function runCli(argv, options) {
  const args = argv.slice(2);
  let message;
  let kind;
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-m' || args[i] === '--message') message = args[++i];
    else if (args[i] === '--kind') kind = args[++i];
    else if (args[i].startsWith('--kind=')) kind = args[i].slice('--kind='.length);
    else rest.push(args[i]);
  }
  if (rest.length !== 1 || (message !== undefined && !message) || (kind !== undefined && !KINDS[kind])) {
    console.error('Usage: node commit-records.mjs <folder> [--kind package|plan] [-m "<message>"]');
    return 2;
  }
  try {
    kind ??= kindOf(rest[0]);
    // Decisions on findings are a package's.
    const decisions = kind === 'package' && fs.existsSync(path.join(path.resolve(rest[0]), OPEN_DECISIONS));
    const result = commitRecords(rest[0], { kind, ...(decisions ? { settled: await settledIn(rest[0]) } : {}), ...options, ...(message ? { message } : {}) });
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
