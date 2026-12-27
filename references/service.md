# Service contracts

How [SKILL.md](../SKILL.md)'s flow applies to a component of kind `service`. The contract is one entity spec per entity the service owns, a scalar spec for each value with rules of its own, a value type spec for each compound value such as money or an address, and one GraphQL schema holding every operation. There's no separate service-level file. The service's purpose and what it doesn't do become the `schema` description, which later becomes the MCP server's instructions to its callers.

The formats are [entity-spec-format.md](entity-spec-format.md) (read it before step 3) and [operation-spec-format.md](operation-spec-format.md) (read it before drafting operations). [framework-declarations.graphql](framework-declarations.graphql) is what the framework merges into every schema. Never repeat its declarations in an app schema. [example/](example/) shows a finished service spec: `room-booking-service/` with its slice in `spec/plan/room-booking/`, cut from the solution in `room-booking/`. It shows the shape, so don't borrow its entities or operations.

## Files

In `spec/`:

- `schema.graphql`
- `framework.graphql`: a copy of [framework-declarations.graphql](framework-declarations.graphql), as is. It's never drafted.
- `entities/<entity>.yaml`
- `scalars/<scalar>.yaml` and `value-types/<value-type>.yaml`, only when there are any

Drafts are `schema.draft.graphql`, `entities/<entity>.draft.yaml` and so on. On approval, also write a `.graphqlrc` in the package root listing `spec/framework.graphql` and `spec/schema.graphql`, unless one exists.

## Step 3: find the entities

Find the entities in each slice's `owns`. An entity is a business concept with identity and records of its own. A rule, a status, a credential role and what an operation returns are not entities. Neither is a surface or deployment property: that's served at schema level when a requirement names it, and otherwise reported in step 8 as the framework's. Before giving two concepts shared sections, check whether they're tangled and should be split. Decide what links to what, and which entity each rule belongs to.

## Step 4: draft

**Entities, scalars and value types,** in the entity format. Leave out defaults and anything the name already says. Every entity has a `label`, how a person recognises one of its records, written from its own properties; the schema has to return each of them. Declare a property's `sensitivity` whenever it isn't `none`, with a `sensitivity-category` for `personal` and `sensitive`. The stricter level wins, and free text gets the level of the worst thing it's likely to hold. A property with `set-by: ai` names its `provider` and `inputs`. The provider must be one a slice's `spec/model-providers/` already approves for every input's level, referenced as `<solution>:model-providers.<name>`. If none fits, ask the person which provider to use, or whether to leave the property out. Never invent one, and never write a provider spec.

**Operations,** in the operation format. Write at least one per capability in an incoming connection's `uses`, plus any a requirement needs that no connection names. Each operation is a command (a `Mutation` field) or a query (a `Query` field). Write one mutation per transition. Get-by-ID and list queries are written like any other operation, and only when a `uses` entry or a requirement needs them. In a mutation on an existing record, tie each input that is a property's new value to that property with `@spec(path:)`, so an edit form can open with the current value, and settle every `Inputs` note the checker gives. An operation that calls a model itself carries `@calls(provider:, sends:)`. It's rare, since most AI sits in skills.

**The schema description** comes from `purpose` and `does-not`, merged across slices. Declare one `Role` value per kind of caller any slice distinguishes, named from its own words.

When a statement names several outcomes as one action, don't merge the transitions. Write one mutation per transition, and ask only if it's unclear which caller performs which.

## Step 6: what the summary adds

- The operations: each with its roles, what it creates, performs, changes or removes, and its errors.
- The entities: identity, label (with its level when it isn't `none`), properties worth noting, lifecycles with their transitions and final states, rules, definitions.
- Whether any transition happens on its own (`after`), since a fake can't exercise it.

The one exception to "no why" in the files is a one-line `why` on `history` when a stakes question led to it.

## Step 8: what the report adds

Always include the tenancy inference for a service built for one list or one user: all its credentials belong to one tenant, with the requirements that depend on that. Cite it by the entity file's path alone, since the default is declared on no line. Add anything you decided was the framework's rather than the service's.

Ask the person to read the schema first, then the entity specs.

## Rules other components enforce

An entity spec holds only rules the service makes true for every record, whoever wrote it. A rule another component enforces, such as naming rules a skill applies before it calls the service, stays out. The service never checks it, so a different caller can break it, and downstream consumers must guard against data that breaks it.

## Tenancy

Every entity belongs to a tenant by default, including in a single-user service. `every-tenant` is for records every tenant reads and that belong to none, and only when a requirement says so: its `written-by` names the roles that may add, change and remove one, each from a requirement. Nobody else can write one, not even a tenant's owner or admin, so never add such a role because it seems to go without saying. If the slices don't say who may, ask the person, and say what each answer lets people do, because the setting looks smaller than it is:

- **A role is handed out inside a tenant, and its writes reach all of them.** So whoever hands out that role in any one tenant decides for everyone. "Facilities staff may change a room type" means the facilities staff of every tenant, chosen by people the others have never met.
- **Letting everyone add puts one tenant's text in front of all the others,** and nothing records who added it, or from where.
- **Everyone reads all of it,** so nothing that is private to one tenant can be in it.

Offer the narrow answer too: `nobody`, with the records put in and changed straight in the database. **Marking an entity that already exists as shared, or as `global`, always needs the person's yes,** even when a requirement or a slice's `changes` asks for it: records that were private to a tenant can be read by all of them from then on, and that can't be taken back. Ask that on its own, and record the answer as `told` on the entity. Without it, `goes-ahead.mjs` waits. If the answer is no, the entity stays each tenant's.

`global` is only for reference data copied to every tenant. For a service built for one list or one user, declare nothing special, and report the one-tenant inference in step 8.

## What stakes changes

`stakes` never adds anything to the spec by itself. The defaults are minimal: no change history, and kept until removed. The "nothing extra" check keeps out anything no requirement asks for. What stakes changes is what you ask:

- When stakes are high and an entity's change history or retention would plausibly matter, ask one question with a recommendation. A yes goes into that entity's `history` section with a one-line `why`.
- Personal data sets a floor whatever the stakes. Every property's sensitivity level is declared when it isn't `none`. An entity with a `personal` or `sensitive` property always states `retention`, unless the only person the data is about is the user keeping it for themselves.
- If the entities show a slice understated the stakes, write a finding. If the data is something the framework rules out (the out-of-scope list under Sensitivity in the entity format), the finding says so.

The five sensitivity levels and what the framework does with each are in the entity format.

## Provenance

Keys in the [provenance record](../SKILL.md#provenance-record) are the references the items are written with: an entity, scalar or value type (`entities.booking`), one of its rules, lifecycles or definitions (`entities.booking.rules.no-overlap`), and an operation or error type in the schema (`schema.Mutation.bookRoom`). The checker checks that every entity, scalar, value type and operation has an entry, that every other key names something in the spec, and that each entry is well formed.

## Breaking changes

Removing or renaming an operation, field, enum value or state, rejecting something previously accepted, or tightening a rule is major. Additions only are minor. The additive alternative is a new field or operation, with the old one marked `@deprecated(reason:)`.

## Checks

Run `npm ci` once in `scripts/`, then `node <skill>/scripts/check-spec.mjs <spec folder> --slices`, adding `--modify` for a change. `--slices` checks against every slice in `spec/plan/`. (`--component <solution>:solution-spec.components.<key>`, which may be repeated, checks against a named component instead. It's kept for specs written before slices.) The spec folder has to be named `spec`. The checker prints one line per finding, `CHECK: message (file:line)`, errors first and then notes, and exits 1 on any error. A `.draft.` file shadows its final namesake. An empty entity, scalar or value type draft removes its final.

Beyond the shared checks in SKILL.md, it checks:

- **Valid YAML and GraphQL:** each file parses, and the schema validates with the framework declarations merged in.
- **Framework copy:** `framework.graphql` matches the skill's copy, apart from line endings and a byte-order mark.
- **Format links:** every `format` field and the schema's first line point at a fixed version of the right reference.
- **Fields:** only the allowed fields, with the required ones, and values that agree with each other (the entity format lists them).
- **Labels:** every entity has one, made of text and its own properties, each on one type an operation returns in full, not only as a link, and none `secret`. A note gives each label's sensitivity level.
- **Names:** one namespace per service, including reserved GraphQL names and suffixes.
- **Mirrors:** every app enum other than `Role` mirrors its lifecycle or `one-of` property, and a value type's object and input types mirror its parts.
- **Operations:** every root field has a description, `@allow` and one `@spec` with `serves`. Every mutation has `@effect`. Every transition without `after` is performed by exactly one mutation. A mutation that removes a record or moves one into a final state is `DESTRUCTIVE`. No input maps to a system-set, calculated or lifecycle-typed property.
- **Model calls:** every provider resolves, approves every input's level, never receives `secret`, and isn't past `approval.review-by`.
