# Entity spec format

An entity spec is a YAML file describing one business concept a service owns: what makes one record distinct from another, the label people recognise one by, what a record holds, the states it moves through and the rules that hold over it, all in business terms. Each entity has a file of its own at `spec/entities/<entity>.yaml` in the service's repo. A scalar, a named kind of value with rules of its own, has one at `spec/scalars/<scalar>.yaml`, and a value type, a compound value such as money or an address, has one at `spec/value-types/<value-type>.yaml`, both in the same format. The service's operations aren't here: they're in `spec/schema.graphql` beside these files, which follows the [operation spec format](operation-spec-format.md) and points into them by reference. The GraphQL types and the Postgres tables are generated from these files, so a field here is a decision, not documentation. If you've found one in a repo, it records what was approved about that entity before the service was built. While a file is still being reviewed it's named with `.draft` before its extension, `booking.draft.yaml`; the checker checks a draft in place of a final file of the same name, and the files are renamed once approved.

**This version's link:** `https://github.com/clarabstract/spec-component/blob/v0.8/references/entity-spec-format.md`

Every entity, scalar and value type file links to this version in its `format` field and stays pinned to it. A change to the format gets a new tag.

## File conventions

- `format` is the first field, so anyone who finds the file can tell what it is.
- Keep every line within 70 columns, including indentation, so the file reads well in a split window or on a phone. Write longer text as a folded block (`>`) wrapped at column 70. Only a URL can run over, or a reference on a line of its own.
- One field per line: no inline `{}` mappings. An inline list (`[held, confirmed]`) only when it's short, under about 50 characters; otherwise a block list.
- Keys are kebab-case and stable: once the spec is approved a key doesn't change or get reused, because the schema and the other files point at it. `entity`, `scalar` and `value-type` match the file name without any `.draft`: `booking.yaml` and `booking.draft.yaml` both hold `entity: booking`.
- Leave out what the defaults already say and what's obvious: a `meaning` the name gives, a `belongs-to: tenant`, an empty section.

### References

Wherever a file names another item, it writes a reference: a path to that item. There is one way to write one, in these files, in the schema and in every spec that points here. No field has a form of its own.

- **A reference walks the `spec/` folder.** Its dot-separated parts name folders, then a file without its extension, then keys inside the file. `entities.booking.rules.no-overlap` is the key `no-overlap` under `rules` in `spec/entities/booking.yaml`. `entities.booking.identity` is that entity's identity, `entities.booking.lifecycles.status.transitions.confirm` is a transition, and `scalars.room-code` is the whole scalar.
- **Inside the service, a reference resolves locally first.** It starts at the key it sits in and checks that key's siblings, then the keys of each enclosing mapping up to the top of the file, then the files and folders beside the file, and so on up to `spec/`. So in `booking.yaml` a rule writes `{properties.start}`, which finds the file's own `properties`; a transition writes `to: states.confirmed`, which finds the `states` beside `transitions`; and a property writes `type: entities.room`, which finds the `entities/` folder.
- **The nearest match wins, on the first part only.** Once the first part matches, the rest must resolve from there, or the reference is an error. Only the key the reference sits in is skipped; the keys above it are candidates like any other. Under the property `room`, `type: room` finds that property, so the entity is written `entities.room`. A reference to another file always starts with its folder.
- **Outside the service, a reference starts with a name and a colon,** and resolves from the `spec/` folder of the package or solution with that name. `room-booking:requirements.book.confirm` is a requirement of the solution `room-booking`, and `contact-formats:scalars.email` is a scalar of the package `contact-formats`. The name is the one the target gives itself: `solution` in a solution spec, `name` in a package's `package.json`. There are no aliases, and after the colon the path is always complete.
- **A file outside `spec/`,** such as code, has no keys around it, so a reference there is complete too: `@spec(entities.booking.rules.no-overlap)`.

Where another package or solution is on disk is in `spec-locations.yaml`, at the root of the service's repo or in a folder above it. It maps each name to a folder, relative to itself:

```yaml
room-booking: ../room-booking
contact-formats: ../contact-formats
```

A name the map doesn't list is looked up as an installed Node package. The map only says where something is: each key has to be the name its target declares.

Every reference inside text is in braces: `{properties.start}`, `{rules.no-overlap}`, `{entities.room.properties.code}`. Bare text is prose and never checked, so braces are the only way to tie a sentence to a key. Two limits follow from the path: a key can't contain a dot, and a folder and a file in the same folder can't share a name.

### One namespace

Entity keys, scalar keys, value type keys and the keys inside every entity's sections share one namespace per service, because GraphQL and Postgres names are generated from them: `booking` becomes `Booking`, the lifecycle `status` of `booking` becomes `BookingStatus`, `room-code` becomes `RoomCode`, the value type `money` becomes `Money` and `MoneyInput`. No two keys may produce the same name; there are no aliases and no imports. A generated name may not be one of the schema's reserved names (`Query`, `Mutation`, `Role`, `Error`, `Effect`, `NotFound`, `Date`, `DateTime`, `Decimal`, `Cursor`) or end in `Page`, `Payload`, `Error` or `Input`.

### What the framework adds

Every entity gets these without declaring them: an id (a UUID or ULID, carrying its source), created and updated timestamps, and the tenant it belongs to, unless [every tenant shares it](#shared-by-every-tenant). Don't declare them, and don't write rules about them. Framework-wide conventions, such as page sizes, list order, ID encoding, timestamp formats, error envelopes and idempotency keys, aren't spec either.

### Defaults

These apply when a file says nothing, so a file never states them:

- a record belongs to a tenant (`belongs-to`)
- a property is optional, set by the user, changeable, not sensitive and not untrusted (`required`, `set-by`, `changeable`, `sensitivity`, `untrusted`)
- a rule is never violated, exact and about one record (`strictness`, `certainty`, `scope`)
- a definition can't be asked as of a past date (`as-of`)
- no change history; records are kept until removed; erasure deletes (`history`)
- a lifecycle has no final states (`final`)
- removing a record deletes it; there is no archiving

## Entity file

Sections come in this order: identity and vocabulary, `label`, `belongs-to`, `written-by`, `properties`, `boundary`, `lifecycles`, `rules`, `definitions`, `history`. Required: `format`, `entity`, `description`, `identity` (with `same-when` and `referred-to-as`), `label` and `properties`. Everything else appears only when it applies. There is no decisions log and no open-questions section; see [No paper trail](#no-paper-trail).

### Identity and vocabulary

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `format` | Yes | - | This version's link, as the first field | Never |
| `entity` | Yes | - | The entity's key: kebab-case, singular, the same as the file name | Never |
| `description` | Yes | - | One paragraph in business terms: what one record is and why the service keeps it | Never |
| `synonyms` | No | none | Other words people use for the same thing, as a short list | Nobody uses another word |
| `identity` | Yes | - | What makes one record distinct: a mapping of the four fields below. It's the natural key, which the service enforces unless `judgement` is set | Never |
| `identity.same-when` | Yes | - | What makes two records the same thing, with an example | Never |
| `identity.judgement` | No | none | Only when matching is a judgement call: what decides, and how mistakes are corrected | Matching is exact |
| `identity.referred-to-as` | Yes | - | How people refer to one record, with an example | Never |
| `identity.serves` | No | none | References to the requirements that name this uniqueness | No requirement names it |

### `label`

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `label` | Yes | - | How a person recognises one record wherever something has to name it: text with the record's own properties in it, each a reference in braces | Never |

A room's is `label: "{properties.code} {properties.name}"`, which reads "3.14 Harbour". `identity.referred-to-as` describes how people talk about a record; the label is the one form of it that software can fill in, so the two agree. The label starts with a brace more often than not, and YAML reads a bare leading brace as a mapping, so put it in quotes or a folded block.

- **Text and references, nothing else.** No conditions or fallbacks, and no formatting but the kind below. Every brace belongs to a reference; there's no way to write a literal one.
- **At least one property, all of them the entity's own.** Each reference is written `{properties.<key>}`, or with a format after the key, and names a whole property of this entity. The longer forms a reference can take elsewhere aren't used here, so filling a label takes no resolver. It never names the entity's id or timestamps, a part of a value type or a property of another entity.
- **Every property in it is one the schema returns.** One object type that exposes the entity, and that an operation returns in full, has `id: ID!` and a field for each of them. An operation returns an entity in full directly or inside its payload, page or declared error; one reached only as a link from another entity gives just its `id`, so it doesn't count. A `secret` property is never returned, so it's never in a label. Anything else can be, whoever sets it.
- **A value reads as it does anywhere else, unless the label gives it a format.** With none, whatever shows the label writes it as it writes that property. A link reads as the linked record's own label, or as its id when that label can't be had or is empty. Labels never go round in a circle: a room's label can't hold a link whose label leads back to a room's.
- **A date, a time or a number can have a format,** written as in an [ICU message](https://unicode-org.github.io/icu/userguide/format_parse/messages/): `{properties.<key>, <type>, <style>}`. Give one when the full value says more than people need to tell records apart. `{properties.joined-at, date, ::yMMM}` reads "Dec 2026".
  - `date` goes with a property whose type is `date` or `date-time`, `time` with a `date-time`, and `number` with a `whole-number` or `decimal`. No other type takes a format, a scalar based on one of these included.
  - A date or time has the style `short`, `medium`, `long` or `full`, or `::` and the parts to show: `y` year, `M` month, `d` day, `E` weekday, `j` hour as the reader's language has it, `h` or `H` hour of 12 or 24, `m` minute, `s` second, `z` time zone. Repeating a letter changes its width: `MMM` is "Dec", `MMMM` "December". The language decides the order and what goes between. Each letter is in one run, and a property whose type is `date` takes only the first four.
  - A number has the style `integer` or `percent`, or `::` and an [ICU number skeleton](https://unicode-org.github.io/icu/userguide/format_parse/numbers/skeletons.html) that [FormatJS](https://formatjs.github.io/docs/intl-messageformat/) reads, such as `::.00` or `::currency/CAD`. Its words are written out, as `percent` and not `%`, and `scale/` isn't one of them.
  - Whatever fills the label writes it in the reader's language, and a `date-time` in their time zone. A value the format can't write reads as it would with none.
  - A format changes only how a value looks. The label's level, and how a filled label is handled, stay the same. Leave out no part that people need to tell two records apart.
- **An empty property adds nothing,** and the text around it stays, so build the label from required properties where you can. A property is empty when it has no value or its text is only whitespace; zero and no are values. When every property in the label is empty, the label is empty, whatever text is left.
- **Whitespace is tidied last.** Once the values are in, any run of spaces, tabs and line breaks becomes one space, and none is left at either end.
- **A label has a sensitivity level, which nobody declares.** It's the strictest of its properties' levels and of the labels of the entities its links point to, followed through, ranking them `none`, `confidential`, `personal`, `sensitive`. The label is untrusted if any of those is. The checker prints both for every label, as a note. [Sensitivity](#sensitivity) says what follows from the level.
- **A filled label is data.** Whatever shows one treats it as plain text, escaped for where it goes, and never as markup, a link target, a template or instructions to a model. The label as written in this file holds no record's data and is safe to hand out.

### `belongs-to`

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `belongs-to` | No | `tenant` | What the record belongs to: `tenant`; `every-tenant`, for records that belong to no tenant and that every tenant reads, see [Shared by every tenant](#shared-by-every-tenant); `global`, only for reference data copied to every tenant; or a reference to the entity this one is a part of (`entities.room`), which lists this entity in its `boundary.owns`. Every entity belongs to a tenant by default, even in a single-user service | It's the tenant |

### `written-by`

Only for an entity with `belongs-to: every-tenant`, and then always, with all three fields. A role is a value of the schema's `Role` enum, written as it is there (`[STAFF, FACILITIES]`).

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `add` | Yes | - | Who may add a record: a list of roles, `everyone` or `nobody` | Never |
| `change` | Yes | - | Who may change one: a list of roles, or `nobody` | Never |
| `remove` | Yes | - | Who may remove one: a list of roles, or `nobody` | Never |

### `properties`

A mapping keyed by property, most important first. Each property has these fields.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `meaning` | No | - | What the property holds | The name says it |
| `type` | Yes | - | A built-in or a reference; see [Types](#types) | Never |
| `values` | With `one-of` | - | The allowed values, kebab-case, as a list | The type isn't `one-of` |
| `required` | No | `false` | `true` when every record has a value | A record can lack it |
| `default` | No | none | The value a new record gets when none is given | There's none |
| `set-by` | No | `user` | Who gives the value: `user`, a caller; `system`, the service; `ai`, a model using judgement; `outside`, another system; `calculated`, derived from other properties by the rule in `calculated`. A `system`, `calculated` or lifecycle-typed property is never an operation input | A caller gives it |
| `provider` | With `set-by: ai` | - | A reference to the model provider that sets it, a file in the solution's `spec/model-providers/` (`room-booking:model-providers.models-eu`). It must be approved for every input's sensitivity level; see [Properties set by AI](#properties-set-by-ai) | `set-by` isn't `ai` |
| `inputs` | With `set-by: ai` | - | References to this entity's properties sent to the model, as a list (`[properties.name, properties.notes]`) | `set-by` isn't `ai` |
| `calculated` | With `set-by: calculated` | - | A mapping: `rule`, how the value is derived; `examples`; `when`, `always` or `at <business event>` for a value fixed at one moment | `set-by` isn't `calculated` |
| `changeable` | No | `true` | `false` when the value is set once and never changes | It can change |
| `limits` | No | none | A mapping: `range` (`1 to 500`) and `format`, the shape text must have. When a requirement names the limit, make a scalar instead, so the rule can carry `serves` | The type's own limits are enough |
| `sensitivity` | No | `none` | One of the five levels in [Sensitivity](#sensitivity): `personal`, `sensitive`, `confidential` or `secret`. Declared whenever it isn't `none`, whatever the stakes | It's `none` |
| `sensitivity-category` | With `personal` or `sensitive` | - | What kind of personal or sensitive data it is: contact, health, government ID, ... | The level is `none`, `confidential` or `secret` |
| `untrusted` | No | `false` | `true` for free text written by outsiders, such as a name typed in chat, and for every property set by AI | Nobody outside writes it |

### `boundary`

Only for an entity that owns parts: entities whose `belongs-to` names it. Leave the whole section out otherwise.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `owns` | Yes | - | References to the entities that are parts of this one (`entities.booking`), each with `belongs-to` pointing back | Never, once the section exists |
| `together` | No | none | What must change in one transaction, across this entity and its parts | Each record changes on its own |

### `lifecycles`

A mapping keyed by lifecycle. Each lifecycle is held by one property of this entity whose `type` is `lifecycles.<key>`. See also [How lifecycles work](#how-lifecycles-work).

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `starts` | Yes | - | The state a new record is in, as a reference: `states.held` | Never |
| `states` | Yes | - | A mapping of each state to a one-line meaning | Never |
| `transitions` | Yes | - | A mapping keyed by transition, each named as a business event (`confirm`, `cancel`), never as an operation | Never |
| `transitions.<key>.from` | Yes | - | The state, or list of states, the record leaves, each as `states.<key>` | Never |
| `transitions.<key>.to` | Yes | - | The state it enters, as `states.<key>` | Never |
| `transitions.<key>.after` | No | none | For a transition that happens on its own, with no operation: when, such as `15 minutes` after entering `from` | An operation runs it |
| `transitions.<key>.serves` | Yes | - | References to the requirements this transition meets | Never |
| `final` | No | none | States a record never leaves, as a list of `states.<key>` | No state is final |
| `serves` | No | none | References to requirements met by the lifecycle's shape rather than by one transition: its final states, or a transition that deliberately doesn't exist | Each requirement is met by one transition |

### `rules`

A mapping keyed by rule: what must hold over records of this entity, in domain language. An entity spec holds only rules the service makes true, for every record, whoever wrote it, so anything reading the service's data can rely on them. A rule another component enforces, such as naming rules a skill applies before it calls the service, fails that test: the service never checks it, so a different caller can break it. It stays out of this file, so each rule has one owner and one copy, and anything downstream must not rely on it and has to guard against data that breaks it.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `rule` | Yes | - | The rule in domain language, with references in braces | Never |
| `scope` | No | `record` | What the rule ranges over: `record`, one record on its own; `records`, several records of this entity; `entities`, records of more than one entity | One record on its own |
| `strictness` | No | `never` | `never`: the rule is never violated, so a write that would break it is refused. `warning`: it can be broken, and a break is reported | It's never violated |
| `certainty` | No | `exact` | `exact`: the service can tell whether it holds. `judgement`: telling is a judgement call | It's exact |
| `holds` | No | - | An example that satisfies the rule | The wording leaves no doubt |
| `breaks` | No | - | An example that violates it | The wording leaves no doubt |
| `serves` | Yes | - | References to the requirements the rule meets | Never |

### `definitions`

A mapping keyed by definition: named conditions and measures that queries evaluate, such as a room being `free` for an interval. A filter equal to one lifecycle state isn't a definition; a query takes the state as an argument.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `kind` | Yes | - | `condition`, true or false of a record, or `measure`, a value worked out from records | Never |
| `definition` | Yes | - | What it means, in domain language | Never |
| `examples` | No | - | Cases that show the edges | The definition leaves no doubt |
| `as-of` | No | `false` | `true` when it can be asked as of a past date, so the service keeps what that takes | It's only asked about now |
| `serves` | Yes | - | References to the requirements it meets | Never |

### `history`

How long records live and what's kept about them. Leave the whole section out when every default applies, which is most entities. The solution spec's `stakes` never adds anything here by itself; it changes what the agent asks. When stakes are high and an entity's change history or retention would plausibly matter, the agent asks one question with a recommendation, and a yes goes here with a one-line `why`, so the choice traces to a decision. Personal data sets a floor whatever the stakes: an entity with a `personal` or `sensitive` property always states `retention`, unless the only person the data is about is the user keeping it for themselves. Then the section stays out and the run's summary says so.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `changes` | No | `false` | `true` keeps a history of every change to a record | No history is needed |
| `retention` | No | kept until removed | How long records are kept, and what ends that | Records are kept until removed, and no property is personal or sensitive |
| `erasure` | No | `delete` | What erasing a person's data does to a record: `delete` it, or `anonymize` it, keeping the record with its personal properties replaced | Erasure deletes |
| `erasure-properties` | With `anonymize` | - | The properties `anonymize` replaces | `erasure` isn't `anonymize` |
| `why` | No | - | One line: the stakes decision that led to `changes` or `retention`. The only rationale the format holds; see [No paper trail](#no-paper-trail) | No stakes question led to the section, such as when `retention` is there only because a property is personal |

## Types

A `type` is one name: a built-in or a reference. The built-ins are a closed set: `short-text`, `long-text`, `whole-number`, `decimal`, `yes-no`, `date`, `date-time` and `one-of`, which takes `values`. A built-in's name is the whole type; nothing else is declared about it.

| Reference | Means |
| --- | --- |
| `lifecycles.<key>` | A lifecycle of this entity. The property declares nothing else; see [Lifecycle-typed properties](#lifecycle-typed-properties) |
| `entities.<entity>` | A link to another entity in this service |
| `scalars.<scalar>` | An app scalar, from `spec/scalars/<scalar>.yaml` |
| `value-types.<value-type>` | An app value type, from `spec/value-types/<value-type>.yaml` |
| `<package>:scalars.<scalar>` or `<package>:value-types.<value-type>` | A scalar or value type of another package, by that package's name (`contact-formats:scalars.email`). The checker checks that it resolves to a scalar or value type file and reads nothing in it |
| `<service>:entities.<entity>` | Another service's entity. Not in this version: the checker reports it as an error |

Each type maps mechanically to a GraphQL type in the schema and a column type in Postgres, so a file says nothing about either.

A property holds one value, never a list. A link holds one record, so a record that relates to many records of another entity, such as a booking's attendees, gets an entity of its own (`attendee`) with a link to each side. That entity is where the relationship's own properties, rules and lifecycle go, such as an attendee's response.

## Sensitivity

Each property has one level, and the level says how the framework handles the value, so it's declared whenever it isn't `none`, however low the stakes: the guarantees only work on properties that carry it.

| Level | What it is |
| --- | --- |
| `none` (default) | Everything else |
| `personal` | About an identifiable person: names, contact details, notes about someone, a person's salary |
| `sensitive` | Personal data whose leak does serious harm: health, biometric, genetic, ethnicity, religion, political views, union membership, sexual orientation, criminal records, government IDs, financial account details, precise location |
| `confidential` | Business data that isn't about a person: pricing, contracts, unreleased financials |
| `secret` | Credentials the app stores: API keys, access tokens, webhook secrets |

What the framework does with each level:

- `none`: written to logs, errors and diagnostics as is; sent to any approved model provider; copied to analytics; returned by reads; untouched by erasure.
- `personal`: redacted from logs, errors and diagnostics; sent only to providers approved for it; masked in the analytics copy; returned by reads; erased with the entity's `erasure` setting, so the entity states `retention`.
- `sensitive`: redacted from logs, errors and diagnostics; sent only to providers approved for it; excluded from analytics; returned by reads; erased with the entity's `erasure` setting, so the entity states `retention`.
- `confidential`: redacted from logs, errors and diagnostics; sent only to providers approved for it; copied to analytics marked confidential; returned by reads; untouched by erasure.
- `secret`: never written to logs, never sent to a model, never copied, never returned, so write-only; stored encrypted with a key held outside the database; untouched by erasure.

A filled [label](#label) above `none` doesn't go into logs, errors or diagnostics, which use the record's id instead. It goes into a message only if the recipient could read, under their own rights, every property in it and in the labels of the records it links to.

The stricter level wins: a person's salary is `personal`, not just `confidential`. Free text gets the level of the worst thing it's likely to hold: a notes field about customers is `personal`. `personal` and `sensitive` take a `sensitivity-category`, so the spec answers "where do we hold health data?" and a breach report knows what leaked.

Out of scope for the framework, each with its own compliance regime: card data (PCI), health records under HIPAA, children's data, export-controlled data and legally privileged material. A property that would hold one of these is a finding against the solution spec, not a level.

## Rules that span sections

### Shared by every tenant

Most records are walled off in one tenant. An entity with `belongs-to: every-tenant` is the exception: there is one set of its records, they belong to no tenant, and a caller of any tenant can read all of them. `written-by` says who may write them:

```yaml
belongs-to: every-tenant
written-by:
  add: everyone
  change: [FACILITIES]
  remove: nobody
```

- **It holds whatever the service's code does.** The database enforces `written-by`, so a role it leaves out can't write a record even through a faulty operation. That goes for a tenant's own owner or admin: running a tenant gives nobody a say over what all of them read, so such a role writes only when it's named here, and the checker notes it. `everyone` is any caller of any tenant, whatever their roles. Changing and removing have no `everyone`: one tenant's callers would be rewriting what all the others read.
- **`@allow` agrees with it.** A mutation allows only roles that `written-by` lets do what it does: `add` for an entity in its `creates`, `change` for one whose property is in its `changes` or whose transition is in its `performs`, or of which it takes the record's ID and a new value for a property, `remove` for one in its `removes`. `nobody` means no operation does it at all; such records are put in, changed or taken out straight in the database.
- **A role is held in a tenant, but its writes reach all of them.** Whoever hands out the role in any one tenant decides for all. Name a role here only when everyone who holds it, in any tenant, should have that power.
- **Nothing says who added a record,** or from which tenant. With `add: everyone`, one tenant's text is in front of all the others, and nobody can tell whose it is. If readers should see that, declare a property for it, and every tenant sees it. With `history.changes`, what a record held is kept in a history every tenant reads.
- **Every tenant reads every property the schema returns,** so the checker notes each `personal`, `sensitive` or `confidential` one. Text that anyone may add comes from outside for whoever reads it, so mark it `untrusted`.
- **Its rules, definitions and calculated values are about shared records only.** A caller sees one tenant's records, so "no booking of it" would mean something else in each tenant. A rule about a tenant's records belongs to the tenant's entity.
- **Its identity is across all tenants.** Two tenants adding the same thing clash, where an entity that belongs to a tenant is only compared within that tenant.
- **Links go one way.** A tenant's record can link to a shared one. A shared record links only to shared ones, never to a tenant's or to `global` data.
- **It's never a part and has no parts,** so it has no `boundary` and no entity's `belongs-to` names it.
- **Removing one never changes a tenant's records.** Any link to it blocks the delete, from every tenant. A merge moves only the links of shared records, so the record that goes can't be removed while a tenant's still links to it. It takes `remove` on this entity, and `change` on each shared entity whose links it moves.
- **Only a caller changes one.** Its lifecycles have no transition with `after`, since nobody's role would allow it.

`global` is different: fixed reference data, such as a list of countries, that is the same for every tenant and that the service only reads. Use `every-tenant` when an operation adds, changes or removes records, or when their history is kept.

An entity that already exists becomes `every-tenant` or `global` only when the person has said yes to that change: what was private to a tenant can then be read by every tenant, and that can't be taken back. The yes is a `told` entry for the entity in the provenance record, made for this change, and `goes-ahead.mjs` waits without it.

### How lifecycles work

A lifecycle is a property's set of states and the moves between them. It's declared once under `lifecycles` and held by one property whose `type` is `lifecycles.<key>`; its states become a GraphQL enum. `states` is a mapping so that each state carries its meaning; a bare list tells a reader nothing to check. A transition is named as the business event (`confirm`), not as the operation that runs it (`confirm-booking`). The schema has exactly one mutation per transition, naming it in `performs`; the transition's `from` is that mutation's precondition, and the schema reports a record in the wrong state with one error type pointing at the transition. A transition with `after` happens on its own; a mock built from the schema can't exercise it, so the run's summary says when there are any. A state in `final` is never left: no transition has it in `from`, and the mutation that moves a record into it is `DESTRUCTIVE`. The lifecycle's own `serves` is for requirements its shape meets: `book.confirm` says a confirmed booking can't be confirmed again, and the lifecycle meets that by having no such transition.

### Identity is the one home for uniqueness

Uniqueness that a requirement names is the entity's `identity` and nothing else: no field on the property under `limits`, no rule restating it. `identity.serves` names the requirement. The mutation that creates the entity lists `entities.<entity>.identity` in `enforces` and reports a clash with an error type pointing at it. An identity with `judgement` isn't enforced mechanically: the file says what decides and how mistakes are corrected. When two records are merged, links to the one that goes move to the one that stays; see [Deletes and merges](#deletes-and-merges).

### Deletes and merges

A property says nothing about what happens when the record it links to is deleted or merged. The framework decides from the shape of the spec:

- **A part goes with its whole.** An entity whose `belongs-to` names another is deleted with it, so neither file says so.
- **Any other link blocks the delete.** A record can't be deleted while another entity's record links to it.
- **A reaction is a transition.** When a record should change because one it links to was closed, such as bookings cancelled when their room is withdrawn, that's a transition in the linking entity's lifecycle, served by the requirement that asks for it.
- **A merge moves the links,** except a tenant's links to a [shared](#shared-by-every-tenant) record. When two records of an entity whose identity has `judgement` turn out to be one, every link to the record that goes moves to the record that stays.

### `serves`

`serves` is a list of references to requirements, each starting with the solution's name (`room-booking:requirements.book.confirm`), allowed on `identity`, a lifecycle, a transition, a rule, a definition, a scalar rule and a value type rule, and nowhere else. Every transition, rule, definition, scalar rule and value type rule has a non-empty one: a rule nobody asked for isn't written, and the framework's own guarantees aren't declared, so nothing in a file is unserved. The one exception is what the person asks for directly in a `modify`, which no solution's requirement names: it has `serves: []`, and its entity's or type's provenance entry is `told` or `built-on`. In a `build`, every one is on the component's `requirements` list in the solution spec. In a `modify`, ones from an earlier solution stay as they are. Every one has to resolve either way, so each solution named is in `spec-locations.yaml`. A requirement the service meets as a whole, such as who may call what, is served on the schema, not here.

### Lifecycle-typed properties

A property whose type is `lifecycles.<key>` is always required, starts in the lifecycle's `starts` state and is set by the service. Write none of that on it: no `required`, `default` or `set-by`. Beyond `type`, it has `meaning` only when the name doesn't say it. Like a `system` or `calculated` property, it is never an operation input.

### Properties set by AI

A property with `set-by: ai` is filled by a model the service calls itself, so it names its `provider` and its `inputs`. The provider is one the solution has approved: a file in the solution's `spec/model-providers/`, carrying its file name in its `model-provider` field and referenced as `<solution>:model-providers.<name>`. Each input is a reference to a property of the same entity, `properties.<name>`. The agent never writes a provider spec; if none fits, which provider to use, or whether to leave the property out, is a question for the person. The model's output is untrusted text with the level of its most sensitive input, so the property is `untrusted: true` and its `sensitivity` is at least the highest of its inputs' levels, ranking them `none`, `confidential`, `personal`, `sensitive`. A `secret` property is never an input. An operation that calls a model itself declares the same two things in the schema with `@calls`; see the [operation spec format](operation-spec-format.md#other-directives).

## Example entity

`spec/entities/booking.yaml` from the example service, which keeps bookings of an office's meeting rooms. The rest of that service is in [example/room-booking-service](example/room-booking-service); its `room.yaml` shows `boundary`, a `definitions` section, a scalar-typed property and a scalar of another package. Beside it are the solution it serves, [example/room-booking](example/room-booking), the package it takes a scalar from, [example/contact-formats](example/contact-formats), and the `spec-locations.yaml` that says where both are.

```yaml
format: https://github.com/clarabstract/spec-component/blob/v0.8/references/entity-spec-format.md
entity: booking
description: >
  A room held for one span of time by a member of staff. A booking
  is made as a hold and confirmed later; until it starts, it can be
  cancelled.
identity:
  same-when: >
    Two bookings are the same when they are of the same room and
    start at the same moment: room 3.14 at 10:00 on 7 Nov is one
    booking, however many times it is asked for.
  referred-to-as: >
    By room and start: "Room 3.14 Harbour at 10:00 on 7 Nov".
label: "Room {properties.room} at {properties.start}"
belongs-to: entities.room
properties:
  room:
    type: entities.room
    required: true
  start:
    type: date-time
    required: true
    changeable: false
  end:
    type: date-time
    required: true
    changeable: false
  holder:
    meaning: the caller who made the booking
    type: short-text
    set-by: system
  status:
    type: lifecycles.status
lifecycles:
  status:
    starts: states.held
    states:
      held: made, not yet confirmed; the slot is taken
      confirmed: the holder has confirmed they will use the room
      cancelled: given up before it started; the slot is free
    transitions:
      confirm:
        from: states.held
        to: states.confirmed
        serves: [room-booking:requirements.book.confirm]
      cancel:
        from: [states.held, states.confirmed]
        to: states.cancelled
        serves: [room-booking:requirements.cancel.until-start]
    final: [states.cancelled]
    serves: [room-booking:requirements.book.confirm]
rules:
  no-overlap:
    rule: >
      No two held or confirmed bookings of the same
      {properties.room} overlap in time, even when made at the same
      moment.
    scope: records
    holds: room 3.14, 10:00 to 11:00 and 11:00 to 12:00
    breaks: room 3.14, 10:00 to 11:00 and 10:30 to 11:30
    serves:
      - room-booking:requirements.book.no-overlap
      - room-booking:requirements.integrations.hold-then-plan
  valid-slot:
    rule: >
      A booking's {properties.end} is after its {properties.start},
      and the two are at most a day apart.
    holds: 10:00 to 11:00
    breaks: 11:00 to 10:00; 10:00 on Monday to 11:00 on Tuesday
    serves: [room-booking:requirements.book.valid-slot]
  not-started:
    rule: A booking can change only before its {properties.start}.
    serves: [room-booking:requirements.cancel.until-start]
```

## Scalar file

A scalar is a named kind of value with rules of its own, which every property of that type shares: a room code, an order number. It has one file at `spec/scalars/<scalar>.yaml`, and becomes a GraphQL custom scalar and a Postgres domain with CHECK constraints, so its rules hold wherever the value appears. Make one when a requirement names the shape of a value, so the rule has a home with `serves`; a limit no requirement names is `limits` on the property. A scalar with no rule would be an alias of its base, and there are no aliases.

| Field | Required | Holds |
| --- | --- | --- |
| `format` | Yes | This version's link, as the first field |
| `scalar` | Yes | The key: kebab-case, the same as the file name |
| `base` | Yes | The built-in it refines: any from [Types](#types) except `one-of` |
| `description` | Yes | One paragraph: what the value is, in business terms |
| `rules` | Yes | A mapping keyed by rule, with at least one. Each has `rule`, `holds`, `breaks` and `serves`, as an entity's rule does; `scope`, `strictness` and `certainty` don't apply |

## Example scalar

`spec/scalars/room-code.yaml` from the same service.

```yaml
format: https://github.com/clarabstract/spec-component/blob/v0.8/references/entity-spec-format.md
scalar: room-code
base: short-text
description: >
  A room's code as facilities label it: the floor number and the
  room number on that floor, separated by a dot.
rules:
  floor-dot-room:
    rule: A code is a floor number, a dot and a room number.
    holds: "3.14"
    breaks: "314"
    serves: [room-booking:requirements.rooms.code-format]
```

## Value type file

A value type is a compound value with parts, such as money or an address, defined the same way as a scalar and used by naming it as a property's `type`. It has one file at `spec/value-types/<value-type>.yaml`, and becomes a GraphQL object type and input type plus a Postgres composite type with CHECK constraints, so its rules hold wherever the value appears. A value type that several services need belongs in a package they share and is referenced by that package's name, so an app defines one only for a compound value of its own. How a value is used, who sets it, whether it's calculated, its sensitivity and whether it's untrusted, belongs to the entity property that holds it, never to its parts.

| Field | Required | Holds |
| --- | --- | --- |
| `format` | Yes | This version's link, as the first field |
| `value-type` | Yes | The key: kebab-case, the same as the file name |
| `description` | Yes | One paragraph: what the value is, in business terms |
| `properties` | Yes | A mapping keyed by part, each with `type` (a built-in other than `one-of`, a scalar or another value type; never a link to an entity or a lifecycle), `required` (default `false`), `meaning` when the name doesn't say it, and `limits` as an entity property has them. Nothing else: no `set-by`, `sensitivity` or `untrusted` |
| `rules` | No | A mapping keyed by rule, spanning the parts. Each has `rule`, `holds`, `breaks` and `serves`, as a scalar's rule does |

An illustration of the shape, not from the example service, which needs no value type:

```yaml
format: https://github.com/clarabstract/spec-component/blob/v0.8/references/entity-spec-format.md
value-type: money
description: >
  An amount in one currency, as it appears on a price or a bill.
properties:
  amount:
    type: decimal
  currency:
    meaning: the ISO 4217 code of the currency
    type: short-text
    limits:
      format: three upper-case letters
rules:
  both-or-neither:
    rule: >
      {properties.amount} and {properties.currency} are both set or
      both empty; an amount without a currency means nothing.
    holds: 12.50 EUR
    breaks: 12.50 with no currency
    serves: [shop:requirements.pay.priced-in-one-currency]
```

## No paper trail

The format has no place for a decisions log, an open-questions section, a `why` on a rule, a note of what changed and why, a source for a field or a marker that something was inferred. The spec holds what was approved, not how it was reached. Inferences, provisional decisions and unresolved points are reported in the run's approval summary, and again in its closing report with a `path:line` citation into the written files; they stay in the chat. The rationale for a `modify` lives in that run's approval summary and in the commit, and versions come from the breaking-change process. The one exception is `history.why`: one line that ties a change history or a retention period to the stakes question that led to it. An agent that knows an earlier form of this spec, with `decisions` and `open-questions` sections, a `why` under each rule, a field on a rule naming who enforces it, a uniqueness limit on a property, an `on-delete` or `on-merge` on a link or an `on-delete` on the boundary, doesn't add them back; the checker rejects them as unknown fields.

## Checks

The checker, `node <skill>/scripts/check-spec.mjs <spec folder> [--component <reference>] [--modify]`, prints one line per finding as `CHECK: message (file:line)`, errors first, and exits 1 on any error. The spec folder has to be named `spec`. `--component` is a reference to the service's component in the solution spec, `<solution>:solution-spec.components.<key>`; one that doesn't resolve to a component ends the run with exit code 2. Every reference is followed to the file and line it names, in this service or outside it, and files are cited relative to the spec folder checked. From a solution the checker reads the component's `requirements` list, the names of the files in `findings/`, and three fields of each provider file a `provider` names. It opens a requirement file only to find its `Feature:` line and prints nothing from it. A `.draft.` file shadows its final namesake: when both `booking.draft.yaml` and `booking.yaml` exist, the draft is checked and the final ignored, a draft with no final is checked on its own, findings cite the draft's file name, and a closing `Drafts` note lists the draft files present. On the YAML files it runs:

- **Findings**, with `--slices` or `--component`: the package's own `findings/` is empty or absent. With `--component`, a file in the solution folder's `findings/` is an error when it names this component, a requirement it has or a connection of it, by reference, and when it names no component at all, because then everyone waits until the planner says whom it touches. One that names only others is a note: it holds this component back only if it relies on one of them.
- **Valid YAML:** each file parses; one that doesn't gets no other check.
- **Format links:** each `format` points at a fixed version of this reference, judged by shape: a tag segment, never a branch.
- **Fields:** each file has only the fields above, with the required ones present; `entity`, `scalar` or `value-type` matches the file name without `.draft`; `values` only with `one-of`; `calculated` only with `set-by: calculated`; `provider` and `inputs` with `set-by: ai` and only then; a property set by AI has `untrusted: true` and a `sensitivity` at least the highest of its inputs'; `sensitivity-category` only with `sensitivity: personal` or `sensitive`; `erasure-properties` only with `erasure: anonymize`; `why` only with `changes` or `retention`; `starts`, every `from` and `to` and every `final` is `states.<key>` for a state of the same lifecycle; a lifecycle-typed property declares none of `required`, `default` or `set-by`; a value type part's type is a built-in other than `one-of`, a scalar or another value type, never a link to an entity or a lifecycle; `inputs` are properties of the same entity, and a property set by AI never lists itself.
- **Labels:** every entity has a `label`; it holds at least one reference and no stray brace; every reference in it is `{properties.<key>}` for a property of the same entity, never a `secret` one, and a format after the key can be read and goes with the property's type; labels that hold links don't lead back to themselves; and, against the schema, one object type that exposes the entity, has an `id` and is returned by an operation has a field for every property in it. A note gives each label's sensitivity level and whether it's untrusted.
- **References:** every `{...}` reference in text resolves; every `type` resolves to a lifecycle of this entity, an entity, scalar or value type of this service, or a scalar or value type of another package; every `serves` item resolves to a requirement. One that resolves to the wrong kind of thing is reported with what it is, and a bare name that is a file of this service gets the folder to write.
- **Names:** one namespace across entities, scalars, value types and section keys, including the reserved GraphQL names and suffixes; `belongs-to` and every `boundary.owns` item resolve to entities of this service, and each `belongs-to` matches the parent's `boundary.owns`, and vice versa.
- **Shared**, for an entity with `belongs-to: every-tenant`: it has a `written-by`, which no other entity has; each field is a list of roles with none twice, `nobody`, or for `add` `everyone`; each role is a value of `Role`; every mutation's `@allow` holds only roles that `written-by` lets do what its `creates`, `changes`, `performs` and `removes` say; its links, rules, definitions and calculated values name only shared entities; it has no `boundary` and no entity is a part of it; none of its transitions has `after`. A note gives each role in it named like a tenant's owner or admin, each `personal`, `sensitive` or `confidential` property, and each one a user sets that anyone may add, whose type is text or a scalar of this service based on text, and that isn't `untrusted`.
- **Operations**, against the schema: every transition without `after` is performed by exactly one mutation, and a mutation that removes a record or moves one into a final state is `DESTRUCTIVE`.
- **Model calls:** every `provider` resolves to a file in a `spec/model-providers/` folder whose `model-provider` field matches the file name; every input's sensitivity level is `none` or in the provider's `approved-for` list; `secret` never passes; the provider's `approval.review-by` date isn't in the past.
- **Nothing extra:** every transition, rule, definition, scalar rule and value type rule has a non-empty `serves` (an empty one is an error in a `build`, a note with `--modify`); with `--component`, every `serves` item is on the component's `requirements` (the same).
- **Coverage**, with `--component`: every requirement on the component resolves and appears in at least one `serves`, in these files or in the schema.
- **Width:** every line within 70 columns, except a URL or a reference on a line of its own.

The schema-side checks in the [operation spec format](operation-spec-format.md) read these files too: every `@spec` reference resolves here to the right kind of key, every enum that mirrors a lifecycle or a `one-of` property matches its states or `values`, and a value type's object and input types mirror its parts. The agent checks for itself that nothing in a file contradicts the component's `does-not` or a no-go, and that every rule belongs to this service.

## Left out of this version

- Archiving as an alternative to deleting: removing a record deletes it.
- Keeping a record and clearing its link when the linked record is deleted: see [Deletes and merges](#deletes-and-merges).
- Merging two shared records while a tenant's record links to the one that goes. Parts of a shared entity, transitions of one that happen on their own, and records shared by some tenants but not all.
- The tenant as an entity: it's what records belong to, never a record of its own.
- Another service's entity as a type: a link to `<service>:entities.<entity>` is an error in this version.
- Shared packages: a scalar or value type of another package can be referenced, but how such a package is written, versioned and checked isn't set. The example's `contact-formats` shows only the shape, and its rule has no `serves`.
- Common formats: there is no reserved prefix, so a `std.` type no longer resolves. Which packages hold email, URL, duration and money isn't decided; until it is, an app defines the ones it needs.
