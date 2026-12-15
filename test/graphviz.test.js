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

test('a directory where the SVG goes is reported and kept, and Cypher is still written', posixOnly, (t) => {
  const env = fakeDot(t, 'for last; do :; done\necho "<svg/>" > "$last"');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'App.svg'));
  fs.writeFileSync(path.join(cwd, 'App.svg', 'keep.txt'), 'keep');

  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--cypher', '--quiet'], cwd, env);

  assert.equal(result.status, 4, result.stderr);
  assert.match(result.stderr, /Failed to write App\.svg/);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['App.cypher', 'App.dot', 'App.svg']);
  assert.equal(fs.readFileSync(path.join(cwd, 'App.svg', 'keep.txt'), 'utf8'), 'keep');
});

// A partial SVG that cannot be removed (a read-only folder here, a `chflags uchg` file on macOS).
// The removal failure is a failed write, and the Cypher file is still written.
test('a partial SVG that cannot be removed exits 4 and Cypher is still written', { skip: posixOnly.skip || process.getuid?.() === 0 && 'root removes files whatever the folder mode' }, (t) => {
  const env = fakeDot(t, [
    'for last; do :; done',
    'echo "<svg" > "$last"',
    // Lock the folder after the picture is written, so the cleanup cannot remove it.
    'chmod 555 "$(dirname "$last")"',
    'exit 1',
  ].join('\n'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => {
    fs.chmodSync(cwd, 0o755);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(cwd, 'App.cypher'), 'earlier cypher');

  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--cypher', '--quiet'], cwd, env);

  assert.equal(result.status, 4, result.stderr);
  assert.match(result.stderr, /Graphviz failed \(exit code 1\)/);
  assert.match(result.stderr, /Could not remove temporary SVG/);
  assert.notEqual(fs.readFileSync(path.join(cwd, 'App.cypher'), 'utf8'), 'earlier cypher');
  const [partial, ...outputs] = fs.readdirSync(cwd).sort();
  assert.match(partial, /^\.react-ast-parser-.*\.svg$/);
  assert.deepEqual(outputs, ['App.cypher', 'App.dot']);
});

test('a successful render exits 0', posixOnly, (t) => {
  const env = fakeDot(t, 'for last; do :; done\necho "<svg/>" > "$last"');
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet'], undefined, env);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(result.cwd).sort(), ['App.dot', 'App.svg']);
});

for (const mode of [0o644, 0o444]) {
  test(`a failed render preserves an existing SVG with mode ${mode.toString(8)}`, posixOnly, (t) => {
    const env = fakeDot(t, 'for last; do :; done\necho "<svg" > "$last"\nexit 1');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const svg = path.join(cwd, 'App.svg');
    fs.writeFileSync(svg, 'original', { mode });

    const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet'], cwd, env);
    assert.equal(result.status, 3, result.stderr);
    assert.equal(fs.readFileSync(svg, 'utf8'), 'original');
    assert.deepEqual(fs.readdirSync(cwd).sort(), ['App.dot', 'App.svg']);
  });
}

test('a looping SVG symlink exits 4 and still writes Cypher', posixOnly, (t) => {
  const env = fakeDot(t, 'exit 1');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const svg = path.join(cwd, 'App.svg');
  fs.symlinkSync('App.svg', svg);

  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--cypher', '--quiet'], cwd, env);
  assert.equal(result.status, 4, result.stderr);
  assert.match(result.stderr, /Failed to write App\.svg.*ELOOP/);
  assert.equal(fs.readlinkSync(svg), 'App.svg');
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['App.cypher', 'App.dot', 'App.svg']);
});

// Publishing a finished picture. The destination's own state decides whether it is replaced.
const rootUser = process.getuid?.() === 0 && 'root writes read-only files and links whatever the mode';

test('an existing SVG the user cannot write is not replaced: write-failed, exit 4, Cypher written, no temp file', { skip: posixOnly.skip || rootUser }, (t) => {
  const env = fakeDot(t, 'for last; do :; done\necho "<svg>new</svg>" > "$last"');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const svg = path.join(cwd, 'App.svg');
  fs.writeFileSync(svg, 'original', { mode: 0o444 });

  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--cypher', '--quiet'], cwd, env);

  assert.equal(result.status, 4, result.stderr);
  assert.match(result.stderr, /Failed to write App\.svg/);
  assert.equal(fs.readFileSync(svg, 'utf8'), 'original');
  assert.equal(fs.statSync(svg).mode & 0o777, 0o444);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['App.cypher', 'App.dot', 'App.svg']);
});

test('an existing writable SVG keeps its permission bits when replaced', posixOnly, (t) => {
  const env = fakeDot(t, 'for last; do :; done\necho "<svg/>" > "$last"');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const svg = path.join(cwd, 'App.svg');
  fs.writeFileSync(svg, 'original', { mode: 0o600 });

  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet'], cwd, env);

  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(fs.readFileSync(svg, 'utf8'), 'original');
  assert.equal(fs.statSync(svg).mode & 0o777, 0o600);
});

test('an existing SVG symlink is not replaced: write-failed naming the link, link and target unchanged, Cypher written', { skip: posixOnly.skip || rootUser }, (t) => {
  const env = fakeDot(t, 'for last; do :; done\necho "<svg/>" > "$last"');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const svg = path.join(cwd, 'App.svg');
  fs.writeFileSync(path.join(cwd, 'target.svg'), 'original');
  fs.symlinkSync('target.svg', svg);

  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--cypher', '--quiet'], cwd, env);

  assert.equal(result.status, 4, result.stderr);
  assert.match(result.stderr, /App\.svg is a symbolic link; it was not replaced/);
  assert.equal(fs.readlinkSync(svg), 'target.svg');
  assert.equal(fs.readFileSync(path.join(cwd, 'target.svg'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['App.cypher', 'App.dot', 'App.svg', 'target.svg']);
});
