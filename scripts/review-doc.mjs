// A component's contract as a ReviewDoc (the review viewer's renderer-neutral
// page, docs/review-doc.md in review-viewer): the choices to tick first, then
// what the contract offers and which requirements each part serves, then the
// requirements themselves. Services also get one state diagram per entity
// lifecycle (lifecycle-diagram.mjs).

import { lifecycleDiagram } from './lifecycle-diagram.mjs';

const PROVISIONAL = new Set(['own', 'built-on']);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const asList = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
// a reference in prose, which the page links when its item is on the page
const ref = (id) => `{${id}}`;
const local = (s, section) => (String(s).startsWith(`${section}.`) ? String(s).slice(section.length + 1) : String(s));

function originTag(model, key) {
  const p = model.provenance.get(key);
  if (!p || !PROVISIONAL.has(p.origin)) return [];
  return [p.origin === 'own' ? { icon: 'chosen-here', text: 'chosen here', title: 'Chosen here: no requirement says so' } : { text: 'built on what you said' }];
}

// ---- Requirements --------------------------------------------------------

// servedBy: reference -> [{ id, partly, how? }]
function requirementsSection(model, servedBy) {
  const refs = [...new Set([...model.requirements.keys(), ...servedBy.keys()])];
  const items = refs.map((r) => {
    const req = model.requirements.get(r);
    const by = servedBy.get(r) ?? [];
    const tags = [];
    if (req && model.slices.length > 1) tags.push({ text: req.slice });
    if (!by.length) tags.push({ text: 'nothing serves it', tone: 'warn' });
    else if (by.every((b) => b.partly)) tags.push({ text: 'only partly served' });
    if (!req) tags.push({ text: 'not in any slice', tone: 'warn' });
    return {
      id: r,
      kind: 'requirement',
      what: 'a requirement',
      title: req ? req.key : r,
      code: true,
      tags,
      body: req?.statement ?? null,
      fields: by.length ? [{ label: 'Served by', value: by.map((b) => `${ref(b.id)}${b.how ? ` (${b.how})` : ''}${b.partly ? ', partly' : ''}`) }] : [],
      target: { on: r },
      open: !by.length || by.every((b) => b.partly) || !req,
    };
  });
  const open = items.filter((i) => i.open);
  const rest = items.filter((i) => !i.open);
  const served = refs.length - items.filter((i) => !(servedBy.get(i.id) ?? []).length).length;
  return {
    key: 'requirements',
    title: 'Requirements',
    count: refs.length,
    text: `${served} of ${plural(refs.length, 'requirement')} ${served === 1 ? 'is' : 'are'} served.${open.length ? ' The ones that need a look come first.' : ''}`,
    blocks: [{ block: 'items', items: [...open, ...rest], fold: rest.length ? { after: open.length, label: `${open.length ? 'The other ' : 'All '}${plural(rest.length, 'requirement')}, each served` } : null }],
  };
}

function choicesSection(choices, intro) {
  if (!choices.length) return null;
  return {
    key: 'choices',
    title: 'Choices to tick',
    count: choices.length,
    text: `${intro} Accept keeps one. Overrule sends it back, with a comment saying what instead.`,
    blocks: [{ block: 'items', items: choices }],
  };
}

// The header's line about the choices still to tick: the page counts, live, those not rated Skip and not decided, and drops the line when none are left.
const tickFirst = (choices) => (choices.length ? {
  targets: choices.map((c) => c.target.note),
  one: '{n} choice was made here without a requirement saying so: tick it first.',
  many: '{n} choices were made here without a requirement saying so: tick them first.',
} : undefined);

const choiceTags = (p) => [{ text: p.origin === 'own' ? 'chosen here' : 'built on what you said', tone: 'warn' }];

// ---- Libraries -----------------------------------------------------------

function libraryDoc(model) {
  const where = (e) => `${model.contract.replace(/^spec\//, '')}:${e.line}`;
  const cited = model.exports.filter((e) => e.serves.length);
  const helpers = model.exports.filter((e) => !e.serves.length);
  const servedBy = new Map();
  for (const e of cited) for (const s of e.serves) {
    if (!servedBy.has(s.reference)) servedBy.set(s.reference, []);
    servedBy.get(s.reference).push({ id: e.name, partly: s.partly });
  }
  const shortReq = (r) => model.requirements.get(r)?.key ?? r;

  const choices = model.exports
    .filter((e) => PROVISIONAL.has(model.provenance.get(e.name)?.origin))
    .map((e) => {
      const p = model.provenance.get(e.name);
      return {
        id: `choice:${e.name}`,
        kind: 'provisional',
        what: 'a provisional choice',
        title: e.name,
        code: true,
        tags: choiceTags(p),
        where: where(e),
        body: e.serves.length ? `The values and behaviour of ${ref(e.name)} that callers would notice.` : `${ref(e.name)}, which no requirement asks for by name.`,
        fields: [
          e.serves.length && { label: 'For', value: e.serves.map((s) => `${ref(s.reference)}${s.partly ? ', partly' : ''}`) },
          p.quote && { label: 'You said', value: oneLine(p.quote) },
        ].filter(Boolean),
        codeText: e.declaration,
        codeOpen: true,
        target: { note: e.name, of: e.name },
      };
    });

  const exportItem = (e) => ({
    id: e.name,
    kind: 'export',
    what: 'an export',
    title: e.name,
    code: true,
    tags: [{ text: e.kind }, ...originTag(model, e.name), ...(e.serves.length || e.neededBy.length ? [] : [{ text: 'nothing uses it', tone: 'warn' }])],
    where: where(e),
    fields: e.serves.length
      ? [{ label: 'Serves', value: e.serves.map((s) => `${ref(s.reference)}${s.partly ? ', partly' : ''}`) }]
      : e.neededBy.length ? [{ label: 'Needed by', value: [e.neededBy.map(ref).join(', ')] }] : [],
    codeText: e.declaration,
    target: { on: e.name },
    // names a finding or a reply may use for it: the values of a union type
    // or enum, which have no entry of their own, link here
    refs: e.members ?? [],
  });

  const reqs = new Set(cited.flatMap((e) => e.serves.map((s) => s.reference)));
  const partly = cited.flatMap((e) => e.serves.filter((s) => s.partly)).length;
  const slices = model.slices.map((s) => `\`${s.name}\``).join(', ');
  return {
    title: model.name,
    kicker: 'Library contract',
    kindIcon: 'library',
    status: model.draft ? { text: 'Draft', draft: true } : { text: 'Approved' },
    summary: `${plural(model.exports.length, 'export')}: ${cited.length} serve ${plural(reqs.size, 'requirement')}${slices ? ` from ${slices}` : ''}${partly ? ` (${partly} only partly)` : ''}, and ${plural(helpers.length, 'helper type')} support${helpers.length === 1 ? 's' : ''} them.`,
    summaryLive: tickFirst(choices),
    counts: `${model.contract}${model.provenance.size ? '' : ' · no provenance record'}`,
    sections: [
      choicesSection(choices, 'The spec agent made these choices itself: values and behaviour a caller would notice that no requirement states.'),
      {
        key: 'exports',
        title: 'Exports',
        count: model.exports.length,
        text: `What callers get, with the requirements each export serves (from its \`@spec\` markers).${helpers.length ? ' Helper types follow, folded.' : ''}`,
        blocks: [{ block: 'items', items: [...cited, ...helpers].map(exportItem), fold: helpers.length ? { after: cited.length, label: `${plural(helpers.length, 'helper type')}, used by the exports above` } : null }],
      },
      requirementsSection(model, servedBy),
    ].filter(Boolean),
    aliases: new Map(),
    shortReq,
  };
}

// ---- Services ------------------------------------------------------------

function serviceDoc(model) {
  const servedBy = new Map();
  const serve = (refs, id, how) => {
    for (const r of asList(refs)) {
      if (!servedBy.has(r)) servedBy.set(r, []);
      servedBy.get(r).push({ id, partly: false, how });
    }
  };
  const items = new Map(); // provenance key -> item, for the choices
  const fileOf = new Map();

  // operations, and which perform each transition
  const performers = new Map(); // entities.x.lifecycles.y.transitions.z -> [{ ref, roles }]
  const ops = model.operations.map((o) => {
    serve(o.serves, o.ref);
    for (const p of o.performs) {
      if (!performers.has(p)) performers.set(p, []);
      performers.get(p).push({ ref: o.ref, roles: o.roles });
    }
    const item = {
      id: o.ref,
      kind: 'operation',
      what: 'an operation',
      title: o.name,
      code: true,
      tags: [{ text: o.type === 'Mutation' ? 'command' : 'query' }, ...(o.effect && o.effect !== 'WRITE' ? [{ text: o.effect.toLowerCase(), tone: o.effect === 'DESTRUCTIVE' ? 'warn' : null }] : []), ...originTag(model, o.ref)],
      where: o.line ? `${model.schemaFile.replace(/^spec\//, '')}:${o.line}` : null,
      body: o.description,
      fields: [
        { label: 'Takes', value: o.args.length ? o.args.map((a) => `\`${a}\``).join(', ') : 'nothing' },
        { label: 'Returns', value: `\`${o.returns}\`` },
        { label: 'Roles', value: o.roles.length ? o.roles.map((r) => `\`${r}\``).join(', ') : 'none' },
        o.performs.length && { label: 'Performs', value: o.performs.map((p) => transitionText(p)) },
        o.applies.length && { label: 'Applies', value: o.applies.map(ref) },
        o.requires.length && { label: 'Checks', value: o.requires.map(ref) },
        o.serves.length && { label: 'Serves', value: o.serves.map(ref) },
      ].filter(Boolean),
      target: { on: o.ref },
    };
    items.set(o.ref, item);
    fileOf.set(o.ref, item.where);
    return item;
  });
  serve(model.schemaServes, 'schema', 'the schema as a whole');

  // entities: one section each
  const entitySections = model.entities.map(({ key, rel, data }) => {
    const base = `entities.${key}`;
    const blocks = [];
    const props = Object.entries(data.properties ?? {}).map(([p, v]) => `\`${p}\`: ${propertyText(v)}`);
    const identity = data.identity ?? {};
    serve(identity.serves, base, 'identity');
    const entity = {
      id: base,
      kind: 'entity',
      what: 'an entity',
      title: key,
      code: true,
      tags: originTag(model, base),
      where: rel.replace(/^spec\//, ''),
      body: oneLine(data.description),
      fields: [
        identity['same-when'] && { label: 'Same when', value: oneLine(identity['same-when']) },
        data['belongs-to'] && { label: 'Belongs to', value: ref(data['belongs-to']) },
        props.length && { label: 'Properties', value: props },
      ].filter(Boolean),
      target: { on: base },
      refs: [key],
    };
    items.set(base, entity);
    blocks.push({ block: 'items', items: [entity] });

    for (const [lk, lc] of Object.entries(data.lifecycles ?? {})) {
      const lref = `${base}.lifecycles.${lk}`;
      serve(lc?.serves, lref, 'its shape');
      const perf = new Map();
      for (const [tk, t] of Object.entries(lc?.transitions ?? {})) {
        serve(t?.serves, lref, `\`${tk}\``);
        perf.set(tk, performers.get(`${lref}.transitions.${tk}`) ?? []);
      }
      const life = {
        id: lref,
        kind: 'lifecycle',
        what: 'a lifecycle',
        title: `${key}.${lk}`,
        code: true,
        tags: originTag(model, lref),
        body: `The ${lk} of a ${key}, drawn below.`,
        fields: Object.entries(lc?.transitions ?? {}).length ? [{ label: 'Changes', value: Object.entries(lc.transitions).map(([tk, t]) => `\`${tk}\`: ${asList(t?.from).map((f) => `\`${local(f, 'states')}\``).join(' or ')} to \`${local(t?.to, 'states')}\`${t?.after ? `, on its own ${t.after}` : ''}`) }] : [],
        target: { on: lref },
      };
      items.set(lref, life);
      blocks.push({ block: 'items', items: [life] });
      blocks.push({ block: 'diagram', diagram: lifecycleDiagram(lc, { name: `${key} ${lk}`, performers: perf }) });
    }

    const parts = [];
    for (const [rk, r] of Object.entries(data.rules ?? {})) {
      const rref = `${base}.rules.${rk}`;
      serve(r?.serves, rref);
      const item = {
        id: rref,
        kind: 'rule',
        what: 'a rule',
        title: rk,
        code: true,
        tags: [...(r?.scope === 'records' ? [{ text: 'across records' }] : []), ...originTag(model, rref)],
        body: oneLine(r?.rule),
        fields: [r?.holds && { label: 'Holds', value: oneLine(r.holds) }, r?.breaks && { label: 'Breaks', value: oneLine(r.breaks) }, asList(r?.serves).length && { label: 'Serves', value: asList(r.serves).map(ref) }].filter(Boolean),
        target: { on: rref },
        refs: [`rules.${rk}`],
      };
      items.set(rref, item);
      parts.push(item);
    }
    for (const [dk, d] of Object.entries(data.definitions ?? {})) {
      const dref = `${base}.definitions.${dk}`;
      serve(d?.serves, dref);
      const item = {
        id: dref,
        kind: 'definition',
        what: 'a definition',
        title: dk,
        code: true,
        tags: [...(d?.kind ? [{ text: String(d.kind) }] : []), ...originTag(model, dref)],
        body: oneLine(d?.definition),
        fields: [d?.examples && { label: 'Examples', value: oneLine(d.examples) }, asList(d?.serves).length && { label: 'Serves', value: asList(d.serves).map(ref) }].filter(Boolean),
        target: { on: dref },
      };
      items.set(dref, item);
      parts.push(item);
    }
    if (parts.length) blocks.push({ block: 'items', items: parts });
    return { key: base, title: `Entity: ${key}`, blocks };
  });

  // scalars and value types, in one section
  const values = [...model.scalars.map((s) => ({ ...s, section: 'scalars', noun: 'scalar' })), ...model.valueTypes.map((s) => ({ ...s, section: 'value-types', noun: 'value type' }))].map(({ key, rel, data, section, noun }) => {
    const vref = `${section}.${key}`;
    const rules = Object.entries(data.rules ?? {});
    for (const [, r] of rules) serve(r?.serves, vref);
    const item = {
      id: vref,
      kind: noun.replace(' ', '-'),
      what: `a ${noun}`,
      title: key,
      code: true,
      tags: [{ text: noun }, ...originTag(model, vref)],
      where: rel.replace(/^spec\//, ''),
      body: oneLine(data.description),
      fields: [data.base && { label: 'Base', value: `\`${data.base}\`` }, rules.length && { label: 'Rules', value: rules.map(([rk, r]) => `\`${rk}\`: ${oneLine(r?.rule)}`) }].filter(Boolean),
      target: { on: vref },
    };
    items.set(vref, item);
    return item;
  });

  const choices = [...model.provenance.entries()]
    .filter(([, p]) => PROVISIONAL.has(p.origin))
    .map(([key, p]) => {
      const item = items.get(key);
      return {
        id: `choice:${key}`,
        kind: 'provisional',
        what: 'a provisional choice',
        title: key,
        code: true,
        tags: choiceTags(p),
        body: item ? `${ref(key)}${item.body ? `: ${item.body}` : ''}` : `\`${key}\`, which is not on this page.`,
        fields: [p.quote && { label: 'You said', value: oneLine(p.quote) }].filter(Boolean),
        target: { note: key, of: key },
      };
    });

  const sections = [
    choicesSection(choices, 'The spec agent made these choices itself, or built them on something you said: values, rules and behaviour that no requirement states.'),
    ops.length && { key: 'operations', title: 'Operations', count: ops.length, text: model.description ? oneLine(model.description) : null, blocks: [{ block: 'items', items: ops }] },
    ...entitySections,
    values.length && { key: 'values', title: 'Scalars and value types', count: values.length, blocks: [{ block: 'items', items: values }] },
    requirementsSection(model, servedBy),
  ].filter(Boolean);

  const transitions = model.entities.reduce((n, e) => n + Object.values(e.data.lifecycles ?? {}).reduce((m, l) => m + Object.keys(l?.transitions ?? {}).length, 0), 0);
  const slices = model.slices.map((s) => `\`${s.name}\``).join(', ');
  return {
    title: model.name,
    kicker: 'Service contract',
    kindIcon: 'service',
    status: model.draft ? { text: 'Draft', draft: true } : { text: 'Approved' },
    summary: `${plural(ops.length, 'operation')} over ${plural(model.entities.length, 'entity', 'entities')}${transitions ? `, with ${plural(transitions, 'state change')}` : ''}, serving ${plural(model.requirements.size, 'requirement')}${slices ? ` from ${slices}` : ''}.`,
    summaryLive: tickFirst(choices),
    counts: `${model.schemaFile ?? 'no schema'}${model.provenance.size ? '' : ' · no provenance record'}`,
    sections,
    aliases: new Map(),
  };

  function transitionText(p) {
    const m = /^(entities\.[^.]+\.lifecycles\.[^.]+)\.transitions\.(.+)$/.exec(p);
    return m ? `${ref(m[1])}: \`${m[2]}\`` : ref(p);
  }
}

function propertyText(v) {
  if (!v || typeof v !== 'object') return '';
  const bits = [`\`${String(v.type ?? '?').replace(/^lifecycles\./, 'lifecycle ').replace(/^entities\./, '')}\``];
  if (v.required) bits.push('required');
  if (v['set-by'] && v['set-by'] !== 'user') bits.push(`set by ${v['set-by']}`);
  if (v.changeable === false) bits.push('never changes');
  if (v.sensitivity && v.sensitivity !== 'none') bits.push(String(v.sensitivity));
  return bits.join(', ');
}

// ---- Findings ------------------------------------------------------------
// spec-reviewer's findings (review/findings.yaml): a section of their own,
// first, which the reviewer approves as a list after dismissing what isn't a
// problem; and on each item a finding breaks, a tag and a link to it.

const KIND_TEXT = { code: 'code', spec: 'contract', plan: 'plan' };
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };

function findingItem(model, f, holders) {
  const told = f.breaks ? model.provenance.get(f.breaks) : null;
  const cited = f.cites.filter((c) => c.text != null);
  return {
    id: `finding:${f.id}`,
    kind: 'finding',
    what: 'a finding',
    title: f.id,
    code: true,
    tags: [{ icon: 'finding', text: KIND_TEXT[f.kind] }, { text: f.severity, dot: f.severity }],
    body: f.text,
    fields: [
      f.breaks && { label: 'Breaks', value: holders.get(f.breaks) && holders.get(f.breaks) !== f.breaks ? `\`${f.breaks}\`, in ${ref(holders.get(f.breaks))}` : ref(f.breaks) },
      told?.origin === 'told' && told.quote && { label: 'You said', value: `${oneLine(told.quote)}${told.date ? ` (${told.date})` : ''}` },
      f.solution && { label: 'Solution', value: `\`${f.solution}\`` },
      { label: 'Cites', value: f.cites.map((c) => `\`${c.cite}\`${c.problem ? `: ${c.problem}` : ''}`) },
      f.suggest && { label: 'Suggests', value: oneLine(f.suggest) },
    ].filter(Boolean),
    codeText: cited.map((c) => `${c.cite}\n${c.text}`).join('\n\n') || null,
    codeLabel: cited.length === 1 ? 'The cited lines' : 'The cited lines, by citation',
    codeOpen: true,
    target: { finding: f.id },
  };
}

function findingsSection(model, holders) {
  const r = model.findings;
  if (!r) return null;
  const list = [...r.findings].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const when = [r.mode === 'code' ? 'the code against the contract' : r.mode === 'spec' ? 'the contract against its slices' : null, r.commit ? `at \`${r.commit}\`${r.dirty ? ' with uncommitted changes' : ''}` : null, r.date].filter(Boolean).join(', ');
  return {
    key: 'findings',
    title: 'Findings',
    count: list.length,
    accepts: ['verdict', 'comment'],
    text: list.length
      ? `spec-reviewer checked ${when || 'this component'}. Each finding is agreed unless you dismiss it: dismiss the ones that aren't problems, then approve the list. A comment on a finding goes to whoever fixes it.`
      : `spec-reviewer checked ${when || 'this component'} and found nothing.`,
    blocks: list.length ? [{ block: 'items', items: list.map((f) => findingItem(model, f, holders)) }] : [],
  };
}

// A tag and a link on each item a finding breaks: the item itself, or else
// the nearest item on the page that holds it (a transition's lifecycle).
function markBroken(doc, model) {
  const onPage = new Map();
  for (const s of doc.sections) for (const b of s.blocks ?? []) for (const item of b.items ?? []) {
    if (item.kind !== 'finding' && item.kind !== 'provisional' && !onPage.has(item.id)) onPage.set(item.id, item);
  }
  const holder = (r) => {
    for (let parts = String(r).split('.'); parts.length; parts.pop()) {
      const hit = onPage.get(parts.join('.'));
      if (hit) return hit;
    }
    return null;
  };
  const by = new Map();
  const holders = new Map(); // breaks -> the id of the item on the page that holds it
  for (const f of model.findings?.findings ?? []) {
    const item = f.breaks ? holder(f.breaks) : null;
    if (!item) continue;
    holders.set(f.breaks, item.id); // where the reviewer reads it
    if (!by.has(item)) by.set(item, []);
    by.get(item).push(f);
  }
  for (const [item, fs] of by) {
    item.tags = [...(item.tags ?? []), { text: fs.length === 1 ? 'a finding' : `${fs.length} findings`, tone: 'warn' }];
    item.fields = [...(item.fields ?? []), { label: fs.length === 1 ? 'Finding' : 'Findings', value: fs.map((f) => ref(`finding:${f.id}`)) }];
  }
  return holders;
}

export function contractDoc(model) {
  const doc = model.kind === 'library' ? libraryDoc(model) : serviceDoc(model);
  if (!model.findings) return doc;
  const holders = markBroken(doc, model);
  const section = findingsSection(model, holders);
  // how many findings are still open is the header's live count; the findings section comes first
  doc.sections = [section, ...doc.sections];
  return doc;
}
