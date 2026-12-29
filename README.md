# Component spec skill (spec-component)

> **Draft. Formerly `spec-service`.** The skill now covers six kinds of component (service, library, script, UI, workflow, skill) and reads only the component's own folder: one slice per solution that uses it, in `spec/plan/<solution>/`. Each kind has its own check script, and the review page and the breaking-change checker cover all six. The rest of this README describes the service kind as it was in v0.2, plus the entity label added in v0.5 and entities shared by every tenant, added in v0.7. Workflows were added in v0.8.

An agent skill that writes the contract of one component. For a service, that's one entity spec per entity the service owns, a spec for each custom scalar and each value type, and a GraphQL schema holding the operations, roles and errors. For a library, it's its public API; for a script, its CLI usage; for a UI, its screens, their states and what people can do on them, never how it looks; for a workflow, when it runs, what it may reach, what each step does and may change, and what the person is asked and told; for a skill, its invocation and output formats. It's the stage after the [solution planner](https://github.com/clarabstract/solution-planner), and handles both `build` and `modify`. See the [entity spec format](references/entity-spec-format.md), the [operation spec format](references/operation-spec-format.md) and the [example](references/example/).

There's no separate service-level file: the service's purpose and boundaries become the schema's description, which later becomes the MCP server's instructions. The schema is meant to be complete enough that a mock built from it can stand in for the service in its callers' tests. The skill specs and stops. It doesn't write tests or code, and it never edits the solution spec.

This is an experiment. The formats may change between versions, and existing specs stay pinned to the version they link to.

## What you get

A `spec/` folder in the service's repo, with:

- `schema.graphql`: the operations, one `Query` or `Mutation` field each, with the service's purpose and boundaries as the `schema` description and the roles that may call each one
- `framework.graphql`: a copy of the declarations the framework merges into every schema, at the version the schema was written against, so the schema parses on its own
- `entities/<entity>.yaml`: one file per entity the service owns, with its identity, label, properties, lifecycles, rules and definitions
- `scalars/<scalar>.yaml`: one file per custom scalar, with its base type and rules
- `value-types/<value-type>.yaml`: one file per compound value, such as money or an address, with its parts and the rules that span them

A service with no scalars has no `scalars/` folder, and the same for value types. The agent also writes two files in the repo root. `spec-locations.yaml` says where the solution folder is, because the spec references the plan's requirements by the solution's name. `.graphqlrc` lists the two GraphQL files, unless one exists, so editors see the schema with the framework declarations merged in.

## Install

Clone it into your agent's skills folder, keeping the folder name `spec-component`, then install the checker's dependencies:

```
git clone https://github.com/clarabstract/spec-component
cd spec-component/scripts
npm ci
```

Or download the `.zip` or `.skill` from [Releases](https://github.com/clarabstract/spec-component/releases), whichever your agent takes. They're the same zip. The releases so far predate the rename, so the files and the folder inside are called `spec-service`: rename the folder to `spec-component`. Run `npm ci` in its `scripts/` folder before the first run.

The checker resolves references with the [`spec-links`](https://github.com/clarabstract/spec-links) package. It isn't on npm, so `npm ci` downloads it from GitHub, at the tag `scripts/package.json` names.

The skill follows the [Agent Skills format](https://agentskills.io/specification). The format doesn't say where skills live, so check your agent's docs for the folder.

## After changing or updating it

A running review server goes on with the code it was started with. After any change under `scripts/`, an `npm ci` included, run this, whoever started the server:

```
node scripts/review-server.mjs restart
```

It checks the new code first and keeps the old server if that fails, so read what it prints: `RESTARTED`, or `NOT RESTARTED` and why. Open pages reconnect by themselves. Don't stop and start the server by hand.

## Needs

- For each solution that uses the component, its slice of the plan in the component's `spec/plan/<solution>/`, written by [solution-planner](https://github.com/clarabstract/solution-planner) v0.5's `slice-component` script. The skill never opens the solution folder itself, which holds test cases it mustn't see
- For a property set by AI, or an operation that calls a model itself, an approved model provider spec in the slice's `spec/model-providers/`; the skill never writes one
- Node.js 22.22.2 or later in version 22, 24.15 or later in version 24, or 26 and up, for its scripts

## Use

Ask your agent to write the spec for a component, and give it the component's own folder and its key in the plan.

- It asks questions in batches, numbered, each with a recommendation, and only when the answer could change the spec. Where a common standard gives the answer, such as an HTTP status code, it drafts that answer instead, and has it rated like any other choice of its own: you decide the ones rated worth a look or maybe worth one, and the rest go ahead, listed in the summary. When the stakes are high and an entity's change history or retention would matter, that's one of the questions
- It writes every file as a draft in the component's `spec/`, `schema.draft.graphql` and `<entity>.draft.yaml`, with `framework.graphql` beside them, then summarises for your approval: the operations, the entities, which requirement each operation, rule and transition serves, the checker's output, what was left out and why, and every inference and provisional decision
- Once you approve, it renames the drafts to their final names, runs the checker again, and reports what the spec doesn't show: each inference with its requirement and a `path:line` citation into the written files
- You read the schema first, then the entity specs, and start test writing in a new session
- If speccing shows the solution spec is wrong, because a boundary has to move or the stakes are higher than planned, the agent writes a finding in the component's `findings/` and stops; the planner revises the plan with you in a new session, and this skill runs again on the revised plan
- For a component with `action: modify`, it reads the existing `spec/` in full and writes only the files the component's `changes` touches. If `spec/` is tracked by git, it edits them in place so you review the change with `git diff`, asking you first if any of them has uncommitted changes; otherwise it writes them as `.draft.` siblings, with an empty draft marking a file the change removes. It shows the diff per file and whether the change breaks callers, against what the plan says. If it does and the plan said it wouldn't, it stops and sends you back to the planner

`scripts/check-spec.mjs` runs the mechanical checks on the drafts and again on the final files: the schema parses with the framework declarations merged in, every reference resolves to the right kind of thing, in this spec, in the solution or in another package, every file has only its allowed fields, names don't clash, every operation names its roles and the requirements it serves, every model call names an approved provider, every requirement on the component is served and nothing is unserved, and lines stay within 70 columns. Three checks stay with the agent: that every capability a caller uses exists as an operation, that nothing contradicts `does-not` or a no-go, and that a mock built from the schema could stand in for the service.

For a library, `scripts/check-library.mjs` does the same job for the API declaration file: it type-checks it against the contracts of the packages it calls, checks every `@spec(...)` marker resolves to a requirement on the component, that every requirement is served (fully or `partly`), that every export serves one or is used by one that does, and that the provenance record names every export. For a script or a skill, whose contract is a Markdown file of fixed sections (`spec/cli.md` or `spec/contract.md`), `scripts/check-markdown-contract.mjs` checks the sections, that every row and line carries a `@spec(...)` marker for a requirement on the component, that every service operation it names exists in the callee's contract, coverage, and the provenance record; for a skill, also that `SKILL.md` has the contract's name and a description. For a UI, whose contract is `spec/ui.yaml`, `scripts/check-ui.mjs` checks its fields, that every query, operation and screen it names exists, that a screen showing fetched data says what it shows while loading and on failure, that every action that calls something says what happens when that fails, coverage, and the provenance record. For a workflow, whose contract is `spec/workflow.yaml`, `scripts/check-workflow.mjs` checks its fields, that its schedule, time limit, tries and latest finish fit together, that everything it uses is on its list of access and nothing else is, that every step that changes something has a limit and says why running it again is all right, that nothing in it belongs to one computer, and that where Claude has read text from outside, its answer alone never deletes for good, spends money, gives access or sends anything to someone else. `scripts/list-exports.mjs` derives the list of exports and the requirements each serves from the markers, as text or `--json`.

Every run also writes `review/provenance.yaml` at the package root: where each item came from (the plan, the person, or the agent alone), so a reviewer can find the agent's own decisions. That file, `review/attention.json`, `review/verdicts.yaml` (what the reviewer decided on each item), the reviewer's ticks file and `review/rated-contract.json` (which items there were at the last rating) are records. What they say in words goes in only after an agent that didn't write it has read it, and never while a finding is open (a small one left on purpose holds only what is said on it and its item): the skill commits them (`scripts/commit-records.mjs`; the list of record files is `RECORDS` at its top) before the review starts, whenever the review changes them, and with the contract on approval. The rest of `review/` is working state, which the same script adds to the package's `.gitignore`. It also puts a pre-commit hook in your clone that refuses any other commit of this package's records, unless the repository has hooks of its own: then it says so and changes nothing. A new clone has no such hook until the script has run there, and nor has a package that was moved or renamed. To take it out, delete the `pre-commit` file it names when it refuses: the script's next run puts it back. It refuses a solution folder: solution-planner has its own script for a plan's records.

A contract with nothing left for you to look at doesn't wait for you: `scripts/goes-ahead.mjs` says whether its checker passes, its review is finished, every item is rated Skip or decided as it reads now, and nothing waits for a specialist. If so, the skill goes on and tells you.

On approval, `scripts/change-rule.mjs` also puts a short rule in the component's `CLAUDE.md`: a new feature or any other change callers could notice goes through this skill before any code is written. Running it again replaces only its own block.

## Versions

Each spec links to the tagged version of the formats it was written against, so tags don't move. Changes to a format get a new tag. The checker checks a link's shape, a tag rather than a branch, not that the tag exists.

## License

[MIT](LICENSE)
