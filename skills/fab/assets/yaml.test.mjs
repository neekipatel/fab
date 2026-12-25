import assert from 'node:assert/strict';
import test from 'node:test';

import { parseYaml, YamlError } from './yaml.mjs';

test('block mappings, sequences, and sequence items that are mappings', () => {
  const doc = parseYaml(`
# comment
name: issue-to-pr   # trailing comment
stages:
  feature:
    skill: create-feature
    done:
      - output: prd
        field: Status
        is: Ready
      - { output: prd, field: Plan Version, is: "{plan.Version}" }
    to: plan
list:
- a
- b
`);
  assert.deepEqual(doc, {
    name: 'issue-to-pr',
    stages: {
      feature: {
        skill: 'create-feature',
        done: [
          { output: 'prd', field: 'Status', is: 'Ready' },
          { output: 'prd', field: 'Plan Version', is: '{plan.Version}' },
        ],
        to: 'plan',
      },
    },
    list: ['a', 'b'],
  });
});

test('plain scalars stay strings except true, false, and null', () => {
  const doc = parseYaml('a: 1.10\nb: true\nc: false\nd: null\ne: ~\nf:\ng: 0.2\nh: "true"\n');
  assert.deepEqual(doc, { a: '1.10', b: true, c: false, d: null, e: null, f: null, g: '0.2', h: 'true' });
});

test('plain scalars keep braces, colons, and hashes that do not start a comment', () => {
  const doc = parseYaml('run: node {skill:exec-implement}/assets/x.mjs --json\nref: acme/api#27\nurl: https://x.test/a:b\n');
  assert.equal(doc.run, 'node {skill:exec-implement}/assets/x.mjs --json');
  assert.equal(doc.ref, 'acme/api#27');
  assert.equal(doc.url, 'https://x.test/a:b');
});

test('quoted scalars and escapes', () => {
  const doc = parseYaml(`a: "line\\nnext \\"q\\" \\u0041"\nb: 'it''s # not a comment'\n"quoted key": v\n`);
  assert.equal(doc.a, 'line\nnext "q" A');
  assert.equal(doc.b, "it's # not a comment");
  assert.equal(doc['quoted key'], 'v');
});

test('block scalars with chomping', () => {
  const doc = parseYaml('lit: |\n  one\n    two\n\n  three\nstrip: |-\n  x\nfold: >\n  a\n  b\n\n  c\nkeep: |+\n  k\n\nend: e\n');
  assert.equal(doc.lit, 'one\n  two\n\nthree\n');
  assert.equal(doc.strip, 'x');
  assert.equal(doc.fold, 'a b\nc\n');
  assert.equal(doc.keep, 'k\n\n');
  assert.equal(doc.end, 'e');
});

test('block scalar keeps # characters', () => {
  const doc = parseYaml('prompt: |\n  Review #1 # keep\n  done\n');
  assert.equal(doc.prompt, 'Review #1 # keep\ndone\n');
});

test('flow collections, nested and across lines', () => {
  const doc = parseYaml('a: [x, "y, z", {k: v, n: [1, 2]}]\nb: {\n  one: 1,\n  two: [a, b],\n}\nc: []\nd: {}\n');
  assert.deepEqual(doc, {
    a: ['x', 'y, z', { k: 'v', n: ['1', '2'] }],
    b: { one: '1', two: ['a', 'b'] },
    c: [],
    d: {},
  });
});

test('plain scalars continue on more-indented lines', () => {
  const doc = parseYaml('prompt: Review the plan\n  and approve it.\nnext: x\n');
  assert.equal(doc.prompt, 'Review the plan and approve it.');
  assert.equal(doc.next, 'x');
});

test('sequence nested under a key at the same indentation', () => {
  const doc = parseYaml('to:\n- stage: a\n  when: x\n- stage: b\n  when: y\n');
  assert.deepEqual(doc, { to: [{ stage: 'a', when: 'x' }, { stage: 'b', when: 'y' }] });
});

test('apostrophes in flow values, comments inside multi-line flow, and the end marker', () => {
  const doc = parseYaml(`to:
  - { stage: docs, when: The request doesn't change code. }
list: [ a,  # first
  b,        # second
]
...
`);
  assert.deepEqual(doc, { to: [{ stage: 'docs', when: "The request doesn't change code." }], list: ['a', 'b'] });
  assert.deepEqual(parseYaml("a: ['it''s', \"q\"]\n"), { a: ["it's", 'q'] });
});

test('empty document and leading document marker', () => {
  assert.equal(parseYaml(''), null);
  assert.deepEqual(parseYaml('---\na: b\n'), { a: 'b' });
});

test('a plain value containing ": " is rejected, as in YAML; quoting it keeps the text', () => {
  const unquoted = 'name: x\ndescription: in one local docs: sync AGENTS.md commit\n';
  assert.throws(() => parseYaml(unquoted), (error) => error instanceof YamlError && /line 2: a plain value cannot contain ": "; quote it/.test(error.message));
  assert.throws(() => parseYaml('- item: value:\n'), /line 1: a plain value cannot contain ": "/);
  const quoted = parseYaml("name: x\ndescription: 'the factory''s docs: sync AGENTS.md commit'\n");
  assert.equal(quoted.description, "the factory's docs: sync AGENTS.md commit");
});

test('rejects what it does not support, with line numbers', () => {
  const cases = [
    ['a: b\n\tc: d\n', /line 2: tabs/],
    ['a: 1\na: 2\n', /line 2: duplicate key "a"/],
    ['a: b\n   c: d\n', /line 2: unexpected indentation/],
    ['a: &x 1\n', /anchors/],
    ['a: [1, 2\n', /unterminated flow/],
    ['a: "open\n', /unterminated double-quoted/],
    ['a: b\n---\nc: d\n', /multiple documents/],
    ['a: {k: v} extra\n', /unexpected text after flow value/],
  ];
  for (const [text, pattern] of cases) {
    assert.throws(() => parseYaml(text), (error) => error instanceof YamlError && pattern.test(error.message), text);
  }
});
