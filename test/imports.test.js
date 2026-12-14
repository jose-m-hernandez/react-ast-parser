'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runCli } = require('./helpers');

function createProject(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-imports-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    const filename = path.join(dir, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  }
  return dir;
}

test('default JSON follows static relative dependencies separately from JSX children', (t) => {
  const dir = createProject(t, {
    'Dashboard.jsx': `
      import Panel from './Panel';
      import { useValue, useOther } from './hooks';
      import './setup.mjs';
      export default function Dashboard() { return <Panel value={useValue()} />; }
    `,
    'Panel.jsx': 'export default function Panel() { return <div />; }',
    'hooks/index.ts': "export { useValue, useOther } from '../values';",
    'values.js': 'export const useValue = () => 1, useOther = () => 2;',
    'setup.mjs': "import './values.js';",
  });
  const result = runCli(t, [path.join(dir, 'Dashboard.jsx'), '--quiet', '--json-only']);
  assert.equal(result.status, 0);
  const { components, modules, imports } = JSON.parse(result.stdout);
  assert.deepEqual(components.map(c => c.name), ['Dashboard', 'Panel']);
  assert.deepEqual(components[0].children, ['Panel']);
  assert.deepEqual(modules?.map(m => path.relative(dir, m.filePath)), ['hooks/index.ts', 'values.js', 'setup.mjs']);
  const pairs = imports.map(({ source, target }) => [source, target].map(file => path.relative(dir, file)).join(' -> '));
  assert.deepEqual(pairs.sort(), [
    'Dashboard.jsx -> Panel.jsx', 'Dashboard.jsx -> hooks/index.ts', 'Dashboard.jsx -> setup.mjs',
    'hooks/index.ts -> values.js', 'setup.mjs -> values.js',
  ]);
});

test('with --imports, DOT draws one edge for a rendered import while Cypher keeps both relationships', (t) => {
  const dir = createProject(t, {
    'Dashboard.jsx': "import Tile, { Panel as Card } from './Panel'; import './helpers'; export default function Dashboard() { return <><Tile id='x' /><Card title='y' /></>; }",
    'Panel.jsx': 'export function Panel() { return <div />; } export default Panel;',
    'helpers.js': "import './more'; export const count = 1;",
    'more.js': 'export const count = 2;',
  });
  const result = runCli(t, [path.join(dir, 'Dashboard.jsx'), '--quiet', '--graph-only', '--cypher', '--imports', '--props']);
  assert.equal(result.status, 0);
  const dot = fs.readFileSync(path.join(result.cwd, 'Dashboard.dot'), 'utf8');
  const cypher = fs.readFileSync(path.join(result.cwd, 'Dashboard.cypher'), 'utf8');
  assert.match(dot, /"Dashboard" -> "Panel" \[label=.*>Props:<BR ALIGN="LEFT"\/>id<BR ALIGN="LEFT"\/>title<.*\];/);
  if (!result.stderr.includes('Graphviz is not installed')) {
    const svg = fs.readFileSync(path.join(result.cwd, 'Dashboard.svg'), 'utf8');
    assert.match(svg, /module:helpers\.js/);
  }
  assert.doesNotMatch(dot, /"Dashboard" -> "Panel" \[.*style=dashed/);
  assert.match(dot, /"Dashboard" -> "module:helpers\.js" \[.*>imports<.*style=dashed/);
  assert.match(dot, /"module:helpers\.js" \[label="helpers\.js", fillcolor="#f1f5de"/);
  assert.match(cypher, /MERGE \(n:Module \{file: 'helpers\.js'\}\)/);
  assert.match(cypher, /\(a:Component \{name: 'Dashboard'\}\), \(b:Component \{name: 'Panel'\}\) MERGE \(a\)-\[r:RENDERS\]->\(b\) SET r\.props = \['id', 'title'\]/);
  assert.match(cypher, /\(a:Component \{name: 'Dashboard'\}\), \(b:Component \{name: 'Panel'\}\) MERGE \(a\)-\[r:IMPORTS\]->\(b\)/);
  assert.match(cypher, /\(a:Module \{file: 'helpers\.js'\}\), \(b:Module \{file: 'more\.js'\}\) MERGE \(a\)-\[r:IMPORTS\]->\(b\)/);
});

test('default follows neither assets nor package names even when local paths exist', (t) => {
  const dir = createProject(t, {
    'Dashboard.jsx': `
      import Asset from './art.svg';
      import './style.css';
      import './data.json';
      import LocalPackage from 'local-package';
      export default function Dashboard() { return <><Asset /><LocalPackage /></>; }
    `,
    'art.svg': '<svg><path></svg>',
    'style.css': 'body { color: red; }',
    'data.json': '{ "count": 1 }',
    'local-package.js': 'export const broken = ;',
  });
  const result = runCli(t, [path.join(dir, 'Dashboard.jsx'), '--quiet', '--json-only']);
  assert.equal(result.status, 0, result.stderr);
  const { components, modules, imports } = JSON.parse(result.stdout);
  assert.deepEqual(components.map(c => c.name), ['Dashboard']);
  assert.deepEqual(modules, []);
  assert.deepEqual(imports, []);
});

test('a module cycle retains both edges and a broken import still exits 2', (t) => {
  const dir = createProject(t, {
    'Dashboard.jsx': "import './first'; import './broken'; import './later'; export default function Dashboard() { return <div />; }",
    'first.js': "import './second';",
    'second.js': "import './first';",
    'broken.js': 'export const broken = ;',
    'later.js': 'export const later = true;',
  });
  const result = runCli(t, [path.join(dir, 'Dashboard.jsx'), '--quiet', '--json-only']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Circular import detected: first\.js/);
  assert.match(result.stderr, /Parse error in broken\.js/);
  const { modules, imports } = JSON.parse(result.stdout);
  assert.deepEqual(modules.map(m => m.name), ['first', 'second', 'broken', 'later']);
  assert.match(modules[2].error, /Unexpected token/);
  assert.ok(imports.some(({ source, target }) => source === path.join(dir, 'second.js') && target === path.join(dir, 'first.js')));
});

test('an @/ alias follows the nearest jsconfig paths, skips assets, and warns about one that does not resolve', (t) => {
  const dir = createProject(t, {
    'jsconfig.json': '{\n  // invented project\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] }, },\n}',
    'src/Dashboard.jsx': `
      import Tile from '@/components/Tile';
      import { useCount } from '@/hooks';
      import '@/theme.css';
      import '@/nowhere';
      export default function Dashboard() { return <Tile count={useCount()} />; }
    `,
    'src/components/Tile.jsx': 'export default function Tile() { return <div />; }',
    'src/hooks.js': 'export const useCount = () => 1;',
    'src/theme.css': 'body { color: red; }',
  });
  const result = runCli(t, [path.join(dir, 'src', 'Dashboard.jsx'), '--quiet', '--json-only']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Could not resolve alias '@\/nowhere' from Dashboard\.jsx/);
  assert.doesNotMatch(result.stderr, /theme|Could not resolve component/);
  const { components, modules, imports } = JSON.parse(result.stdout);
  assert.deepEqual(components.map(c => c.name), ['Dashboard', 'Tile']);
  assert.deepEqual(modules.map(m => path.relative(dir, m.filePath)), ['src/hooks.js']);
  const pairs = imports.map(({ source, target }) => [source, target].map(file => path.relative(dir, file)).join(' -> '));
  assert.deepEqual(pairs.sort(), [
    'src/Dashboard.jsx -> src/components/Tile.jsx', 'src/Dashboard.jsx -> src/hooks.js',
  ]);
});

test('--components-only ignores an imported but unrendered broken module', (t) => {
  const dir = createProject(t, {
    'Dashboard.jsx': "import './broken'; import Panel from './Panel'; export default function Dashboard() { return <Panel />; }",
    'Panel.jsx': 'export default function Panel() { return <div />; }',
    'broken.js': 'export const broken = ;',
  });
  const result = runCli(t, [path.join(dir, 'Dashboard.jsx'), '--quiet', '--json-only', '--components-only']);
  assert.equal(result.status, 0);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(data), ['components']);
  assert.deepEqual(data.components.map(c => c.name), ['Dashboard', 'Panel']);
});

test('an import of a dotted file name is followed: the suffix is not read as an extension', (t) => {
  const dir = createProject(t, {
    'Page.jsx': `
      import { getNotes } from './notes.server';
      import Card from './Card.client';
      import { Chart } from '@/charts/line.chart';
      import './missing.server';
      export default function Page() { return <Card notes={getNotes()}><Chart /></Card>; }
    `,
    'notes.server.js': "import { format } from './format'; export const getNotes = () => [format(1)];",
    'format.js': 'export const format = n => String(n);',
    'Card.client.tsx': 'export default function Card({ children }) { return <div>{children}</div>; }',
    'charts/line.chart.jsx': 'export function Chart() { return <svg />; }',
    'jsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }',
  });
  for (const mode of [[], ['--components-only']]) {
    const result = runCli(t, [path.join(dir, 'Page.jsx'), '--quiet', '--json-only', ...mode]);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Could not resolve (component|alias)/);
    const { components, modules } = JSON.parse(result.stdout);
    assert.deepEqual(components.map(c => path.relative(dir, c.filePath)), [
      'Page.jsx', 'Card.client.tsx', path.join('charts', 'line.chart.jsx'),
    ]);
    if (mode.length) continue;
    assert.deepEqual(modules.map(m => path.relative(dir, m.filePath)), ['notes.server.js', 'format.js']);
  }
});
