#!/usr/bin/env node
// Commits the review records of a package or of a solution folder, and
// keeps a package's review working files out of git. This is the one copy:
// solution-planner, the orchestrator's threads and anyone else who commits
// review records run this script.
//
//   node commit-records.mjs <folder> [--kind package|plan] [-m "<message>"]
//                           [--show-verdicts | --with-text]
//
// --kind defaults to `plan` for a solution folder (one with
// spec/solution-spec.yaml or its .draft) and to `package` otherwise.
//
// The records are what a later run or a later reader needs and nothing can
// rebuild. Which files they are is set in one place, RECORD_FILES below:
// review/provenance.yaml (where each item came from), review/attention.json
// (the ratings a re-rating starts from), the reviewer's ticks file, in
// a solution folder review/answers.yaml (the reviewer's verdicts on what is
// still on the page, which later stages wait for), and in a package
// review/verdicts.yaml (the same verdicts, which are taken out of its
// answers file once they're applied). Everything else in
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
// A package's verdicts are copied here, from review/answers.yaml to
// review/verdicts.yaml: the last one on each item, kept after it is applied
// and removed. What was written with one, by the person or as its outcome,
// can describe a weakness that is still open, on whatever item it stands, and
// this can't tell. So it is committed in two steps:
//
//   --show-verdicts   writes review/verdicts.yaml and prints it, and commits
//                     nothing, so that someone can read what would go in
//   --with-text       commits the words that were shown, as they were shown
//
// Without them only bare verdicts go in. A HELD line names each entry held
// back, and says why: written words not shown yet, or with no outcome, or
// while any finding is open or can't be told (no review/findings.yaml counts
// as that); and any verdict on a finding that isn't fixed or moot, on the
// findings as a list, or on an item such a finding is about.
//
// It commits only the records (and the .gitignore lines it adds), whatever
// else is staged or changed, so it is safe to run while a contract or plan
// is under review. It prints one line:
//
//   COMMITTED <sha> <paths>   the records are in a new commit
//   UNCHANGED                 they were already committed as they are
//   SHOWN review/verdicts.yaml  nothing is committed (--show-verdicts)
//   NO-HISTORY <why>          they could not be committed; tell the person
//
// and, before it, a MOVED line for each decision moved, a HELD line for
// each verdict held back, and an IGNORED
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
// TICKS is the reviewer's "cases reviewed" ticks, which review-viewer
// (v0.21.0 on) keeps in a file of their own, written only by its server.
export const TICKS = 'review/ticks.yaml';
export const VERDICTS = 'review/verdicts.yaml';
export const RECORD_FILES = {
  package: ['review/provenance.yaml', 'review/attention.json', VERDICTS, TICKS],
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
    message: "Record where the contract came from, its review ratings and the reviewer's verdicts",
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

const ANSWERS = 'review/answers.yaml';
const ADDRESS = ['note', 'on', 'at', 'finding'];
// what the reviewer said, and what became of it; without the rest an entry is no verdict
const SAID = ['verdict', 'answer', 'comment', 'decision'];
const KEPT = [...SAID, 'verdict-of', 'verdict-at', 'outcome', 'status'];
const VERDICTS_HEADER = "# The reviewer's last verdict on each item, kept by commit-records.mjs from\n# review/answers.yaml, where they are taken out once they're applied.\n";

// Words, the person's or an outcome's, can say anything; a bare verdict can't.
const WORDS = ['comment', 'answer', 'decision', 'outcome'];

// Copies the verdicts in the answers file to the record of them. `settled`:
// the ids of the findings that are fixed or moot. `open`: the others, as
// [{ id, breaks }], or null when they can't be told. `show`: words nobody has
// read yet are written too. `withText`: words the last such run wrote may be
// committed. Returns what is held back, as [name, why], and whether the file
// may be committed.
function keepVerdicts(dir, { settled, open, show, withText }) {
  const file = path.join(dir, VERDICTS);
  const { parse, stringify } = createRequire(import.meta.url)('yaml');
  const read = (text, name, key) => {
    let list;
    try {
      list = parse(text)?.[key];
    } catch {
      // said below
    }
    if (!Array.isArray(list)) throw new Error(`${name} can't be read as a list of ${key}. Nothing was committed.`);
    return list.filter((e) => e && typeof e === 'object');
  };
  const onDisk = (name, key) => (fs.existsSync(path.join(dir, name)) ? read(fs.readFileSync(path.join(dir, name), 'utf8'), name, key) : []);
  const nameOf = (e) => {
    const field = ADDRESS.find((k) => e[k] != null);
    return field ? `${field}: ${e[field]}` : null;
  };
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const about = (x, y) => x === y || x.startsWith(`${y}.`) || y.startsWith(`${x}.`);
  const worded = (e) => WORDS.some((k) => e[k] != null);
  const heldBack = (e) => {
    if (e.finding != null && !settled.has(String(e.finding))) return "the finding isn't fixed or moot";
    if (e.at === 'findings') return 'it is on the findings as a list';
    if (e.finding == null && open?.some((f) => f.breaks != null && about(String(f.breaks), String(e.note ?? e.on ?? e.at)))) return 'an open finding is about this';
    if (!worded(e)) return null;
    if (!open) return "it can't be told whether a finding is open, and the words may describe one";
    if (open.length) return 'a finding is open, and the words may describe it';
    return e.outcome == null ? 'it has no outcome yet, so what it describes may still be so' : null;
  };
  const UNREAD = `nobody has read the words yet: run --show-verdicts, read them, then --with-text`;

  const answers = onDisk(ANSWERS, 'answers');
  const inAnswers = new Set(answers.map(nameOf));
  const before = onDisk(VERDICTS, 'verdicts');
  const head = git(dir, ['show', `HEAD:./${VERDICTS}`]);
  const committed = new Map((head.code === 0 ? read(head.out, `${VERDICTS} as committed`, 'verdicts') : []).map((e) => [nameOf(e), e]));
  const isUnread = (e) => worded(e) && !same(committed.get(nameOf(e)), e);
  const shown = new Map(before.filter(isUnread).map((e) => [nameOf(e), e]));
  // what was shown and is still in the answers is taken from there again, by the same rules
  const kept = new Map(before.filter((e) => !(isUnread(e) && inAnswers.has(nameOf(e)))).map((e) => [nameOf(e), e]));
  for (const [name, e] of committed) if (shown.has(name) && !kept.has(name)) kept.set(name, e);
  const held = new Map();
  for (const e of answers) {
    const name = nameOf(e);
    if (!name || !SAID.some((k) => e[k] != null)) continue;
    const entry = Object.fromEntries([...ADDRESS, ...KEPT].filter((k) => e[k] != null).map((k) => [k, e[k]]));
    const why = heldBack(entry) ?? (isUnread(entry) && !show && !(withText && same(shown.get(name), entry)) ? UNREAD : null);
    if (why) held.set(name, why);
    else kept.set(name, entry);
  }
  // shown, and no longer in the answers: the file is the only place that has it, so the file waits
  let commits = true;
  for (const [name, e] of kept) {
    if (!isUnread(e)) continue;
    const why = heldBack(e) ?? (withText || show ? null : UNREAD);
    if (!why) continue;
    held.set(name, why);
    commits = false;
  }
  if (!same([...kept.values()], before)) fs.writeFileSync(file, VERDICTS_HEADER + stringify({ verdicts: [...kept.values()] }, { lineWidth: 0 }));
  return { held: [...held], commits };
}

// `settled`: the ids of the findings whose outcome is fixed or moot.
// `open`: the package's other findings, as [{ id, breaks }]; left out, it is
// not known whether there are any. `show` and `withText`: see keepVerdicts.
export function commitRecords(folder, options = {}) {
  const kind = options.kind ?? kindOf(folder);
  if (!KINDS[kind]) throw new Error(`Unknown kind ${kind}: use ${Object.keys(KINDS).join(' or ')}.`);
  const {
    message = KINDS[kind].message,
    records = KINDS[kind].records,
    ignoreLines = KINDS[kind].ignoreLines,
    settled = new Set(),
    open = null,
    show = false,
    withText = false,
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
  const verdicts = kind === 'package' ? keepVerdicts(dir, { settled, open, show, withText }) : { held: [], commits: true };
  for (const [name, why] of verdicts.held) notes.push(`HELD ${name} (${why})`);
  if (show) return { status: 'SHOWN', detail: fs.existsSync(path.join(dir, VERDICTS)) ? fs.readFileSync(path.join(dir, VERDICTS), 'utf8') : '', notes };
  for (const key of moveSettled(dir, settled)) notes.push(`MOVED ${key} to ${PROVENANCE} (it's fixed or moot)`);
  // A record that is gone from disk but still tracked counts: its deletion
  // is committed, so git doesn't keep answers that were applied and removed.
  const present = records.filter((record) => (record !== VERDICTS || verdicts.commits) && (fs.existsSync(path.join(dir, record)) || tracked(dir, record)));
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

// The findings as the review page has them: those fixed or moot, and the
// open ones. Empty when that can't be told, so that
// nothing counts as settled and commitRecords takes the open ones as unknown.
async function findingsIn(dir) {
  try {
    const [{ findingsNow }, { default: adapter }] = await Promise.all([import('review-viewer/review-server.mjs'), import('./review-adapter.mjs')]);
    const { findings, broken } = await findingsNow(dir, { adapter });
    if (broken.length) return {};
    const { model } = adapter.load(path.resolve(dir));
    const settled = new Set(findings.filter((f) => f.finished && !f.logged).map((f) => f.id));
    const open = model.findings.findings.filter((f) => !settled.has(f.id)).map(({ id, breaks }) => ({ id, breaks }));
    return { settled, open };
  } catch {
    return {};
  }
}

export async function runCli(argv, options) {
  const args = argv.slice(2);
  let message;
  let kind;
  const rest = [];
  let show = false;
  let withText = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-m' || args[i] === '--message') message = args[++i];
    else if (args[i] === '--kind') kind = args[++i];
    else if (args[i].startsWith('--kind=')) kind = args[i].slice('--kind='.length);
    else if (args[i] === '--show-verdicts') show = true;
    else if (args[i] === '--with-text') withText = true;
    else rest.push(args[i]);
  }
  if (rest.length !== 1 || rest[0].startsWith('--') || (show && withText) || (message !== undefined && !message) || (kind !== undefined && !KINDS[kind])) {
    console.error('Usage: node commit-records.mjs <folder> [--kind package|plan] [-m "<message>"] [--show-verdicts | --with-text]');
    return 2;
  }
  try {
    kind ??= kindOf(rest[0]);
    if (kind !== 'package' && (show || withText)) throw new Error("Only a package keeps verdicts of its own; a solution folder's answers file is a record as it is.");
    // Decisions on findings are a package's.
    const decisions = kind === 'package' && fs.existsSync(path.join(path.resolve(rest[0]), 'review/findings.yaml'));
    const result = commitRecords(rest[0], { kind, show, withText, ...(decisions ? await findingsIn(rest[0]) : {}), ...options, ...(message ? { message } : {}) });
    for (const note of result.notes) console.log(note);
    if (result.status === 'SHOWN') {
      console.log(result.detail.trimEnd());
      console.log(`SHOWN ${VERDICTS} (nothing was committed)`);
      return 0;
    }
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
