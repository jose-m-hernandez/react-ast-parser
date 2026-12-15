'use strict';

// DOT output. Graphviz may or may not be installed where this runs, so these
// tests only read DOT files and never depend on `dot` or SVG output.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture, runCli } = require('./helpers');

function dotFor(t, fixtureParts, expectedStatus = 0, flags = []) {
  const result = runCli(t, [fixture(...fixtureParts), '--graph-only', '--quiet', '--components-only', ...flags]);
  assert.equal(result.status, expectedStatus);
  const dotFile = fs.readdirSync(result.cwd).find(file => file.endsWith('.dot'));
  assert.ok(dotFile, 'a DOT file should be written to the cwd');
  return fs.readFileSync(path.join(result.cwd, dotFile), 'utf8');
}

function edges(dot) {
  return dot
    .split('\n')
    .map((line) => /^\s*"([^"]+)" -> "([^"]+)"(?:;| \[label=(?:""|<<TABLE [^>]+><TR><TD>(.*?)<\/TD><\/TR><\/TABLE>>))/.exec(line))
    .filter(Boolean)
    .map(([, from, to, label = '']) => ({ from, to, label: label.replaceAll('<BR ALIGN="LEFT"/>', '\n') }));
}

function nodes(dot) {
  return dot
    .split('\n')
    .map((line) => /^\s*"([^"]+)" \[label=</.exec(line))
    .filter(Boolean)
    .map((m) => m[1]);
}

test('DOT declares one node per component, in traversal order', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx']);
  assert.ok(dot.startsWith('digraph G {\n'));
  assert.ok(dot.endsWith('}'));
  assert.deepEqual(nodes(dot), ['App', 'TodoList', 'TodoItem', 'Counter']);
});

test('with --props, DOT has one edge per parent -> child, with merged props as the label', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx'], 0, ['--props']);
  const componentEdges = edges(dot).filter((e) => e.from !== 'Redux Store' && e.to !== 'Redux Store');
  assert.deepEqual(componentEdges, [
    { from: 'App', to: 'TodoList', label: 'Props:\nfilter\nonSelect' },
    { from: 'App', to: 'Counter', label: 'Props:\n...spread' },
    { from: 'TodoList', to: 'TodoItem', label: 'Props:\nkey\nitem' },
  ]);
});

test('with --props, DOT shows four prop names and an overflow count only above the limit', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, 'entry.jsx');
  fs.writeFileSync(entry, `
    function PropDemo() {
      return <><Long a b c d e f /><AtLimit a b c d /><Empty /></>;
    }
  `);
  const result = runCli(t, [entry, '--quiet', '--props', '--packages'], cwd);
  assert.equal(result.status, 0);
  const dotFile = fs.readdirSync(cwd).find(file => file.endsWith('.dot'));
  const dot = fs.readFileSync(path.join(cwd, dotFile), 'utf8');
  assert.deepEqual(edges(dot), [
    { from: 'PropDemo', to: 'unresolved:Long', label: 'Props:\na\nb\nc\nd\n+2 more' },
    { from: 'PropDemo', to: 'unresolved:AtLimit', label: 'Props:\na\nb\nc\nd' },
    { from: 'PropDemo', to: 'unresolved:Empty', label: '' },
  ]);
  assert.deepEqual(JSON.parse(result.stdout).components[0].props.Long, ['a', 'b', 'c', 'd', 'e', 'f']);
});

test('with --redux, DOT draws a Redux Store edge per redux prop', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx'], 0, ['--redux']);
  const reduxEdges = edges(dot).filter((e) => e.from === 'Redux Store');
  assert.deepEqual(reduxEdges, [
    { from: 'Redux Store', to: 'App', label: 'user' },
    { from: 'Redux Store', to: 'App', label: 'theme' },
  ]);
  assert.match(dot, /"Redux Store" \[fillcolor="#f1eaff"\]/);
  assert.match(dot, /"Redux Store" -> "App" \[.*>user<.*style=dotted\]/);
  assert.match(dot, /"App" -> "Redux Store" \[.*>addTodo<.*style=dotted\]/);
  assert.match(dot, /Dotted: Redux/);
});

test('DOT shows state text in the node label only for a component with state', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx']);
  assert.match(dot, /State: filter, showDone/);
  assert.match(dot, /State: count/);
  assert.match(dot, /"TodoItem" \[label=<TodoItem>/);
  assert.doesNotMatch(dot, /State: None/);
});

test('the default DOT is left to right with components and render edges only', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx']);
  assert.match(dot, /rankdir=LR;/);
  assert.doesNotMatch(dot, /Redux Store|Props:|subgraph|style=dashed/);
  assert.deepEqual(nodes(dot), ['App', 'TodoList', 'TodoItem', 'Counter']);
  assert.deepEqual(edges(dot).map((e) => `${e.from}->${e.to}`), ['App->TodoList', 'App->Counter', 'TodoList->TodoItem']);
});

test('DOT hides package components unless --packages is set, and shows unresolved children', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, 'Page.jsx');
  fs.writeFileSync(entry, `
    import { Fragment } from 'react';
    import * as SheetPrimitive from '@radix-ui/react-dialog';
    import Missing from './Missing';
    export default function Page() {
      return <Fragment><SheetPrimitive.Root /><SheetPrimitive.Root /><Missing /></Fragment>;
    }
  `);
  const plain = runCli(t, [entry, '--graph-only', '--quiet'], cwd);
  assert.equal(plain.status, 0);
  let dot = fs.readFileSync(path.join(cwd, 'Page.dot'), 'utf8');
  assert.deepEqual(edges(dot).map((e) => `${e.from}->${e.to}`), ['Page->unresolved:Missing']);
  assert.match(dot, /"unresolved:Missing" \[label="Missing", style="rounded,dashed"\]/);
  assert.match(dot, /Not resolved/);
  assert.doesNotMatch(plain.stderr, /Fragment|SheetPrimitive/);

  const withPackages = runCli(t, [entry, '--graph-only', '--quiet', '--packages'], cwd);
  assert.equal(withPackages.status, 0);
  dot = fs.readFileSync(path.join(cwd, 'Page.dot'), 'utf8');
  assert.deepEqual(edges(dot).map((e) => `${e.from}->${e.to}`), [
    'Page->package:react:Fragment', 'Page->package:@radix-ui/react-dialog:SheetPrimitive.Root', 'Page->unresolved:Missing',
  ]);
  assert.match(dot, /From a package/);
});

test('DOT leaves out components the entry does not reach, unless --imports is set', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, 'Page.jsx');
  fs.writeFileSync(entry, "import { Used } from './kit'; export default function Page() { return <Used />; }");
  fs.writeFileSync(path.join(cwd, 'kit.jsx'), 'export function Used() { return <i />; } export function Unused() { return <b />; }');
  const plain = runCli(t, [entry, '--quiet'], cwd);
  assert.equal(plain.status, 0);
  assert.deepEqual(JSON.parse(plain.stdout).components.map(c => c.name), ['Page', 'Used', 'Unused']);
  assert.deepEqual(nodes(fs.readFileSync(path.join(cwd, 'Page.dot'), 'utf8')), ['Page', 'Used']);
  runCli(t, [entry, '--quiet', '--imports'], cwd);
  assert.deepEqual(nodes(fs.readFileSync(path.join(cwd, 'Page.dot'), 'utf8')), ['Page', 'Used', 'Unused']);
});

test('with --imports, DOT clusters source nodes by directory and extension', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, 'Panel.jsx');
  fs.mkdirSync(path.join(cwd, 'forecast'));
  fs.writeFileSync(entry, `import Summary from './forecast/Summary';
    export default function Panel() { return <Summary />; }`);
  fs.writeFileSync(path.join(cwd, 'forecast', 'Summary.jsx'), 'import "./format"; export default function Summary() { return <div />; }');
  fs.writeFileSync(path.join(cwd, 'forecast', 'format.ts'), 'export const unit: string = "C";');
  const result = runCli(t, [entry, '--graph-only', '--quiet', '--imports'], cwd);
  assert.equal(result.status, 0);
  const dot = fs.readFileSync(path.join(cwd, 'Panel.dot'), 'utf8');
  assert.match(dot, /graph \[bgcolor="#fcfcfc", fontname="Inter", fontsize=14, fontcolor="#6d6d6d", color="#e5e5e5", penwidth=1, labeljust=l, labelloc=b\]/);
  assert.match(dot, /node \[shape=box, style="rounded,filled", fillcolor="#ffffff", color="#737373", penwidth=1, fontname="Inter", fontsize=14, fontcolor="#222222"\]/);
  assert.match(dot, /edge \[color="#737373", penwidth=1\.5, fontname="Inter", fontsize=12, fontcolor="#6d6d6d"\]/);
  assert.match(dot, /label="\.";\n    subgraph cluster_\w+ \{\n      label="\.jsx";\n      "Panel";/);
  assert.match(dot, /label="forecast";\n    subgraph cluster_\w+ \{\n      label="\.jsx";\n      "Summary";\n    \}\n    subgraph cluster_\w+ \{\n      label="\.ts";\n      "module:forecast\/format\.ts";/);
  assert.match(dot, /"Panel" -> "Summary";/);
  assert.doesNotMatch(dot, /"Panel" -> "Summary" \[.*style=dashed/);
  assert.match(dot, /"Summary" -> "module:forecast\/format\.ts" \[.*>imports<.*style=dashed/);
  assert.match(dot, /"module:forecast\/format\.ts" \[label="forecast\/format\.ts", fillcolor="#f1f5de"\]/);
  assert.match(dot, /Dashed: imports/);
  assert.doesNotMatch(dot, /Dotted: Redux/);
});

test('DOT omits the parse error legend entry for a healthy graph', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx']);
  assert.doesNotMatch(dot, />Parse error</);
});

test('DOT includes a legend for file types, parse errors, and edge styles', (t) => {
  const dot = dotFor(t, ['broken', 'App.jsx'], 2);
  assert.match(dot, /<TD>Legend<\/TD>/);
  assert.match(dot, /<TD BGCOLOR="#e0f7f7">\.jsx<\/TD>/);
  assert.match(dot, /<TD COLOR="#b42318"><FONT COLOR="#b42318">Parse error<\/FONT><\/TD>/);
  assert.match(dot, /Solid: renders/);
  assert.doesNotMatch(dot, /Dashed: imports|Dotted: Redux/);
});

test('DOT colours a parse-error node and truncates its message', (t) => {
  const dot = dotFor(t, ['broken', 'App.jsx'], 2);
  assert.deepEqual(nodes(dot), ['App', 'Oops']);
  assert.match(dot, /"Oops" \[label=<Oops<BR\/><FONT POINT-SIZE="13" COLOR="#b42318">Error: Unterminated JSX contents\. \(4:\.\.\.<\/FONT>>, style=rounded, color="#b42318", fontcolor="#b42318"\];/);
  // The parent's edge lands on the failed record's own node.
  assert.deepEqual(
    edges(dot).map((e) => `${e.from}->${e.to}`),
    ['App->Oops']
  );
});

test('a cyclic graph still produces both edges', (t) => {
  const dot = dotFor(t, ['cycle', 'A.jsx']);
  assert.deepEqual(
    edges(dot).map((e) => `${e.from}->${e.to}`),
    ['A->B', 'B->A']
  );
});

test('a short parse error is shown whole, without an ellipsis', () => {
  const { generateDotContent } = require('../src/graph');
  const { dotContent } = generateDotContent({
    components: [{ name: 'Tiny', filePath: '/x/Tiny.jsx', id: '/x/Tiny.jsx#Tiny', error: 'Bad token (1:2)' }],
  });
  assert.match(dotContent, /Error: Bad token \(1:2\)<\/FONT>/);
});
