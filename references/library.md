# Library contracts

**This version's link:** `https://github.com/clarabstract/spec-component/blob/v0.3/references/library.md`

How [SKILL.md](../SKILL.md)'s flow applies to a component of kind `library`. The contract is the library's public API: every export a caller can use, its types, what it does, and how it fails. How it's implemented isn't part of it.

## Files

Use the language's own declaration form where it has one, so tools can read it and diff it:

- **TypeScript or JavaScript:** `spec/api.d.ts`. One declaration per export, each with a doc comment.
- **Anything else:** `spec/api.md`, with one `## <export>` section per export: its signature in the language's syntax, then the same tags as below, written as a list.

The first line is a comment holding this version's link, above. Keep the contract in one file however large it gets: it's reviewed one export at a time, through the derived export list and the review page, never read top to bottom. Drafts are `api.draft.d.ts` or `api.draft.md`.

The contract is annotated in place. Nothing else lists the exports or the requirements they serve: `scripts/list-exports.mjs` derives that list from the contract whenever someone needs it, and `--json` gives it to tools such as a review viewer.

## What each export says

In the doc comment, or the export's section (doc comments are Markdown, and the review page draws them so: use a table or a list where it reads better than a sentence):

- One or two sentences on what it does, in terms a caller needs, never how. Markers on a class's or interface's members count for the export.
- `@spec(<solution>:requirements.<group>.<name>)` for each requirement it serves, one per line. When it serves only part of a requirement and the rest is another component's or the caller's job, write `@spec(partly: "<solution>:requirements.<group>.<name>")`, and say in the doc comment what it leaves to whom.
- `@throws` (or the language's equivalent) for each way it fails that a caller can tell apart and act on, with the condition. Failures a caller can't act on aren't listed.
- Behaviour a caller depends on that the types don't show: ordering, idempotence, what happens on empty input, limits, whether it's safe to call concurrently. Only what some requirement or `uses` entry needs.
- `@deprecated <what to use instead>` when it's on its way out.

A helper type that exists only to type another export, such as an options object or a result union, needs no `@spec` of its own. It's covered by the exports that use it. An export that no cited export uses and that serves no requirement is "nothing extra".

Types say everything they can. Prefer a precise type, such as a union of literals, a branded ID or a readonly array, to a sentence. Options objects list every option with its default.

## Conventions

A library that implements or consumes the service framework, such as one that runs operations, maps errors to a protocol or reads the framework's directives, uses the framework's names and shapes for roles, errors, effects, scalars and directives. Take them from `spec/conventions/` when it holds the framework's declarations. Otherwise use this skill's own [framework-declarations.graphql](framework-declarations.graphql) and the conventions in [operation-spec-format.md](operation-spec-format.md). Never invent a name or shape the conventions already give. Where they're silent or say a point is still open, such as scope names or a protocol's error codes, the value is yours to propose: record it as `own` and put it early in your questions, since every caller will depend on it.

## Step 3: find the exports

Start from each incoming connection's `uses`, the component's `owns`, and the statements on the component. Each capability a caller uses becomes one export, or a small group where the language's idiom calls for it (a class with methods, a factory and the object it returns). Shared types callers need to name are exports too. Nothing else is exported.

## Step 6: what the summary adds

- The derived export list (`node scripts/list-exports.mjs <spec folder>`), with each export's errors and any behaviour the types don't show.
- What the library deliberately leaves to callers or other components, including the rest of each requirement it serves only partly.
- Implementation choices the slices leave open that a caller would notice, such as defaults, limits and header names. A choice is either fixed in the contract and recorded as `own` in the provenance record, or listed as unresolved. It's never left for the builder to decide quietly.

## Provenance

The record is `review/provenance.yaml` at the package root (see [SKILL.md](../SKILL.md#provenance-record)), keyed by export name. An export whose behaviour and values follow from its requirements and the conventions is `from-solution`, even though you named it and chose its shape; its `requirements` match its `@spec` markers. An export where you chose a value or behaviour a caller would notice that neither says, such as a status code table, a limit or a scope name, is `own`, with what you chose in `added`, or `built-on` when it extends what the person told you. A helper type covered by the exports that use it needs no entry.

## Breaking changes

Major: removing or renaming an export or an option, adding a required parameter, narrowing an input type, widening a return type, throwing in a case that used to succeed, or tightening documented behaviour. Minor: new exports, new optional parameters or options, widening an input type, accepting more. The additive alternative is a new export beside the old one, marked `@deprecated`.

## Checks

Run `npm ci` once in `scripts/`, then `node <skill>/scripts/check-library.mjs <spec folder>` (add `--modify` for a change). It checks, beyond the shared checks in SKILL.md:

- **Format link:** line 1 links to a tagged version of this reference.
- **Parses** and, for TypeScript, **Types:** the contract type-checks in strict mode. Each folder in `spec/contracts/<callee>/` stands in for the package of that name, through its `api.d.ts` or `index.d.ts`. An import of a package with no contract there is a note, and its types go unchecked. Don't write stubs for it.
- **Documented:** every export has a doc comment.
- **References:** every `@spec` marker sits on an export and resolves to a requirement of this component in some slice.
- **Nothing extra:** every export carries a marker or is used by one that does.
- **Provenance:** the record names every export except helper types, and only exports, and a `from-solution` entry's requirements are among the export's markers.

Coverage reports a requirement that's only ever served `partly` as a note, so the summary can say who serves the rest.

For a change: `scripts/breaking-changes.mjs` agrees with your breaking verdict, and you've decided each `CHECK` line it prints.

## Fake

A caller's tests stub the library from the declarations alone. So every behaviour a caller's tests would need to fake is written down: errors with their conditions, and anything the types don't show.
