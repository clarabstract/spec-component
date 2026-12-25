// A service's operations on the review page: grouped by the entity each is
// about, marked query or command, one argument a line with its entity linked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contractDoc } from '../review-doc.mjs';
import { loadContract } from '../review-model.mjs';

const files = {
  'spec/schema.graphql': `
    type Item @spec(path: "entities.item") { id: ID! name: String! }
    type RemovePayload { id: ID }
    type Query { item(id: ID!): Item version: String! }
    type Mutation {
      removeItem(id: ID!): RemovePayload! @effect(kind: DESTRUCTIVE, idempotent: true) @spec(removes: ["entities.item"])
    }`,
  'spec/entities/item.yaml': 'description: An item.\nidentity:\n  same-when: ids match\nproperties:\n  name: { type: text }\n',
};
const reader = {
  describe: (rel) => rel,
  exists: (rel) => rel in files || Object.keys(files).some((f) => f.startsWith(`${rel}/`)),
  read: (rel) => files[rel],
  list: (rel) => [...new Set(Object.keys(files).filter((f) => f.startsWith(`${rel}/`)).map((f) => f.slice(rel.length + 1).split('/')[0]))]
    .map((name) => ({ name, dir: !(`${rel}/${name}` in files) })),
};

test('operations are grouped by entity, as the admin page groups them', () => {
  const doc = contractDoc(loadContract('thing-service', reader).model);
  const groups = doc.sections.find((s) => s.key === 'operations').blocks;
  assert.deepEqual(groups.map((g) => [g.title, g.items.map((i) => i.title)]), [['item', ['item', 'removeItem']], ['Other', ['version']]]);
  const remove = groups[0].items[1];
  assert.deepEqual(remove.tags.map((t) => t.icon), ['command', 'idempotent', 'destructive']);
  assert.deepEqual(remove.fields.slice(0, 2).map((f) => f.value), [['`id: ID!` {entities.item}'], '`RemovePayload!` {entities.item}']);
  assert.equal(groups[1].items[0].fields[0].value, 'nothing');
});
