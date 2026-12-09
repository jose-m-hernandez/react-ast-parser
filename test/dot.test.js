'use strict';

// DOT output. Graphviz may or may not be installed where this runs, so these
// tests only read DOT files and never depend on `dot` or SVG output.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture, runCli } = require('./helpers');

function dotFor(t, fixtureParts, expectedStatus = 0) {
  const result = runCli(t, [fixture(...fixtureParts), '--graph-only', '--quiet', '--components-only']);
  assert.equal(result.status, expectedStatus);
  const dotFile = fs.readdirSync(result.cwd).find(file => file.endsWith('.dot'));
  assert.ok(dotFile, 'a DOT file should be written to the cwd');
  return fs.readFileSync(path.join(result.cwd, dotFile), 'utf8');
}

function edges(dot) {
  return dot
    .split('\n')
    .map((line) => /^\s*"([^"]+)" -> "([^"]+)" \[label=(?:""|<<TABLE [^>]+><TR><TD>(.*?)<\/TD><\/TR><\/TABLE>>)/.exec(line))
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

test('DOT has one edge per parent -> child, with merged props as the label', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx']);
  const componentEdges = edges(dot).filter((e) => e.from !== 'Redux Store' && e.to !== 'Redux Store');
  assert.deepEqual(componentEdges, [
    { from: 'App', to: 'TodoList', label: 'Props:\nfilter\nonSelect' },
    { from: 'App', to: 'Counter', label: 'Props:\n...spread' },
    { from: 'TodoList', to: 'TodoItem', label: 'Props:\nkey\nitem' },
  ]);
});

test('DOT shows four prop names and an overflow count only above the limit', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, 'entry.jsx');
  fs.writeFileSync(entry, `
    function PropDemo() {
      return <><Long a b c d e f /><AtLimit a b c d /><Empty /></>;
    }
  `);
  const result = runCli(t, [entry, '--quiet'], cwd);
  assert.equal(result.status, 0);
  const dotFile = fs.readdirSync(cwd).find(file => file.endsWith('.dot'));
  const dot = fs.readFileSync(path.join(cwd, dotFile), 'utf8');
  assert.deepEqual(edges(dot), [
    { from: 'PropDemo', to: 'Long', label: 'Props:\na\nb\nc\nd\n+2 more' },
    { from: 'PropDemo', to: 'AtLimit', label: 'Props:\na\nb\nc\nd' },
    { from: 'PropDemo', to: 'Empty', label: '' },
  ]);
  assert.deepEqual(JSON.parse(result.stdout).components[0].props.Long, ['a', 'b', 'c', 'd', 'e', 'f']);
});

test('DOT draws a Redux Store edge per redux prop', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx']);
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

test('DOT shows state text in the node label', (t) => {
  const dot = dotFor(t, ['tree', 'App.jsx']);
  assert.match(dot, /State: filter, showDone/);
  assert.match(dot, /State: count/);
  assert.match(dot, /State: None/);
});

test('DOT clusters source nodes by directory and extension', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, 'Panel.jsx');
  fs.mkdirSync(path.join(cwd, 'forecast'));
  fs.writeFileSync(entry, `import Summary from './forecast/Summary';
    export default function Panel() { return <Summary />; }`);
  fs.writeFileSync(path.join(cwd, 'forecast', 'Summary.jsx'), 'import "./format"; export default function Summary() { return <div />; }');
  fs.writeFileSync(path.join(cwd, 'forecast', 'format.ts'), 'export const unit: string = "C";');
  const result = runCli(t, [entry, '--graph-only', '--quiet'], cwd);
  assert.equal(result.status, 0);
  const dot = fs.readFileSync(path.join(cwd, 'Panel.dot'), 'utf8');
  assert.match(dot, /graph \[bgcolor="#fcfcfc", fontname="Inter", fontsize=14, fontcolor="#6d6d6d", color="#e5e5e5", penwidth=1, labeljust=l, labelloc=b\]/);
  assert.match(dot, /node \[shape=box, style="rounded,filled", fillcolor="#ffffff", color="#737373", penwidth=1, fontname="Inter", fontsize=14, fontcolor="#222222"\]/);
  assert.match(dot, /edge \[color="#737373", penwidth=1\.5, fontname="Inter", fontsize=12, fontcolor="#6d6d6d"\]/);
  assert.match(dot, /label="\.";\n    subgraph cluster_\w+ \{\n      label="\.jsx";\n      "Panel";/);
  assert.match(dot, /label="forecast";\n    subgraph cluster_\w+ \{\n      label="\.jsx";\n      "Summary";\n    \}\n    subgraph cluster_\w+ \{\n      label="\.ts";\n      "module:forecast\/format\.ts";/);
  assert.match(dot, /"Panel" -> "Summary" \[label="", style=solid/);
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
  assert.match(dot, /"Oops" \[label=<Oops<BR\/>\s*<FONT POINT-SIZE="13" COLOR="#b42318">State: Error: Unterminated JSX contents\. \(4:\.\.\.<\/FONT>\s*>, style=rounded, color="#b42318", fontcolor="#b42318"\];/);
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
