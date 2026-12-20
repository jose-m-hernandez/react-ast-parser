'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture, runCli } = require('./helpers');
const { graphOutputStem } = require('../src/cli');

function names(data) {
  return data.components.map((c) => c.name);
}

test('parent -> child -> grandchild tree resolves through relative imports', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0);
  const data = JSON.parse(result.stdout);
  // Depth-first, in the order children are first seen in the parent's JSX.
  assert.deepEqual(names(data), ['App', 'TodoList', 'TodoItem', 'Counter']);
  assert.deepEqual(data.components[0].children, ['TodoList', 'Counter']);
  assert.deepEqual(data.components[1].children, ['TodoItem']);
});

test('--json-only writes no graph files', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--json-only', '--quiet']);
  assert.deepEqual(fs.readdirSync(result.cwd), []);
});

test('--json-only --quiet prints exactly the JSON document on stdout', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0);
  assert.ok(result.stdout.startsWith('{\n'));
  assert.equal(JSON.parse(result.stdout).components.length, 4);
});

test('--json-only without --quiet prints exactly the JSON document on stdout', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--json-only']);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).components.length, 4);
});

test('--quiet --debug keeps stdout to the JSON document and sends the debug lines to stderr', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--quiet', '--debug']);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).components.length, 4);
  assert.match(result.stderr, /\[DEBUG\]/);
});

test('--quiet alone prints exactly the JSON document on stdout', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--quiet']);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).components.length, 4);
});

test('--graph-only --quiet prints nothing on stdout and writes DOT', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet']);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.ok(fs.readdirSync(result.cwd).some(file => file.endsWith('.dot')));
});

test('graph and Cypher filenames use the parsed entry component name', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, 'entry.jsx');
  fs.writeFileSync(entry, 'export default function Dashboard() { return <main />; }');
  const result = runCli(t, [entry, '--graph-only', '--cypher'], cwd);
  assert.equal(result.status, 0);
  const expectedFiles = ['Dashboard.cypher', 'Dashboard.dot', 'entry.jsx'];
  if (!result.stderr.includes('Graphviz is not installed')) expectedFiles.push('Dashboard.svg');
  assert.deepEqual(fs.readdirSync(cwd).sort(), expectedFiles.sort());
  assert.ok(result.stdout.split('\n').includes('✓ Generated Dashboard.cypher'));
});

test('same-named entries overwrite outputs when run in the same directory', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const first = path.join(cwd, 'first.jsx');
  const second = path.join(cwd, 'second.jsx');
  fs.writeFileSync(first, 'function Panel() { const [first] = useState(); return <div />; }');
  fs.writeFileSync(second, 'function Panel() { const [second] = useState(); return <div />; }');

  for (const [entry, state] of [[first, 'first'], [second, 'second'], [first, 'first']]) {
    const result = runCli(t, [entry, '--graph-only', '--cypher', '--quiet'], cwd);
    assert.equal(result.status, 0);
    const expectedFiles = ['Panel.cypher', 'Panel.dot', 'first.jsx', 'second.jsx'];
    if (!result.stderr.includes('Graphviz is not installed')) {
      expectedFiles.push('Panel.svg');
      assert.ok(fs.readFileSync(path.join(cwd, 'Panel.svg'), 'utf8').includes(`State: ${state}`));
    }
    assert.deepEqual(fs.readdirSync(cwd).sort(), expectedFiles.sort());
    assert.ok(fs.readFileSync(path.join(cwd, 'Panel.dot'), 'utf8').includes(`State: ${state}`));
    assert.ok(fs.readFileSync(path.join(cwd, 'Panel.cypher'), 'utf8').includes(`n.state = ['${state}']`));
  }
});

test('the filename fallback sanitizes a leading hyphen and caps the stem', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const entry = path.join(cwd, `-entry ${'a'.repeat(100)}.jsx`);
  fs.writeFileSync(entry, 'export default <main />;');
  const result = runCli(t, [entry, '--json-only', '--cypher', '--quiet'], cwd);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).components[0].name, 'Unknown');
  assert.deepEqual(fs.readdirSync(cwd).filter(file => file.endsWith('.cypher')), [
    `_entry_${'a'.repeat(93)}.cypher`,
  ]);
});

test('an empty input basename gets a usable output stem', () => {
  assert.equal(graphOutputStem(path.parse(process.cwd()).root), 'component');
});

test('a directory as input exits 1 and writes or overwrites nothing', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'App'));
  const outputs = ['App.cypher', 'App.dot', 'App.svg'];
  for (const file of outputs) fs.writeFileSync(path.join(cwd, file), 'earlier output');

  const result = runCli(t, ['App', '--cypher'], cwd);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Not a file/);
  assert.equal(result.stdout, '');
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['App', ...outputs]);
  for (const file of outputs) assert.equal(fs.readFileSync(path.join(cwd, file), 'utf8'), 'earlier output');
});

// chmod does not stop reads on Windows, and root reads any file whatever its mode.
const unreadableSkip = process.platform === 'win32' ? 'chmod does not block reads on Windows'
  : process.getuid?.() === 0 && 'root reads a file whatever its mode';

test('an unreadable entry file exits 1 and writes or overwrites nothing', { skip: unreadableSkip }, (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => {
    fs.chmodSync(path.join(cwd, 'App.jsx'), 0o644);
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(cwd, 'App.jsx'), 'export default function App() { return <div />; }\n');
  fs.chmodSync(path.join(cwd, 'App.jsx'), 0o000);
  const outputs = ['App.cypher', 'App.dot', 'App.svg'];
  for (const file of outputs) fs.writeFileSync(path.join(cwd, file), 'earlier output');

  const result = runCli(t, ['App.jsx', '--graph-only', '--cypher'], cwd);

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Cannot read .*App\.jsx \(EACCES\)/);
  assert.equal(result.stdout, '');
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['App.cypher', 'App.dot', 'App.jsx', 'App.svg']);
  for (const file of outputs) assert.equal(fs.readFileSync(path.join(cwd, file), 'utf8'), 'earlier output');
});

test('without --quiet the tree and headings are still printed', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx')]);
  assert.ok(result.stdout.startsWith('Analyzing component structure...\n'));
  assert.match(result.stdout, /^- App\n {2}-> TodoList\n {2}-> Counter\n/m);
  assert.match(result.stdout, /Component Data \(JSON\):/);
  // The graph step prints its own lines after the JSON, so the document ends at the first line that is exactly "}".
  const start = result.stdout.indexOf('\n{\n') + 1;
  const end = result.stdout.indexOf('\n}\n', start) + 3;
  assert.deepEqual(names(JSON.parse(result.stdout.slice(start, end))), ['App', 'TodoList', 'TodoItem', 'Counter']);
});

test('an import cycle terminates and visits each file once', (t) => {
  const result = runCli(t, [fixture('cycle', 'A.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(names(data), ['A', 'B']);
  // B still lists A as a child; the cycle is cut at traversal time only.
  assert.deepEqual(data.components[1].children, ['A']);
  assert.match(result.stderr, /Circular import detected: A\.jsx/);
});

test('an import that cannot be resolved is warned about and skipped', (t) => {
  const result = runCli(t, [fixture('unresolved', 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(names(data), ['App', 'Present']);
  assert.deepEqual(data.components[0].children, ['Ghost', 'Present']);
  assert.match(result.stderr, /Could not resolve component 'Ghost' from App\.jsx/);
});

test('a directory import resolves to its index file', (t) => {
  const result = runCli(t, [fixture('index', 'App.jsx'), '--json-only', '--quiet']);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(names(data), ['App', 'Widget']);
  assert.ok(data.components[1].filePath.endsWith(path.join('Widget', 'index.js')));
});

test('a child that fails to parse keeps the name its parent used and the run exits 2', (t) => {
  const result = runCli(t, [fixture('broken', 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 2);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(names(data), ['App', 'Oops']);
  assert.match(data.components[1].error, /Unterminated JSX contents/);
  assert.match(result.stderr, /Parse error in Oops\.jsx/);
});

test('a root file that fails to parse exits 2 and still writes its JSON', (t) => {
  const result = runCli(t, [fixture('broken', 'Oops.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 2);
  const data = JSON.parse(result.stdout);
  assert.equal(data.components.length, 1);
});

test('a namespace-imported member element resolves through the namespace import', (t) => {
  const result = runCli(t, [fixture('member', 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(names(data), ['App', 'Inner']);
  assert.deepEqual(data.components[0].children, ['Mod.Inner']);
  assert.doesNotMatch(result.stderr, /Could not resolve/);
});

test('no file argument exits 1 with usage', (t) => {
  const result = runCli(t, ['--json-only']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No component file path provided/);
  assert.match(result.stdout, /Usage: react-ast-parser/);
});

test('a nonexistent path exits 1', (t) => {
  const result = runCli(t, [fixture('does-not-exist', 'Nope.jsx'), '--json-only']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Component file not found/);
  assert.equal(result.stdout, '');
});

test('an unknown option exits 1 and writes nothing', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--grpah-only']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown option: --grpah-only/);
  assert.equal(result.stdout, '');
  assert.deepEqual(fs.readdirSync(result.cwd), []);
});

test('a second file argument exits 1', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), fixture('tree', 'Counter.jsx'), '--json-only']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Only one component file/);
});

test('--help wins over an unknown option', (t) => {
  const result = runCli(t, ['--nope', '--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: react-ast-parser/);
});

test('--out-dir writes the graph and Cypher files into a new directory', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--cypher', '--quiet', '--out-dir', 'out/graphs']);
  assert.equal(result.status, 0, result.stderr);
  const files = fs.readdirSync(path.join(result.cwd, 'out', 'graphs'));
  assert.ok(files.includes('App.dot') && files.includes('App.cypher'), files.join(', '));
  assert.deepEqual(fs.readdirSync(result.cwd), ['out']);
});

test('--out-dir=<dir> works and names the files it wrote', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--cypher', '--out-dir=graphs']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.split('\n').includes(`✓ Generated ${path.join('graphs', 'App.cypher')}`));
});

test('--out-dir without a directory exits 1', (t) => {
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--out-dir']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--out-dir needs a directory/);
});

test('--out-dir followed by another option exits 1 and writes nothing', (t) => {
  for (const flags of [['--json-only'], ['--graph-only', '--cypher']]) {
    const result = runCli(t, [fixture('tree', 'App.jsx'), '--out-dir', ...flags]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--out-dir needs a directory/);
    assert.equal(result.stdout, '');
    assert.deepEqual(fs.readdirSync(result.cwd), []);
  }
});

test('an output file that cannot be written exits 4', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'App.dot')); // a directory where the DOT file should go
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet'], cwd);
  assert.equal(result.status, 4);
  assert.match(result.stderr, /Failed to write App\.dot/);
});

test('an --out-dir that is a file exits 4', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'taken'), '');
  const result = runCli(t, [fixture('tree', 'App.jsx'), '--graph-only', '--quiet', '--out-dir', 'taken'], cwd);
  assert.equal(result.status, 4);
  assert.match(result.stderr, /Could not create taken/);
});
