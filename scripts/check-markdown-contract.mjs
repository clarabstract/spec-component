#!/usr/bin/env node
// Checks a script's or a skill's contract: a Markdown file of fixed
// sections, against references/script.md or references/skill.md.
//
// Usage:
//   node check-markdown-contract.mjs <spec folder> [--modify]
//
// The kind follows from the file: spec/cli.md is a script's contract,
// spec/contract.md a skill's; a draft is checked in place of its
// final. The component is checked against every slice in
// spec/plan/<solution>/.
//
// Each table row and each list line in a section is one item, named by
// its first cell or by the backticked name that opens the line, and
// keyed `<section>.<name>` in the provenance record, such as
// `exit-codes.2` or `promises.confirms-title`. Every item carries a
// @spec marker. A name starting `contracts.` names a service operation
// and must resolve in spec/contracts/.
//
// Checks: Format link, Sections, Items, References, Coverage, Nothing
// extra, Slices, Findings, Width, Provenance, and for a skill, Skill
// (SKILL.md's frontmatter has the contract's name and a description)
// and Outputs (each output links to a format reference at a tag).
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise.

import fs from 'node:fs';
import path from 'node:path';
import { startChecks } from './contract-checks.mjs';
import { MARKDOWN_KINDS, findMarkdownContracts, parseMarkdownContract, readSkillFrontmatter } from './markdown-contract.mjs';

const checks = startChecks('check-markdown-contract');
const { specDir, packageRoot, label, error, extra, usage, folders, resolver } = checks;

const found = findMarkdownContracts((base) => fs.existsSync(path.join(specDir, base)));
if (found.length > 1) usage('spec/ holds both cli.md and contract.md; a component has one kind');
if (!found.length) usage(`${folders[0]} holds no cli.md or contract.md, nor a draft of one`);

const { kind } = found[0];
const contract = path.join(specDir, found[0].base);
const spec = MARKDOWN_KINDS[kind];
const file = label(contract);
const { text, lines, title, items, problems, claimedLines, markersIn } = parseMarkdownContract(fs.readFileSync(contract, 'utf8'), kind);
for (const { check, message, line } of problems) error(check, message, file, line);

// ---------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------

checks.checkFindings();
const required = checks.readSlices();
checks.checkFormatLink(text, file, spec.reference);

const exempt = (line) => {
  const content = line.trim().replace(/^[-*]\s*/, '');
  return /^\s*\|/.test(line) || /https?:\/\//.test(line) || /^@spec\([^()]*\)$/.test(content) || !/\s/.test(content);
};
checks.checkWidth(text, file, exempt);

// Markers outside any item.
lines.forEach((line, index) => {
  if (claimedLines.has(index)) return;
  for (const marker of markersIn(index, index + 1)) {
    error('References', `@spec(${marker.reference}) isn't on an item`, file, marker.line);
  }
});

for (const item of items) {
  if (!item.markers.length) extra(`${item.name} serves no requirement`, file, item.line);
  const isCall = item.plain.startsWith('contracts.');
  if (spec.callsOnly.includes(item.section) && !isCall) {
    error('Items', `${item.name}: a call is named by its operation, contracts.<callee>.<file>.<type>.<field>`, file, item.line);
  }
  if (isCall) {
    const target = resolver.resolve(item.plain, { file: contract, line: item.line, column: 1 });
    if (!target.ok) error('References', `${item.plain} doesn't resolve: ${target.message}`, file, item.line);
  }
  if (kind === 'skill' && item.section === 'Outputs') {
    const body = lines.slice(item.line - 1, item.end).join(" ");
    if (!/https:\/\/github\.com\/\S+\/blob\/v\d+(\.\d+)*\/\S+\.md/.test(body)) {
      error('Outputs', `${item.name} doesn't link to a format reference at a tag`, file, item.line);
    }
  }
}

checks.checkMarkers(items, required, contract, 'item');
checks.checkProvenance(items, required, contract, 'item');

if (kind === 'skill') {
  const skillFile = ['SKILL.md'].map((base) => path.join(packageRoot, base)).find((f) => fs.existsSync(f));
  if (!skillFile) {
    error('Skill', 'SKILL.md is missing; its frontmatter holds the name and description', 'SKILL.md', 1);
  } else {
    let data = null;
    let broken = null;
    try {
      data = readSkillFrontmatter(fs.readFileSync(skillFile, 'utf8'));
    } catch (e) {
      broken = String(e.message).split('\n')[0];
    }
    if (broken) error('Skill', `SKILL.md's frontmatter isn't valid YAML: ${broken}`, 'SKILL.md', 1);
    else if (!data) error('Skill', 'SKILL.md has no frontmatter', 'SKILL.md', 1);
    else {
      if (title && data.name !== title.text) {
        error('Skill', `SKILL.md's name is ${data.name}, but the contract's title is ${title.text}`, 'SKILL.md', 2);
      }
      if (!data.description) {
        error('Skill', 'SKILL.md has no description', 'SKILL.md', 2);
      }
    }
  }
}

checks.finish(contract);
