'use strict';

// The README's example: the made-up notes app in docs/example and the pictures made from it by
// `npm run docs:example`. These checks keep the README's claims and pictures in step with the code.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { analyze, generateDot } = require('..');

const ROOT = path.resolve(__dirname, '..');
const data = analyze(path.join(ROOT, 'docs', 'example', 'app', 'page.jsx'));
const byName = Object.fromEntries(data.components.map(c => [c.name, c]));

test('the example finds every component the README describes', () => {
  assert.deepEqual(Object.keys(byName).sort(), [
    'Badge', 'EmptyState', 'FilterBar', 'Header', 'NoteCard', 'NotesList', 'NotesPage',
    'Sheet', 'SheetContent', 'SheetFooter', 'SheetTrigger',
  ]);
  assert.deepEqual(byName.FilterBar.state, ['draft']);
  assert.deepEqual(byName.FilterBar.reduxProps, ['notes.filter']);
  assert.deepEqual(byName.FilterBar.actions, ['setFilter']);
  assert.deepEqual(byName.NotesList.reduxProps, ['notes.filter']);
  assert.equal(byName.NotesPage.childPackages.Link, 'next/link');
});

for (const [file, options] of [
  ['example-default.svg', {}],
  ['example-detailed.svg', { redux: true, imports: true, packages: true }],
]) {
  test(`docs/img/${file} shows every box and arrow the current code draws (else run npm run docs:example)`, () => {
    const svg = fs.readFileSync(path.join(ROOT, 'docs', 'img', file), 'utf8');
    const titles = new Set([...svg.matchAll(/<title>([^<]*)<\/title>/g)].map(m => m[1].replaceAll('&#45;', '-').replaceAll('&gt;', '>')));
    const dot = generateDot(data, options);
    const nodes = [...dot.matchAll(/^ {2}"([^"]+)" \[/gm)].map(m => m[1])
      .filter(id => !id.startsWith('legend:'));
    assert.ok(nodes.length > 5);
    for (const id of nodes) assert.ok(titles.has(id), `${id} is missing from docs/img/${file}`);
    // Edges are compared both ways: an arrow the picture lacks, or one it keeps after the code drops it.
    const freshEdges = [...dot.matchAll(/^ {2}"([^"]+)" -> "([^"]+)"/gm)].map(m => `${m[1]}->${m[2]}`).sort();
    const shownEdges = [...titles].filter(t => t.includes('->')).sort();
    assert.ok(freshEdges.length > 0);
    assert.deepEqual(shownEdges, freshEdges, `edges in docs/img/${file} differ from the current code (else run npm run docs:example)`);
  });
}
