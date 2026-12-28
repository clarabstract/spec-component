#!/usr/bin/env node
// Puts the rule "behaviour changes go through spec-component first" in a
// component's CLAUDE.md, where a session asked to just add a feature reads
// it. Run once the component has an approved contract. Safe to run again:
// it replaces its own block and leaves the rest of the file alone.
//
//   node change-rule.mjs <package>
//
// It commits nothing, and prints WRITTEN or UNCHANGED.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const START = '<!-- spec-component change rule: start -->';
const END = '<!-- spec-component change rule: end -->';

export const RULE = `${START}
## Behaviour changes go through spec-component first

\`spec/\` holds this component's contract: what its callers can rely on.
Before writing code for a new feature, or for any change a caller could
notice (behaviour, options, defaults, limits, outputs, errors), run the
[spec-component](https://github.com/clarabstract/spec-component) skill
on this folder and follow "Changing a contract" in its SKILL.md. That
holds for small changes too, and when the person asks for the feature
directly without mentioning the spec. If you were started to build an
approved contract, stop and say the contract has to change first.

- Build only once the person has approved the changed contract, and
  build what it says.
- No contract change is needed to build what an approved contract
  already says, to fix code that doesn't do what it says, or for work no
  caller could notice, such as a refactor or tests. If you can't tell,
  treat it as a behaviour change.
- If the code already does something the contract doesn't say, tell the
  person. Don't quietly change either one to match.
- Commit by naming the files, never with \`git commit -a\` or
  \`git add -A\`, and never a file in \`review/\`: those can describe
  weaknesses that are still open. Only that skill's
  \`commit-records.mjs\` commits them.
${END}
`;

export function addChangeRule(folder) {
  const dir = path.resolve(folder);
  if (!fs.existsSync(path.join(dir, 'spec'))) throw new Error(`${dir} has no spec/ folder, so it has no contract to change first.`);
  const file = path.join(dir, 'CLAUDE.md');
  const exists = fs.existsSync(file);
  // CLAUDE.md is read and AGENTS.md may not be, so a new one brings in the
  // instructions the package already has.
  const raw = exists ? fs.readFileSync(file, 'utf8')
    : fs.existsSync(path.join(dir, 'AGENTS.md')) ? '@AGENTS.md\n' : '';
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const before = raw.replace(/\r\n/g, '\n');
  const start = before.indexOf(START);
  const end = before.indexOf(END);
  if ((start < 0) !== (end < 0) || end < start) throw new Error(`${file} has only part of the rule's block. Put its start and end comments right, or remove both.`);
  let after;
  if (start >= 0) {
    after = before.slice(0, start) + RULE.trimEnd() + before.slice(end + END.length);
  } else {
    const head = before.trimEnd();
    after = head ? `${head}\n\n${RULE}` : RULE;
  }
  if (exists && after === before) return 'UNCHANGED';
  fs.writeFileSync(file, after.replace(/\n/g, eol));
  return 'WRITTEN';
}

// The real path, so it also runs when started through a link to the
// skill's folder.
const startedAs = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : '';
if (startedAs && import.meta.url === pathToFileURL(startedAs).href) {
  if (process.argv.length !== 3) {
    console.error('Usage: node change-rule.mjs <package>');
    process.exitCode = 2;
  } else {
    try {
      console.log(addChangeRule(process.argv[2]));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
