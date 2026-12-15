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

const isSeparator = (line) => /^\s*\|[\s:|-]*-[\s:|-]*\|\s*$/.test(line);
const isFence = (line) => /^\s*(```|~~~)/.test(line);

/** The line after the fenced block that opens at `from`. */
function fenceEnd(lines, from, end) {
  for (let at = from + 1; at < end; at += 1) if (isFence(lines[at])) return at + 1;
  return end;
}

// The columns a table needs for the checks to mean anything, by kind and section.
const COLUMNS = {
  script: { 'Arguments and options': ['Required', 'Default'], Environment: ['Required'] },
  skill: { Arguments: ['Required'] },
};
const KNOWN_COLUMNS = ['Name', 'Variable', 'Code', 'Required', 'Default', 'Meaning', 'Serves'];
/** A column's heading, however its letters are cased. */
const columnName = (text) => KNOWN_COLUMNS.find((name) => name.toLowerCase() === text.replace(/[`*]/g, '').toLowerCase()) ?? text;

/**
 * A list item from the line that names it: the lines indented under it,
 * blank ones between them included. Its text has a paragraph per paragraph
 * and per line of a list inside it; its fenced code is kept apart, as written.
 */
function readListItem(lines, from, end, skip) {
  const paragraphs = [[lines[from].slice(skip)]];
  const code = [];
  let last = from + 1;
  for (let at = from + 1; at < end; at += 1) {
    const line = lines[at];
    if (line.trim() === '') {
      paragraphs.push([]);
      continue;
    }
    if (!/^\s{2,}\S/.test(line)) break;
    if (isFence(line)) {
      const close = fenceEnd(lines, at, end);
      const indent = /^\s*/.exec(line)[0].length;
      code.push(lines.slice(at + 1, isFence(lines[close - 1]) && close - 1 > at ? close - 1 : close).map((l) => l.slice(Math.min(indent, /^\s*/.exec(l)[0].length))).join('\n'));
      at = close - 1;
      last = close;
      paragraphs.push([]);
      continue;
    }
    const sub = /^\s+([-*]|\d+\.) +(.*)$/.exec(line);
    if (sub) paragraphs.push([`\u2022 ${sub[2]}`]);
    else paragraphs.at(-1).push(line);
    last = at + 1;
  }
  const text = paragraphs.map((p) => withoutMarkers(p.join('\n')).replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');
  return { last, text, code: code.length ? code.join('\n\n') : null };
}

/** Contract text without its @spec markers. */
export const withoutMarkers = (text) => text.replace(/[ \t]*@spec\([^()]*\)/g, '');

/**
 * Reads a contract of one kind. Returns { text, lines, title: { text,
 * line } | null, intro, sections, items, problems, claimedLines,
 * markersIn }:
 *   intro     the text between the title and the first section
 *   sections  [{ heading, key, known, line, start, end, notes }], `known`
 *             when the kind has such a section, `notes` its lines that
 *             belong to no item, `notesAfter` those below its first item
 *   items     [{ name, plain, section, line, end, markers, cells, text, code }],
 *             `name` the provenance key, `cells` a table row's values by
 *             column heading (null for a list line), `text` a list line's
 *             text after its name, without markers, `code` the fenced code in it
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
        line: index + 1, start: index + 1, end: lines.length, notes: [], notesAfter: [],
      });
    }
  });
  sections.forEach((section, index) => {
    if (index + 1 < sections.length) section.end = sections[index + 1].line - 1;
  });
  const intro = title ? lines.slice(title.line, sections.length ? sections[0].line - 1 : lines.length).join('\n').trim() : '';

  // A section's key is its address on the review page.
  const keys = new Set();
  for (const section of sections) {
    if (!keys.has(section.key)) {
      keys.add(section.key);
      continue;
    }
    problem('Sections', `there are two "## ${section.heading}" sections`, section.line);
    let n = 2;
    while (keys.has(`${section.key}-${n}`)) n += 1;
    section.key = `${section.key}-${n}`;
    keys.add(section.key);
  }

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
    let columns = null; // the headings of the table being read, null outside one
    const note = (line) => (items.some((item) => item.section === section.heading) ? section.notesAfter : section.notes).push(line);
    for (let index = section.start; index < section.end; index += 1) {
      const line = lines[index];
      const isRow = /^\s*\|/.test(line);
      if (!isRow) columns = null; // anything else, a blank line too, ends a table
      if (line.trim() === '') {
        note('');
        continue;
      }
      content += 1;
      if (isFence(line)) {
        const last = fenceEnd(lines, index, section.end);
        for (; index < last; index += 1) note(lines[index]);
        index -= 1;
        continue;
      }
      if (isRow) {
        if (!columns) {
          // A table is a heading row with a separator row under it.
          if (index + 1 < section.end && isSeparator(lines[index + 1]) && !isSeparator(line)) {
            columns = cellsOf(line).map(columnName);
            for (const needed of COLUMNS[kind][section.heading] ?? []) {
              if (!columns.includes(needed)) problem('Sections', `the "${section.heading}" table has no ${needed} column`, index + 1);
            }
            index += 1;
            continue;
          }
          problem('Items', 'a table row under no heading row and | --- | row, so it names no item', index + 1);
          note(line);
          continue;
        }
        const cells = cellsOf(line);
        const plain = cells[0].replace(/`/g, '');
        claimedLines.add(index);
        if (!plain) problem('Items', 'a table row opens with its name, and this one is empty', index + 1);
        if (cells.length > columns.length) problem('Items', `this row has ${cells.length} cells and its table ${columns.length} columns; a | inside a cell is written \\|`, index + 1);
        items.push({
          name: `${section.key}.${plain}`, plain, section: section.heading, line: index + 1, end: index + 1,
          markers: markersIn(index, index + 1),
          cells: Object.fromEntries(Array.from({ length: Math.max(columns.length, cells.length) }, (_, at) => [columns[at] ?? `Cell ${at + 1}`, withoutMarkers(cells[at] ?? '').trim()])),
          text: '',
          code: null,
        });
        continue;
      }
      const listed = /^[-*] +`([^`]+)`\s*:/.exec(line);
      if (listed) {
        const { last, text: said, code } = readListItem(lines, index, section.end, listed[0].length);
        items.push({
          name: `${section.key}.${listed[1]}`, plain: listed[1], section: section.heading, line: index + 1, end: last,
          markers: markersIn(index, last),
          cells: null,
          text: said,
          code,
        });
        for (let at = index; at < last; at += 1) claimedLines.add(at);
        index = last - 1;
        continue;
      }
      note(line);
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

/**
 * SKILL.md's frontmatter as { name, description }, or null without any. A
 * value that isn't text is null. Throws when it isn't valid YAML.
 */
export function readSkillFrontmatter(source) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(withoutByteOrderMark(source));
  if (!front) return null;
  const doc = parseDocument(front[1]);
  if (doc.errors.length) throw doc.errors[0];
  const data = doc.toJSON() ?? {};
  const textOf = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  return { name: textOf(data.name), description: textOf(data.description) };
}
