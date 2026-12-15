'use strict';

// The library API: requiring the package runs no CLI, prints nothing and writes nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fixture } = require('./helpers');
const api = require('..');

test('requiring the package exposes the API and does not run the CLI', () => {
  const result = spawnSync(process.execPath, ['-e', "const api = require('.'); console.log(Object.keys(api).sort().join(','))"], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), 'analyze,generateCypher,generateDot,parseFile');
  assert.equal(result.stderr, '');
});

test('analyze returns the same data as the CLI JSON, silently', (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const warn = t.mock.method(console, 'warn', () => {});
  const data = api.analyze(fixture('tree', 'App.jsx'));
  assert.deepEqual(data.components.map(c => c.name), ['App', 'TodoList', 'TodoItem', 'Counter']);
  assert.ok(Array.isArray(data.modules));
  assert.ok(Array.isArray(data.imports));
  assert.equal(log.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 0);
});

test('analyze accepts a relative path and reports warnings through a logger', () => {
  const warnings = [];
  const relative = path.relative(process.cwd(), fixture('unresolved', 'App.jsx'));
  const data = api.analyze(relative, { logger: { info() {}, warn: w => warnings.push(w), error() {}, debug() {} } });
  assert.equal(data.components[0].filePath, fixture('unresolved', 'App.jsx'));
  assert.ok(warnings.some(w => w.includes('Could not resolve component')), warnings.join('\n'));
});

test('generateDot and generateCypher turn analysis data into text without writing files', () => {
  const before = fs.readdirSync(process.cwd());
  const data = api.analyze(fixture('tree', 'App.jsx'));
  const dot = api.generateDot(data, { props: true });
  assert.match(dot, /^digraph G \{/);
  assert.match(dot, /"App" -> "TodoList"/);
  assert.match(api.generateCypher(data), /MERGE \(n:Component \{name: 'App'\}\)/);
  assert.deepEqual(fs.readdirSync(process.cwd()), before);
});

test('parseFile describes one file from its source', () => {
  const result = api.parseFile('export default function Hello() { return <Greeting name="x" />; }', 'Hello.jsx');
  assert.equal(result.name, 'Hello');
  assert.deepEqual(result.props, { Greeting: ['name'] });
});
