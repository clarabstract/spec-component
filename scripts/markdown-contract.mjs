// Reads a script's or a skill's contract: a Markdown file of fixed
// sections, as references/script.md and references/skill.md lay out.
// The checker (check-markdown-contract.mjs) and the review page
// (review-model.mjs) both read it through this, so what one calls an
// item the other does too. No disk reads: callers hand over the text.
//
// Each table row and each list line in a section is one item, named by
// its first cell or by the backticked name that opens the line, and
// keyed `<section>.<name>`, such as `exit-codes.2`.

import { parseDocument } from 'yaml';
import { findSpecMarkers, withoutByteOrderMark } from 'spec-links';
import { lineAt, readMarkers } from './contract-checks.mjs';

export const MARKDOWN_KINDS = {
  script: {
    files: ['cli.draft.md', 'cli.md'],
    reference: 'script.md',
    sections: ['Usage', 'Arguments and options', 'Environment', 'Reads', 'Writes', 'Exit codes'],
    itemless: ['Usage'],
    callsOnly: [],
  },
  skill: {
    files: ['contract.draft.md', 'contract.md'],
    reference: 'skill.md',
    sections: ['Arguments', 'Outputs', 'Calls', 'Promises'],
    itemless: [],
    callsOnly: ['Calls'],
  },
};

/**
 * The Markdown contracts in a spec folder, as [{ kind, base }], a draft
 * shadowing its final: none, one, or (a mistake) one of each kind.
 * `exists(base)` says whether spec/ holds a file.
 */
export function findMarkdownContracts(exists) {
  return Object.entries(MARKDOWN_KINDS).flatMap(([kind, spec]) => {
    const base = spec.files.find((file) => exists(file));
    return base ? [{ kind, base }] : [];
  });
}

const slug = (heading) => heading.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** A table row's cells. An escaped pipe (`\|`) is part of its cell. */
const cellsOf = (line) =>
  line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));

/** Contract text without its @spec markers. */
export const withoutMarkers = (text) => text.replace(/[ \t]*@spec\([^()]*\)/g, '');

/**
 * Reads a contract of one kind. Returns { text, lines, title: { text,
 * line } | null, intro, sections, items, problems, claimedLines,
 * markersIn }:
 *   intro     the text between the title and the first section
 *   sections  [{ heading, key, known, line, start, end, notes }], `known`
 *             when the kind has such a section, `notes` its lines that
 *             belong to no item and no table
 *   items     [{ name, plain, section, line, end, markers, cells, text }],
 *             `name` the provenance key, `cells` a table row's values by
 *             column heading (null for a list line), `text` a list line's
 *             text after its name, without markers
 *   problems  [{ check, message, line }], what doesn't fit the layout
 */
export function parseMarkdownContract(source, kind) {
  const spec = MARKDOWN_KINDS[kind];
  const text = withoutByteOrderMark(source);
  const lines = text.split(/\r?\n/);
  const problems = [];
  const problem = (check, message, line) => problems.push({ check, message, line });

  // Where each line starts in the text, counting CRLF endings as they are.
  const offsets = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') offsets.push(i + 1);

  let title = null;
  const sections = [];
  let fence = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const h1 = /^# +(.+?)\s*$/.exec(line);
    if (h1 && title === null) title = { text: h1[1].replace(/`/g, ''), line: index + 1 };
    const h2 = /^## +(.+?)\s*$/.exec(line);
    if (h2) {
      sections.push({
        heading: h2[1], key: slug(h2[1]), known: spec.sections.includes(h2[1]),
        line: index + 1, start: index + 1, end: lines.length, notes: [],
      });
    }
  });
  sections.forEach((section, index) => {
    if (index + 1 < sections.length) section.end = sections[index + 1].line - 1;
  });
  const intro = title ? lines.slice(title.line, sections.length ? sections[0].line - 1 : lines.length).join('\n').trim() : '';

  if (!title) problem('Sections', 'the contract has no `# <name>` title', 1);

  // The sections the kind's reference lists, all present, in order.
  const headings = sections.map((section) => section.heading);
  for (const expected of spec.sections) {
    if (!headings.includes(expected)) problem('Sections', `section "## ${expected}" is missing`, 1);
  }
  for (const section of sections) {
    if (!section.known) problem('Sections', `"## ${section.heading}" isn't a section of a ${kind} contract`, section.line);
  }
  const order = headings.filter((heading) => spec.sections.includes(heading));
  if (order.join('\n') !== spec.sections.filter((heading) => headings.includes(heading)).join('\n')) {
    problem('Sections', `sections are out of order; they go ${spec.sections.join(', ')}`, 1);
  }

  /** Markers in lines [from, to) of the file, with file line numbers. */
  function markersIn(from, to) {
    const start = offsets[from];
    const body = text.slice(start, to < offsets.length ? offsets[to] : text.length);
    return readMarkers(body, findSpecMarkers).map((marker) => ({
      ...marker,
      line: lineAt(text, start + marker.start),
    }));
  }

  const items = [];
  const claimedLines = new Set();
  for (const section of sections) {
    if (!section.known || spec.itemless.includes(section.heading)) {
      section.notes = lines.slice(section.start, section.end);
      continue;
    }
    let content = 0;
    let header = true;
    let columns = [];
    for (let index = section.start; index < section.end; index += 1) {
      const line = lines[index];
      if (line.trim() === '') {
        section.notes.push('');
        continue;
      }
      content += 1;
      if (/^\s*\|/.test(line)) {
        // The header row and the separator row aren't items.
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) {
          header = false;
          continue;
        }
        const cells = cellsOf(line);
        if (header) {
          columns = cells;
          continue;
        }
        const plain = cells[0].replace(/`/g, '');
        items.push({
          name: `${section.key}.${plain}`, plain, section: section.heading, line: index + 1, end: index + 1,
          markers: markersIn(index, index + 1),
          cells: Object.fromEntries(columns.map((column, at) => [column, withoutMarkers(cells[at] ?? '').trim()])),
          text: '',
        });
        claimedLines.add(index);
        continue;
      }
      header = true;
      const listed = /^[-*] +`([^`]+)`\s*:/.exec(line);
      if (listed) {
        let last = index + 1;
        while (last < section.end && /^\s{2,}\S/.test(lines[last])) last += 1;
        items.push({
          name: `${section.key}.${listed[1]}`, plain: listed[1], section: section.heading, line: index + 1, end: last,
          markers: markersIn(index, last),
          cells: null,
          text: withoutMarkers([line.slice(listed[0].length), ...lines.slice(index + 1, last)].join('\n')).replace(/\s+/g, ' ').trim(),
        });
        for (let at = index; at < last; at += 1) claimedLines.add(at);
        index = last - 1;
        continue;
      }
      section.notes.push(line);
      if (/^None\.?$/.test(line.trim())) continue;
      if (/^[-*] /.test(line)) {
        problem('Items', 'a list line opens with its name in backticks and a colon: - `name`: ...', index + 1);
      }
    }
    if (content === 0) problem('Sections', `"## ${section.heading}" is empty; write "None" if it has nothing`, section.line);
  }

  // The provenance record, the ratings and the review page all find an item by its key.
  const seen = new Map();
  for (const item of items) {
    if (seen.has(item.name)) problem('Items', `${item.name} is listed twice, first on line ${seen.get(item.name)}`, item.line);
    else seen.set(item.name, item.line);
  }

  return { text, lines, title, intro, sections, items, problems, claimedLines, markersIn };
}

/** SKILL.md's frontmatter as { name, description }, or null without any. */
export function readSkillFrontmatter(source) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(withoutByteOrderMark(source));
  if (!front) return null;
  const data = parseDocument(front[1]).toJSON() ?? {};
  return { name: data.name ?? null, description: data.description == null ? null : String(data.description).trim() };
}
