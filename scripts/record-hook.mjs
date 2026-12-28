// The pre-commit hook that refuses a commit of a package's review records by
// anything but commit-records.mjs, which puts it in the clone.
//
// The hook itself only looks whether one of those files, of a package it was
// put in for, is new or changed in the commit. If so it runs this file:
//
//   node record-hook.mjs <the hook> <file>...    from the top of the working tree
//
// Exit 0 lets the commit through, exit 1 refuses it with the reason, and exit
// 2 is a usage error. A file goes through when a commit on a branch or a tag
// has its exact content. So it does while a merge, cherry-pick, revert or
// rebase is being finished, when each of its entries is as one of the two
// sides has it: git may have joined them.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { entriesOf, tidy } from './commit-records.mjs';

const MARK = "# spec-component: a package's review records are committed by commit-records.mjs";
/** Tells the hook that commit-records.mjs makes the commit. */
export const OURS = { SPEC_COMPONENT_COMMIT_RECORDS: '1' };
const COMMITTER = path.join(import.meta.dirname, 'commit-records.mjs');

const PACKAGE = '# package: ';
const slashed = (p) => p.replace(/\\/g, '/');
const quoted = (s) => `'${s.replace(/'/g, "'\\''")}'`;
// `packages`: their folders, from the top of the repository, each '' or with a slash at its end.
const hookText = (packages, records) => `#!/bin/sh
${MARK}
# To take it out, delete this file. The next run of that script in one of these puts it back.
${packages.map((p) => `${PACKAGE}${p}`).join('\n')}
[ "$SPEC_COMPONENT_COMMIT_RECORDS" = 1 ] && exit 0
set -- ${packages.flatMap((p) => records.map((r) => quoted(`:(top,literal)${p}${r}`))).join(' ')}
git diff --cached --no-relative --no-renames --quiet --diff-filter=AMT -- "$@" && exit 0
check=${quoted(slashed(import.meta.filename))}
node=${quoted(slashed(process.execPath))}
[ -x "$node" ] || node=node
[ -f "$check" ] && command -v "$node" >/dev/null 2>&1 && exec "$node" "$check" "$0" "$@"
echo "Not committed. It has review records in it, and the script that checks them can't be run: $check" >&2
echo "Commit your other files by naming them. This hook is $0" >&2
exit 1
`;

/**
 * Puts the hook in this clone, all its worktrees included, for the package in
 * `prefix` and those it was there for already. A repository with hooks of its
 * own keeps them as they are. Returns why it has no hook, or null.
 */
export function putHook({ file, prefix, records, ownPath }) {
  if (ownPath) return 'core.hooksPath is set';
  try {
    const had = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (had !== null && !had.includes(MARK)) return 'there is a pre-commit hook already';
    const before = (had ?? '').split('\n').filter((l) => l.startsWith(PACKAGE)).map((l) => l.slice(PACKAGE.length));
    const text = hookText([...new Set([...before, prefix])], records);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (had !== text) fs.writeFileSync(file, text);
    fs.chmodSync(file, 0o755);
    return null;
  } catch (error) {
    return `it couldn't be written (${error.code ?? error.message})`;
  }
}

const git = (...args) => {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout : null;
};

// What is being finished, with the commits whose entries may be in it, or null.
function finishing() {
  const at = (ref) => git('rev-parse', '-q', '--verify', ref)?.trim();
  const merged = git('rev-parse', '--git-path', 'MERGE_HEAD').trim();
  if (fs.existsSync(merged)) return { what: 'merge', sides: ['HEAD', ...fs.readFileSync(merged, 'utf8').split('\n').filter(Boolean)] };
  for (const [ref, what, side] of [['CHERRY_PICK_HEAD', 'cherry-pick', 'CHERRY_PICK_HEAD'], ['REVERT_HEAD', 'revert', 'REVERT_HEAD^']]) {
    if (at(ref)) return { what, sides: ['HEAD', side] };
  }
  // git keeps REBASE_HEAD after the rebase, and `git am` has a rebase-apply folder too
  const rebasing = ['rebase-merge', 'rebase-apply/rebasing'].some((p) => fs.existsSync(git('rev-parse', '--git-path', p).trim()));
  if (rebasing && at('REBASE_HEAD')) return { what: 'rebase', sides: ['HEAD', 'REBASE_HEAD'] };
  return null;
}

// Whether a commit on a branch, here or remote, or on a tag has this exact file. Not one that
// was undone, that a stash made or that some tool keeps: nobody chose to have its words in git.
const inSomeCommit = (file) => {
  const blob = git('rev-parse', `:${file}`)?.trim();
  return Boolean(blob && git('log', '--branches', '--tags', '--remotes', '-m', '-1', '--format=%h', `--find-object=${blob}`)?.trim());
};

// The entries of a staged file that no side has, by name.
function onNeitherSide(file, sides) {
  const have = new Set();
  const key = (name, value) => JSON.stringify([name.replace(/^entry \d+, /, ''), value]);
  const all = (text) => {
    const { entries, said } = entriesOf(file, text);
    return [...[...entries].map(([name, value]) => [name, key(name, value)]), ...said.map((s) => ['a comment', key('a comment', s)])];
  };
  for (const side of sides) {
    const text = git('show', `${side}:${file}`);
    if (text !== null) for (const [, k] of all(text)) have.add(k);
  }
  const staged = git('show', `:${file}`);
  if (file.endsWith('.json') && !tidy(staged)) throw new Error('it holds something twice, such as a key, or something that is lost when it is read');
  return [...new Set(all(staged).filter(([, k]) => !have.has(k)).map(([name]) => name))];
}

function main([hook, ...specs]) {
  if (!specs.length) {
    console.error('The pre-commit hook that commit-records.mjs puts in a clone runs this.');
    return 2;
  }
  const files = git('diff', '--cached', '--no-relative', '--no-renames', '--name-only', '-z', '--diff-filter=AMT', '--', ...specs).split('\0').filter(Boolean);
  const now = finishing();
  const refused = [];
  for (const file of files) {
    if (inSomeCommit(file)) continue;
    if (!now) { refused.push([file, null]); continue; }
    try {
      const names = onNeitherSide(file, now.sides);
      if (names.length) refused.push([file, names.join(', ')]);
    } catch (error) {
      refused.push([file, error.message]);
    }
  }
  if (!refused.length) return 0;
  const top = git('rev-parse', '--show-toplevel').trim();
  const committer = `node "${slashed(COMMITTER)}"`;
  const packages = [...new Set(refused.map(([file]) => file.replace(/\/?review\/[^/]+$/, '')))].map((p) => path.posix.join(top, p));
  const script = packages.map((p) => `  ${committer} "${p}"`).join('\n');
  const list = refused.map(([file, why]) => `  ${file}${why ? `: ${why}` : ''}`).join('\n');
  console.error(now
    ? `Not committed. To finish a ${now.what}, each entry of a review record has to be as one of the two sides has it. These aren't:
${list}

Put them back as one side has them, git add the file, and finish the ${now.what}:
${now.sides.map((side) => `  git show "${side}:${refused[0][0]}"`).join('\n')}
What you want to add to them goes in afterwards, with the script that holds back what mustn't go in:
${script}`
    : `Not committed. These review records can describe a weakness that is still open:
${list}

Commit your other files by naming them. A new one needs git add first:
  git commit -m <message> -- <files>
Commit the records with the script that holds back what mustn't go in:
${script}`);
  console.error(`This check is ${slashed(path.resolve(hook))}`);
  return 1;
}

const startedAs = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : '';
if (startedAs === import.meta.filename) process.exitCode = main(process.argv.slice(2));
