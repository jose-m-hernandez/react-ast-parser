'use strict';

// One record and one graph node per component, not per file. All fixtures are invented.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runCli } = require('./helpers');

function createProject(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'react-ast-parser-components-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files)) {
    const filename = path.join(dir, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, source);
  }
  return dir;
}

const NOTES = {
  'Page.jsx': `
    import NotesList, { NoteCard } from './notes';
    export default function Page() {
      return <><NoteCard note={1} pinned /><NotesList notes={[]} /></>;
    }
  `,
  'notes.jsx': `
    import { useState } from 'react';
    import { useSelector } from 'react-redux';
    import Badge from './Badge';

    export function NoteCard({ note, pinned }) {
      const [open, setOpen] = useState(false);
      return <article>{pinned && <Badge label="Pinned" />}</article>;
    }

    function EmptyState() {
      return <p>Nothing yet</p>;
    }

    export default function NotesList({ notes }) {
      const filter = useSelector(state => state.notes.filter);
      const [page] = useState(1);
      if (!notes.length) return <EmptyState />;
      return <section>{notes.map(note => <NoteCard key={note} note={note} />)}</section>;
    }
  `,
  'Badge.jsx': 'export default function Badge({ label }) { return <span>{label}</span>; }',
};

function byName(components) {
  return Object.fromEntries(components.map(c => [c.name, c]));
}

function edges(dot) {
  return dot.split('\n')
    .map(line => /^\s*"([^"]+)" -> "([^"]+)"/.exec(line))
    .filter(Boolean)
    .map(([, from, to]) => `${from}->${to}`);
}

test('a file with several components gives one record per component, each with its own facts', (t) => {
  const dir = createProject(t, NOTES);
  const result = runCli(t, [path.join(dir, 'Page.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0, result.stderr);
  const { components } = JSON.parse(result.stdout);
  assert.deepEqual(components.map(c => c.name), ['Page', 'NoteCard', 'EmptyState', 'NotesList', 'Badge']);
  const c = byName(components);
  const notes = path.join(dir, 'notes.jsx');

  assert.equal(c.NoteCard.id, `${notes}#NoteCard`);
  assert.deepEqual(c.NoteCard.exports, ['NoteCard']);
  assert.deepEqual(c.NotesList.exports, ['default']);
  assert.deepEqual(c.EmptyState.exports, []);

  // State, store reads and props stay with the component that has them.
  assert.deepEqual(c.NoteCard.state, ['open']);
  assert.deepEqual(c.NoteCard.reduxProps, []);
  assert.deepEqual(c.NotesList.state, ['page']);
  assert.deepEqual(c.NotesList.reduxProps, ['notes.filter']);
  assert.deepEqual(c.NoteCard.children, ['Badge']);
  assert.deepEqual(c.NotesList.children, ['EmptyState', 'NoteCard']);
  assert.deepEqual(c.NotesList.props.NoteCard, ['key', 'note']);

  // A named import and a same-file component both lead to the definition.
  assert.deepEqual(c.Page.childIds, { NoteCard: `${notes}#NoteCard`, NotesList: `${notes}#NotesList` });
  assert.deepEqual(c.NotesList.childIds, { EmptyState: `${notes}#EmptyState`, NoteCard: `${notes}#NoteCard` });
  assert.deepEqual(c.NoteCard.childIds, { Badge: `${path.join(dir, 'Badge.jsx')}#Badge` });
  assert.doesNotMatch(result.stderr, /Could not resolve/);
});

test('the graph joins each parent component to the child definition, with no self-loops or dead ends', (t) => {
  const dir = createProject(t, NOTES);
  const result = runCli(t, [path.join(dir, 'Page.jsx'), '--graph-only', '--quiet']);
  assert.equal(result.status, 0, result.stderr);
  const dot = fs.readFileSync(path.join(result.cwd, 'Page.dot'), 'utf8');
  assert.deepEqual(edges(dot).sort(), [
    'NoteCard->Badge', 'NotesList->EmptyState', 'NotesList->NoteCard', 'Page->NoteCard', 'Page->NotesList',
  ]);
  for (const edge of edges(dot)) {
    const [from, to] = edge.split('->');
    assert.notEqual(from, to, `self-loop ${edge}`);
  }
});

test('connect()(X) and a same-file custom hook attribute to the component that uses them', (t) => {
  const dir = createProject(t, {
    'App.jsx': `
      import { connect } from 'react-redux';
      import { useState } from 'react';
      const useToggle = () => { const [on] = useState(false); return on; };
      function Toolbar() { const on = useToggle(); return <nav />; }
      class Panel extends React.Component {
        state = { tab: 0 };
        render() { return <Toolbar />; }
      }
      export default connect(s => ({ user: s.session.user }), { logout })(Panel);
    `,
  });
  const result = runCli(t, [path.join(dir, 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0, result.stderr);
  const c = byName(JSON.parse(result.stdout).components);
  assert.deepEqual(Object.keys(c), ['Toolbar', 'Panel']);
  assert.deepEqual(c.Toolbar.state, ['on']);
  assert.deepEqual(c.Toolbar.reduxProps, []);
  assert.deepEqual(c.Panel.state, ['tab']);
  assert.deepEqual(c.Panel.reduxProps, ['session.user']);
  assert.deepEqual(c.Panel.actions, ['logout']);
  assert.deepEqual(c.Panel.exports, ['default']);
});

test('named imports through a barrel file follow re-exports to the definition', (t) => {
  const dir = createProject(t, {
    'App.jsx': "import { Button, Card } from './ui'; export default function App() { return <Card><Button /></Card>; }",
    'ui/index.js': "export { Button } from './button'; export * from './card';",
    'ui/button.jsx': 'export function Button() { return <button />; } export function IconButton() { return <Button />; }',
    'ui/card.jsx': 'export const Card = ({ children }) => <div>{children}</div>;',
  });
  const result = runCli(t, [path.join(dir, 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0, result.stderr);
  const { components, modules } = JSON.parse(result.stdout);
  const c = byName(components);
  assert.deepEqual(c.App.childIds, {
    Card: `${path.join(dir, 'ui', 'card.jsx')}#Card`,
    Button: `${path.join(dir, 'ui', 'button.jsx')}#Button`,
  });
  assert.deepEqual(modules.map(m => path.relative(dir, m.filePath)), [path.join('ui', 'index.js')]);
});

test('--components-only also resolves named imports to the definition', (t) => {
  const dir = createProject(t, NOTES);
  const result = runCli(t, [path.join(dir, 'Page.jsx'), '--json-only', '--quiet', '--components-only']);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(data), ['components']);
  assert.deepEqual(data.components.map(c => c.name), ['Page', 'NoteCard', 'EmptyState', 'NotesList', 'Badge']);
});

test('two components with the same name in different files get separate graph nodes', (t) => {
  const dir = createProject(t, {
    'App.jsx': `
      import Item from './a/Item';
      import { List } from './b/List';
      export default function App() { return <><Item /><List /></>; }
    `,
    'a/Item.jsx': 'export default function Item() { return <li />; }',
    'b/List.jsx': 'function Item() { return <li />; } export function List() { return <ul><Item /></ul>; }',
  });
  const result = runCli(t, [path.join(dir, 'App.jsx'), '--graph-only', '--quiet']);
  assert.equal(result.status, 0, result.stderr);
  const dot = fs.readFileSync(path.join(result.cwd, 'App.dot'), 'utf8');
  assert.deepEqual(edges(dot).sort(), [
    'App->Item (a/Item.jsx)', 'App->List', 'List->Item (b/List.jsx)',
  ]);
});

test('a component exported through a wrapper such as memo() is the component it wraps', (t) => {
  const dir = createProject(t, {
    'App.jsx': "import { Row, Cell } from './table'; export default function App() { return <><Row /><Cell /></>; }",
    'table.jsx': `
      function RowBody() { return <tr />; }
      export const Row = memo(RowBody);
      export const Cell = forwardRef((props, ref) => <td ref={ref} />);
    `,
  });
  const result = runCli(t, [path.join(dir, 'App.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0, result.stderr);
  const c = byName(JSON.parse(result.stdout).components);
  assert.deepEqual(Object.keys(c), ['App', 'RowBody', 'Cell']);
  const table = path.join(dir, 'table.jsx');
  assert.deepEqual(c.App.childIds, { Row: `${table}#RowBody`, Cell: `${table}#Cell` });
  assert.deepEqual(c.RowBody.exports, ['Row']);
  assert.deepEqual(c.Cell.exports, ['Cell']);
});

test('React.useState in one of several components in a file belongs to that component', (t) => {
  const dir = createProject(t, {
    'Panel.jsx': `
      import * as React from 'react';
      export function Toggle() {
        const [on, setOn] = React.useState(false);
        return <button>{String(on)}</button>;
      }
      export default function Panel() {
        return <Toggle />;
      }
    `,
  });
  const result = runCli(t, [path.join(dir, 'Panel.jsx'), '--json-only', '--quiet']);
  assert.equal(result.status, 0);
  const components = byName(JSON.parse(result.stdout).components);
  assert.deepEqual(components.Toggle.state, ['on']);
  assert.equal(components.Panel.state, null);
});
