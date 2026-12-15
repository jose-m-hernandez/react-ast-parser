'use strict';

// Graphviz failures. A stand-in `dot` on PATH answers `dot -V` and fails or succeeds on a render,
// so these tests need no real Graphviz.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture, runCli } = require('./helpers');

function fakeDot(t, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-fake-dot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'dot'), `#!/bin/sh\nif [ "$1" = "-V" ]; then exit 0; fi\n${script}\n`, { mode: 0o755 });
  return { PATH: `${dir}${path.delimiter}${process.env.PATH}` };
}

const posixOnly = { skip: process.platform === 'win32' && 'the stand-in dot is a shell script' };

test('a Graphviz failure exits 3, says the picture is incomplete and leaves no partial SVG', posixOnly, (t) => {
  const env = fakeDot(t, [
    // Write half a picture, as a crashing render can, then fail.
    'for last; do :; done',
    'echo "<svg" > "$last"',
    'echo "Error: trouble in init_rank" >&2',
    'exit 1',
  ].join('\n'));
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet'], undefined, env);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /Graphviz failed \(exit code 1\):\nError: trouble in init_rank/);
  assert.match(result.stderr, /The picture is incomplete: no App\.svg was written\. App\.dot is complete\./);
  assert.deepEqual(fs.readdirSync(result.cwd), ['App.dot']);
});

test('a Graphviz failure wins over a parse error in the exit code', posixOnly, (t) => {
  const env = fakeDot(t, 'exit 1');
  const result = runCli(t, [fixture('broken', 'App.jsx'), '--graph-only', '--quiet'], undefined, env);
  assert.equal(result.status, 3);
});

test('a Graphviz run killed by a signal also exits 3', posixOnly, (t) => {
  const env = fakeDot(t, 'kill -9 $$');
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet'], undefined, env);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /Graphviz failed \(killed by SIGKILL\)/);
});

test('a successful render exits 0', posixOnly, (t) => {
  const env = fakeDot(t, 'for last; do :; done\necho "<svg/>" > "$last"');
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet'], undefined, env);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(result.cwd).sort(), ['App.dot', 'App.svg']);
});
