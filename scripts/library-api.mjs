// Reads a library contract and lists its exports, each with the
// @spec markers written on it. The contract is annotated in place, so
// this list is derived, never written by hand.
//
// A TypeScript contract (api.d.ts) is parsed with the TypeScript
// compiler, which names the exports and where each is declared.
// spec-links finds the comments holding markers and the line each
// annotates; a comment's markers belong to the export declared there,
// a member's doc comment included. Any other contract (api.md) has one
// `## <export>` section per export, and a marker belongs to the
// section it sits in.
//
// A marker is `@spec(<reference>)` when the export serves the
// requirement, or `@spec(partly: "<reference>")` when it serves part of
// it and the rest is left to another component or to callers.

import fs from 'node:fs';
import path from 'node:path';
import { findAnnotatedComments, findSpecMarkers, withoutByteOrderMark } from 'spec-links';

/** The contract file in a spec folder: a draft shadows its final. */
export function findContractFile(specDir) {
  for (const base of ['api.draft.d.ts', 'api.d.ts', 'api.draft.md', 'api.md']) {
    const file = path.join(specDir, base);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/** 1-based line of an offset. */
function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/** A spec-links reference as a marker: { reference, partly, line, start }. */
const asMarker = (text) => (found) => ({
  reference: found.text,
  partly: found.argument === 'partly',
  line: lineAt(text, found.start),
  start: found.start,
});

/** Every marker in the text. */
export function readMarkers(text) {
  return findSpecMarkers(text).map(asMarker(text));
}

/**
 * Reads a contract. Returns { file, language, text, exports,
 * strayMarkers, problems }, where each export is { name, kind, line,
 * span, documented, markers, uses, members }, `span` being the first and last
 * lines of its declaration with its doc comment, and `uses` lists the names its
 * declaration mentions, so a helper type can be traced to the exports
 * that need it, and `members` the string literals of a union type or the
 * names of an enum's members (what a caller writes, so findings and replies
 * can name them).
 */
export async function readLibraryApi(file) {
  const text = fs.readFileSync(file, 'utf8');
  const ts = file.endsWith('.md') ? null : (await import('typescript')).default;
  return parseLibraryApi(file, text, ts);
}

/**
 * The same from a contract's text, without reading the disk: `ts` is the
 * TypeScript compiler module, needed for a .d.ts contract only. For a
 * caller that reads files another way, such as the review adapter.
 */
export function parseLibraryApi(file, text, ts = null) {
  text = withoutByteOrderMark(text);
  if (file.endsWith('.md')) return readMarkdownApi(file, text);
  if (!ts) throw new Error('parseLibraryApi needs the TypeScript compiler for a .d.ts contract');
  return readTypeScriptApi(file, text, ts);
}

function readMarkdownApi(file, text) {
  const exports = [];
  const headings = [...text.matchAll(/^## +`?([^`\n]+?)`?\s*$/gm)];
  headings.forEach((heading, index) => {
    const start = heading.index;
    const end = index + 1 < headings.length ? headings[index + 1].index : text.length;
    const body = text.slice(start, end);
    exports.push({
      name: heading[1].trim(),
      kind: 'section',
      line: lineAt(text, start),
      span: [lineAt(text, start), lineAt(text, end) - (end < text.length ? 1 : 0)],
      documented: body.split('\n').slice(1).some((line) => line.trim() !== ''),
      markers: readMarkers(body).map((marker) => ({
        ...marker,
        line: lineAt(text, start + marker.start),
      })),
      uses: [],
    });
  });
  const firstSection = headings.length ? headings[0].index : text.length;
  const strayMarkers = readMarkers(text.slice(0, firstSection));
  return { file, language: 'markdown', text, exports, strayMarkers, problems: [] };
}

function readTypeScriptApi(file, text, ts) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const problems = source.parseDiagnostics.map((diagnostic) => ({
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
    line: lineAt(text, diagnostic.start ?? 0),
  }));

  const isExported = (node) =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  const kindOf = (node) => {
    if (ts.isFunctionDeclaration(node)) return 'function';
    if (ts.isClassDeclaration(node)) return 'class';
    if (ts.isInterfaceDeclaration(node)) return 'interface';
    if (ts.isTypeAliasDeclaration(node)) return 'type';
    if (ts.isEnumDeclaration(node)) return 'enum';
    if (ts.isVariableStatement(node)) return 'const';
    if (ts.isModuleDeclaration(node)) return 'namespace';
    return 'other';
  };

  const namesOf = (node) => {
    if (ts.isVariableStatement(node)) {
      return node.declarationList.declarations.map((d) => d.name.getText(source));
    }
    return node.name ? [node.name.getText(source)] : ['default'];
  };

  // The names a declaration mentions in types and values it refers to.
  const mentioned = (node) => {
    const names = new Set();
    const visit = (child) => {
      if (ts.isTypeReferenceNode(child)) names.add(child.typeName.getText(source).split('.')[0]);
      else if (ts.isExpressionWithTypeArguments(child)) {
        names.add(child.expression.getText(source).split('.')[0]);
      } else if (ts.isTypeQueryNode(child)) names.add(child.exprName.getText(source).split('.')[0]);
      ts.forEachChild(child, visit);
    };
    ts.forEachChild(node, visit);
    // A class an export throws is one its callers need, though no type
    // mentions it: `@throws {X}` or `@throws X` in its doc comments.
    const docs = text.slice(node.getFullStart(), node.getEnd());
    for (const match of docs.matchAll(/@throws\s+\{?\s*([A-Za-z_$][\w$]*)/g)) names.add(match[1]);
    return names;
  };

  // The values a type is made of that a caller can write: the string
  // literals of a union (`'a' | 'b'`), and an enum's member names.
  const membersOf = (node) => {
    const out = [];
    const literals = (type) => {
      if (ts.isUnionTypeNode(type)) type.types.forEach(literals);
      else if (ts.isParenthesizedTypeNode(type)) literals(type.type);
      else if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)) out.push(type.literal.text);
    };
    if (ts.isTypeAliasDeclaration(node)) literals(node.type);
    else if (ts.isEnumDeclaration(node)) for (const m of node.members) out.push(m.name.getText(source).replace(/^['"]|['"]$/g, ''));
    return out;
  };

  // The lines a statement takes, from its doc comment (not the blank
  // lines before it) to its end.
  const spanOf = (statement) => {
    const from = statement.getFullStart();
    const trivia = text.slice(from, statement.getStart());
    const comment = trivia.indexOf('/**');
    return [lineAt(text, comment >= 0 ? from + comment : statement.getStart()), lineAt(text, statement.getEnd())];
  };

  // Several statements can share a name (function overloads, a merged
  // interface): they count as one export, from the first one's line.
  const byName = new Map();
  const declared = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)) {
      const start = statement.getFullStart();
      const names = ts.isExportAssignment(statement)
        ? ['default']
        : statement.exportClause && ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements.map((element) => element.name.getText(source))
          : [];
      if (!names.length) {
        problems.push({
          message: 'export * hides which names are exported; list them',
          line: lineAt(text, statement.getStart()),
        });
      }
      declared.push({ names, from: lineAt(text, statement.getStart()), to: lineAt(text, statement.getEnd()) });
      for (const name of names) {
        if (byName.has(name)) continue;
        byName.set(name, {
          name,
          kind: ts.isExportAssignment(statement) ? 'default' : 're-export',
          line: lineAt(text, statement.getStart()),
          span: spanOf(statement),
          documented: /\/\*\*[\s\S]*?\*\//.test(text.slice(start, statement.getStart())),
          markers: [],
          uses: new Set(),
          members: new Set(),
        });
      }
      continue;
    }
    if (!isExported(statement)) continue;
    const start = statement.getFullStart();
    const docs = ts.getJSDocCommentsAndTags(
      ts.isVariableStatement(statement) ? statement.declarationList.declarations[0] : statement,
    );
    const documented = docs.length > 0 || /\/\*\*[\s\S]*?\*\//.test(text.slice(start, statement.getStart()));
    declared.push({ names: namesOf(statement), from: lineAt(text, statement.getStart()), to: lineAt(text, statement.getEnd()) });
    const uses = mentioned(statement);
    for (const name of namesOf(statement)) {
      const existing = byName.get(name);
      if (existing) {
        existing.documented ||= documented;
        existing.span[1] = Math.max(existing.span[1], spanOf(statement)[1]);
        for (const use of uses) existing.uses.add(use);
        for (const member of membersOf(statement)) existing.members.add(member);
        continue;
      }
      byName.set(name, {
        name,
        kind: kindOf(statement),
        line: lineAt(text, statement.getStart()),
        span: spanOf(statement),
        documented,
        markers: [],
        uses: new Set(uses),
        members: new Set(membersOf(statement)),
      });
    }
  }
  // Each comment's markers go to the export declared on the line it
  // annotates; a comment that annotates no export holds stray markers.
  const strayMarkers = [];
  for (const comment of findAnnotatedComments(text)) {
    const markers = comment.references.map(asMarker(text));
    const at = comment.subject?.line;
    const owner = at === undefined ? null : declared.find(({ from, to }) => at >= from && at <= to);
    if (!owner) {
      strayMarkers.push(...markers);
      continue;
    }
    for (const name of owner.names) byName.get(name)?.markers.push(...markers.map((m) => ({ ...m })));
  }
  const exports = [...byName.values()].map((entry) => ({
    ...entry,
    markers: entry.markers.sort((a, b) => a.start - b.start),
    uses: [...entry.uses].filter((name) => name !== entry.name && byName.has(name)),
    members: [...entry.members],
  }));
  return { file, language: 'typescript', text, exports, strayMarkers, problems };
}

/**
 * For each export without a marker of its own, the cited exports that
 * reach it through their declarations. An export no cited export
 * reaches is extra.
 */
export function traceHelpers(exports) {
  const cited = exports.filter((entry) => entry.markers.length > 0);
  const byName = new Map(exports.map((entry) => [entry.name, entry]));
  const reachedBy = new Map();
  for (const root of cited) {
    const seen = new Set([root.name]);
    const queue = [...root.uses];
    while (queue.length) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      const entry = byName.get(name);
      if (!entry) continue;
      if (entry.markers.length === 0) {
        if (!reachedBy.has(name)) reachedBy.set(name, []);
        reachedBy.get(name).push(root.name);
      }
      queue.push(...entry.uses);
    }
  }
  return reachedBy;
}
