# Operation spec format

An operation spec is a GraphQL schema holding a service's contract: the operations it offers, the types they take and return, which roles may call each one, and which parts of the entity specs each one acts on. It's named `schema.graphql` and lives in the service's `spec/` folder beside `framework.graphql`, `entities/`, `scalars/` and `value-types/`. There is no separate service-level file: the service's purpose and boundaries are the description of the `schema` definition. If you've found one in a repo, it's the contract a person approved, and a mock built from it can stand in for the service in its callers' tests. While it's still being reviewed it's named `schema.draft.graphql`; the checker checks the draft in place of a final `schema.graphql` beside it, and the draft is renamed once approved.

**This version's link:** `https://github.com/clarabstract/spec-component/blob/v0.8/references/operation-spec-format.md`

**First line of every schema:** a comment naming the version of this reference the schema was written against. Tools read it from the raw file, never from a printed schema, because `printSchema` drops comments.

```graphql
# format: https://github.com/clarabstract/spec-component/blob/v0.8/references/operation-spec-format.md
```

Keep every line within 70 columns, except that URL and a reference too long to fit on a line of its own. When a field's directives don't fit on its line, write them one per line, indented under the field; long argument lists and `@spec` list literals wrap the same way.

The schema is the whole contract: every type an operation returns is in it, every precondition is a declared error, and no behaviour is left to prose. Examples don't go in it; they are the requirements' test cases. Like the entity specs, it holds what was approved and not how it was reached: inferences, alternatives and open points are reviewed when the spec is written and stay in that conversation.

For a complete schema, see [the example](example/room-booking-service/spec/schema.graphql). The files it refers to follow the [entity spec format](entity-spec-format.md).

## Framework declarations

[framework-declarations.graphql](framework-declarations.graphql) holds what the framework declares for every service: the `Date`, `DateTime`, `Decimal` and `Cursor` scalars, the `Error` interface, the `NotFound` error, the `Effect` enum, and the `@effect`, `@calls`, `@allow`, `@spec`, `@emits` and `@tags` directives. The framework merges it into every schema, so an app schema never repeats any of it. A copy goes into the service's `spec/` as `framework.graphql`, byte for byte and at the same version, so the schema parses on its own. The copy is a stand-in until the framework exists and the schema can import its declarations instead; the merge recipe below stays either way.

To build the schema, parse both files, join them with `concatAST` and build with `buildASTSchema`:

```js
const ast = concatAST([parse(framework), parse(schema)]);
const built = buildASTSchema(ast);
```

A `.graphqlrc` in the repo root listing both files gives editors the same view:

```yaml
schema:
  - spec/framework.graphql
  - spec/schema.graphql
```

The framework file doesn't build alone: `@allow` takes `[Role!]!`, and `Role` is declared by each app.

## Schema definition

Write the `schema` definition explicitly, because its description and `@spec` carry the service-level spec:

- The description is built from the component's `purpose` and `does-not`: what the service keeps, then what it deliberately doesn't do. It becomes the MCP server's `instructions`.
- `@spec(serves: [...])` lists the requirements the service meets as a whole rather than through one operation, such as who may call what, or being one list reachable from every client. Access requirements go here, not on each operation.

## Roles

The app declares `enum Role` with one value per kind of caller the solution spec distinguishes, named from the solution spec's own words (`STAFF`, `FACILITIES`; `CHAT`, `SCRIPT`), each value with a description. `Role` carries no `@spec`. A role names a kind of caller; how the framework ties roles to credentials isn't spec. An entity that every tenant shares names these values in its [`written-by`](entity-spec-format.md#written-by).

## Types from entity specs

Names map mechanically: kebab-case entity, scalar, value type and section keys become PascalCase types and camelCase fields. Entity names are singular. Enum values are the SCREAMING_SNAKE of the kebab-case names.

| Entity spec type | GraphQL |
| --- | --- |
| `short-text`, `long-text` | `String` |
| `whole-number` | `Int` |
| `decimal` | `Decimal` |
| `yes-no` | `Boolean` |
| `date` | `Date` |
| `date-time` | `DateTime` |
| `one-of` | `enum <Entity><Property>` with `@spec(path: "entities.<entity>.properties.<p>")`, mirroring `values` |
| `lifecycles.<l>` | `enum <Entity><Lifecycle>` with `@spec(path: "entities.<entity>.lifecycles.<l>")`, mirroring the states |
| `entities.<entity>` (a link) | the linked object type |
| `scalars.<scalar>` (an app scalar) | `scalar <Scalar>` with `@spec(path: "scalars.<scalar>")`, such as `scalar RoomCode @spec(path: "scalars.room-code")` |
| `value-types.<value-type>` (an app value type) | `type <Name>` and `input <Name>Input`, both with `@spec(path: "value-types.<value-type>")`, with the parts as fields mapped by this same table: `money` gives `type Money @spec(path: "value-types.money")` and `input MoneyInput @spec(path: "value-types.money")` |
| `<package>:scalars.<name>` or `<package>:value-types.<name>` (of another package) | `scalar <Name>` with the same reference, such as `scalar Email @spec(path: "contact-formats:scalars.email")`; for a value type, `type <Name>` and `input <Name>Input` with the same `@spec`. Declaring it is how the app opts in |

Built-ins get no `@spec`. Each app scalar and value type, and each one of another package the service uses, is declared once.

**Nullability:** `required: true` gives `!`; a lifecycle-typed field is always `!`; `id: ID!` always; lists are `[T!]!`.

**Object types:** a type exposing an entity carries `@spec(path: "entities.<entity>")` and has `id: ID!`. At least one type exposing an entity, returned by an operation in full and not only as a link, has a field for every property in the entity's [label](entity-spec-format.md#label), so whatever shows a record can name it. The rest of what the framework adds to every entity (timestamps, the tenant) isn't declared. A field carries `@spec(path:)` only when its name differs from the property's, or when it exposes a definition or a calculated property.

## Names

- Queries are nouns: `room`, `bookings`, `freeRooms`.
- Mutations are verb phrases naming the business action: `holdRoom`, `confirmBooking`, `removeRoom`. Never CRUD names such as `updateBooking`.
- Generated types are `<Entity>Page`, `<Op>Payload`, `<Op>Error`, `<Op>Input` and, for a value type, `<Name>Input`.
- Error types are PascalCase noun phrases for the failed condition: `SlotTaken`, `NotHeld`.

Entities, scalars, value types and section keys share one namespace per service with the GraphQL and Postgres names generated from them, so no two may produce the same name, and there are no aliases or imports. Reserved, which no entity, scalar, value type or section may produce: `Query`, `Mutation`, `Role`, `Error`, `Effect`, `NotFound`, `Date`, `DateTime`, `Decimal`, `Cursor`, and anything ending in `Page`, `Payload`, `Error` or `Input` other than the generated ones.

## Inputs

Arguments are plain by default. Write an `input <Op>Input` only when an operation takes more than four arguments or a nested value. A value type is taken as its `<Name>Input`. One record per call, unless a requirement needs several written in one request. No argument or input field maps to a property with `set-by: system` or `calculated`, or to a lifecycle-typed property, since the service sets those. Don't add an idempotency key or a page-size default: the framework adds those.

**Inputs that start from the record.** Some operations act on an existing record: they perform, change or remove something of it and take its ID. In one of these, an argument or input field that holds the new value of one of the record's properties carries `@spec(path:)` to that property, even when the names match. A form for the operation then opens with the property's current value in it. Nothing is guessed from a name, so without the path it opens blank.

An input that isn't the property's new value has no path and doesn't take the property's name: an amount to add to `quantity` is `amount`, not `quantity`. With the path, the form would open with the current quantity as the amount to add.

```graphql
renameItem(
  id: ID!
  name: String! @spec(path: "entities.item.properties.name")
): RenameItemPayload!

addStock(id: ID!, amount: Int!): AddStockPayload!
```

An input of a value type carries the path itself, and the parts inside it need none. An input for a link can open with the current one only when it takes the linked record's ID, not another way of naming it such as a code. An operation that only creates a record has nothing to start from, so its inputs need no path.

## Operations

Each operation is a command (a `Mutation` field) or a query (a `Query` field). One mutation per transition: a statement that names several outcomes as one action still gets one mutation for each. Every `Query` and `Mutation` field has:

- a description, giving the intent and a summary; it becomes the MCP tool description
- `@allow(roles: [...])` with a non-empty list of `Role` values; on a mutation that writes a [shared entity](entity-spec-format.md#shared-by-every-tenant), only roles its `written-by` lets do that
- exactly one `@spec`, with a non-empty `serves` (`serves: []` only for an operation the person asks for directly in a `modify`, which no solution's requirement names)

Every `Mutation` field also has `@effect(kind:)`. Queries carry no `@effect`.

- `WRITE`: writes or changes records.
- `DESTRUCTIVE`: deletes a record or moves it into a final state.
- `idempotent: true`: a repeat with the same input returns the same payload and changes nothing further. Write it only when that holds; the default is `false`.

`@spec` isn't repeatable, so there is one per location. Every list-typed `@spec` argument is written as a list literal, even with one item: `enforces: ["entities.room.identity"]`, never `enforces: "entities.room.identity"`, although GraphQL would accept it.

### `@spec` arguments

Each argument holds references, written as the [entity spec format](entity-spec-format.md#references) says. The schema is at the top of `spec/`, so a reference into the entity, scalar and value type files starts with its folder (`entities.booking.rules.no-overlap`, `entities.room.identity`, `scalars.room-code`), and one to a requirement starts with the solution's name (`room-booking:requirements.book.confirm`).

| Argument | Holds |
| --- | --- |
| `creates` | entities the operation brings into existence |
| `performs` | transitions it runs |
| `changes` | properties it sets |
| `removes` | entities it deletes |
| `enforces` | rules its write could break, and `entities.<entity>.identity` for uniqueness |
| `requires` | rules about the record's current state that must already hold |
| `applies` | definitions a query evaluates |
| `serves` | requirements the operation, type or schema meets |
| `path` | on a type, enum, scalar, field or argument: the one spec item it mirrors or reports. On an input of an operation on an existing record, the property it's the new value of ([Inputs](#inputs)) |

Prose preconditions aren't allowed. A precondition is a from-state of a transition in `performs`, a rule or identity in `enforces`, or a rule in `requires`, and each one maps to one error type in the payload's union. The schema alone then says what can refuse an operation and why. Two transitions with the same from-states still get one error type each, since an error reports one transition. A `Query` field carries none of `creates`, `performs`, `changes`, `removes`, `enforces` or `requires`; a query that would need one is a mutation.

## Payloads and errors

A mutation returns `<Op>Payload`:

```graphql
type <Op>Payload {
  <result>: <Type>
  errors: [<Op>Error!]!
}

union <Op>Error = A | B
```

- The result is the record the operation created or changed, nullable. A removal's result is `id: ID`.
- Each error type `implements Error`, has a description, carries `@spec(path:)` to the identity, rule or transition it reports, and may carry more fields: a conflict error carries the clashing record.
- `NotFound` comes from the framework file and carries no `@spec`. Every mutation addressing an existing record includes it.
- A mutation with no precondition at all omits `errors` from its payload, since a union needs a member.

## Queries

Queries return plain types, not payloads: a nullable type for one record, a non-null `<Entity>Page` for a list. A list query takes `first: Int` and `after: Cursor` and returns:

```graphql
type <Entity>Page {
  items: [<Entity>!]!
  next: Cursor
}
```

A query that evaluates a definition names it in `applies`. One that doesn't, such as `bookings` to list a room's bookings for a day, carries nothing in its `@spec` but `serves`; a query never carries `creates`, `performs`, `changes`, `removes`, `enforces` or `requires`. Get-by-id and list queries are written like any operation, and only when a connection's `uses` or a requirement needs them.

## Other directives

- `@calls(provider: "...", sends: [...])` on an operation that calls a model itself. `provider` is a reference to a model provider, as a property set by AI names one in the entity format: `room-booking:model-providers.models-eu`. `sends` lists references to the properties sent (`entities.room.properties.name`), and the provider must be approved for every one's sensitivity level; a `secret` property is never sent. It's rare: most AI sits in skills, which are callers and aren't checked.
- `@emits(events: [...])` only when a requirement needs an event.
- `@tags(names: [...])` only when the service is big enough to need tool sets.
- `@deprecated(reason:)` is built into GraphQL and needs no declaration. It marks the old field or operation when a change is made by adding a new one instead of breaking callers.

Scopes aren't declared: the framework derives read versus write from `Query` versus `@effect`, and roles from `@allow`.

## Example

A fragment of the example schema: the schema definition, the roles, and one mutation with its payload, union and errors. `Query`, `Room`, `Booking`, `RoomCode` and the other operations are in [the full example](example/room-booking-service/spec/schema.graphql).

```graphql
# format: https://github.com/clarabstract/spec-component/blob/v0.8/references/operation-spec-format.md

"""
Keeps bookings of the office's meeting rooms. It does not send
invitations, decide who may use a room or charge for rooms.
"""
schema @spec(serves: ["room-booking:requirements.access.two-roles"]) {
  query: Query
  mutation: Mutation
}

enum Role {
  """Any member of staff."""
  STAFF
  """Facilities staff, who manage the rooms."""
  FACILITIES
}

type Mutation {
  """
  Holds a room for a slot. The hold shows in that day's plan until
  it is cancelled.
  """
  holdRoom(
    room: RoomCode!
    start: DateTime!
    end: DateTime!
  ): HoldRoomPayload!
    @effect(kind: WRITE)
    @allow(roles: [STAFF])
    @spec(
      creates: ["entities.booking"]
      enforces: [
        "entities.booking.rules.no-overlap"
        "entities.booking.rules.valid-slot"
      ]
      serves: [
        "room-booking:requirements.book.no-overlap"
        "room-booking:requirements.book.valid-slot"
        "room-booking:requirements.integrations.hold-then-plan"
      ]
    )
}

type HoldRoomPayload {
  booking: Booking
  errors: [HoldRoomError!]!
}

union HoldRoomError = NotFound | SlotTaken | InvalidSlot

"""A held or confirmed booking of the room overlaps the slot."""
type SlotTaken implements Error
  @spec(path: "entities.booking.rules.no-overlap") {
  message: String!
  booking: Booking!
}

"""The slot ends before it starts, or lasts more than a day."""
type InvalidSlot implements Error
  @spec(path: "entities.booking.rules.valid-slot") {
  message: String!
}
```

`NotFound` is the room. `SlotTaken` reports `entities.booking.rules.no-overlap` and carries the booking that overlaps; `InvalidSlot` reports `entities.booking.rules.valid-slot`. Both rules are in `enforces` because the write could break them, and nothing is in `requires` because the operation creates a record rather than changing one. The booking's `holder` has `set-by: system`, so it isn't an argument.

## Exposure

Every operation is exposed on every surface the framework serves, to the roles in `@allow`, selecting all scalar fields plus the `id` of links. Nothing in the schema picks surfaces.

A caller that talks MCP, such as a skill, needs either the GraphQL-to-MCP piece, which is parked, or a hand-written fake that uses the schema's field names as tool names and the field descriptions as tool descriptions. A mock built from the schema can't exercise transitions that happen on their own (`after` in a lifecycle).

Status codes aren't spec. How declared errors map to Connect codes is the framework's and still open; the suggested mapping is `NotFound` to `not_found`, every other declared error to `failed_precondition`, and the framework's own failures to `unauthenticated`, `permission_denied` or `invalid_argument`.

## Checks

The checker, `node <skill>/scripts/check-spec.mjs <spec folder> [--component <reference>] [--modify]`, runs these on the schema with the framework file merged in. `--component` is a reference to the service's component, `<solution>:solution-spec.components.<key>`. It's resolved before anything else, and one that names no component ends the run with exit code 2 and a message of its own. When `schema.draft.graphql` is present it's checked in place of `schema.graphql`, findings cite the draft's name, and a closing `Drafts` note lists the draft files present. An approved schema passes all of them:

- **Findings**, with `--slices` or `--component`: the package's own `findings/` is empty or absent. With `--component`, a file in the solution folder's `findings/` is an error when it names this component, a requirement it has or a connection of it, by reference, and when it names no component at all, because then everyone waits until the planner says whom it touches. One that names only others is a note: it holds this component back only if it relies on one of them.
- **Valid GraphQL:** parses and validates with the framework declarations merged in; every union is non-empty; every error union member implements `Error`; one `@spec` per location; `@effect`'s kind is a declared `Effect` value; `@allow`'s roles are declared `Role` values and the list is non-empty.
- **Framework copy:** `framework.graphql` is identical to this version's `framework-declarations.graphql` apart from line endings and a byte-order mark.
- **Format links:** line 1 points at a fixed version of this reference, such as a tag, never a branch.
- **References:** every `@spec` reference resolves, and to the right kind: `creates` and `removes` to entities of this service, `performs` to transitions, `changes` to properties, `enforces` and `requires` to rules or an entity's identity, `applies` to definitions, `serves` to requirements, `path` to anything in this service or to a scalar or value type of another package; every reference in `@calls(sends:)` to a property. One that resolves to the wrong kind is reported with what it is. Every error type's `@spec(path:)` points at an identity, rule or transition. A key repeated within one list is reported at the item's line.
- **Mirrors:** every app enum other than `Role` carries `@spec(path:)` to a lifecycle or a `one-of` property and mirrors its states or `values`; a value type's object and input types mirror its parts.
- **Operations:** every root field has a description, `@allow`, and a `@spec` with a non-empty `serves` (an empty one is a note under `--modify`); every `Mutation` field has `@effect`; a `Query` field carries none of `creates`, `performs`, `changes`, `removes`, `enforces` or `requires`; every transition without `after` is performed by exactly one mutation, counting distinct mutations; a mutation that removes a record or moves one into a final state is `DESTRUCTIVE`; no argument or input field maps to a `set-by: system`, `calculated` or lifecycle-typed property, by its own `@spec(path:)` or by name against the entity in `creates` or `changes`; list-typed `@spec` arguments are list literals.
- **Shared:** a mutation that adds, changes or removes a record every tenant shares, or takes its ID and a new value for one of its properties, allows only roles that the entity's `written-by` lets do it.
- **Inputs:** a note for each argument or input field of a mutation on an existing record, one that takes its ID exactly once and not in a list, that has the name of one of the record's properties and no `@spec(path:)`: it needs the path or another name.
- **Labels:** for every entity, one object type that exposes it, has `id: ID!` and is returned by an operation in full, not only as a link from another entity, has a field for each property in the entity's `label`.
- **Model calls:** every `@calls` provider resolves to a file in a `spec/model-providers/` folder whose `model-provider` field matches the file name; every sent property's sensitivity level is `none` or in the provider's `approved-for` list; `secret` never passes; the provider's `approval.review-by` date isn't in the past.
- **Nothing extra:** with `--component`, every `serves` item is on the component's `requirements` (an error in a `build`, a note under `--modify`).
- **Coverage:** with `--component`, every requirement on the component resolves and appears in at least one `serves` across the schema and the entity specs.
- **Names:** one namespace with the entity, scalar and value type specs, including the reserved names and suffixes.
- **Width:** every line of `schema.graphql` within 70 columns, except a URL or a reference on a line of its own; `framework.graphql` isn't measured.

Three checks can't be mechanised, so the agent runs them itself: every capability in an incoming connection's `uses` exists as an operation (contract); nothing contradicts `does-not` or a no-go (boundaries); the schema is complete enough for a mock to stand in for the service (test double).

## Left out of this version

- A `public` marker. Every operation needs `@allow`.
- Owner-only preconditions, such as "only the holder may cancel". They have no home in this format or the entity format yet.
- Events the service consumes. `@emits` covers only what it produces.
