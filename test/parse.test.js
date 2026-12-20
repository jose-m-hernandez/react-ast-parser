'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const parseComponent = require('../src/parse');

function parse(source) {
  return parseComponent(source, [], 'Fixture.jsx');
}

// The parser writes nothing to the console; these tests check that it stays silent.
function parseQuietly(t, source) {
  const errors = t.mock.method(console, 'error', () => {});
  const result = parse(source);
  return { result, errors };
}

test('empty input yields an Unknown component with empty collections', () => {
  assert.deepEqual(parse(''), {
    name: 'Unknown',
    state: null,
    reduxProps: [],
    actions: [],
    children: [],
    props: {},
    importMap: {},
    filePath: 'Fixture.jsx',
  });
});

test('the filePath argument is echoed back', () => {
  assert.equal(parseComponent('', [], 'some/File.jsx').filePath, 'some/File.jsx');
  assert.equal(parseComponent('').filePath, '');
});

test('function declaration is named after the function', () => {
  const result = parse('function TodoItem() { return <li />; }');
  assert.equal(result.name, 'TodoItem');
  assert.equal(result.state, null);
});

test('arrow function component is named after the variable', () => {
  assert.equal(parse('const TodoList = () => <ul />;').name, 'TodoList');
});

test('class component is named after the class', () => {
  assert.equal(parse('class Counter extends React.Component { render() { return <b />; } }').name, 'Counter');
});

test('anonymous default-exported function falls back to Unknown', () => {
  assert.equal(parse('export default function () { return <div />; }').name, 'Unknown');
});

test('the first capitalised declaration names the file, ahead of lowercase helpers', () => {
  assert.equal(parse('function helper() {}\nfunction App() { return <div />; }').name, 'App');
  assert.equal(parse('const mapState = s => ({ a: s.a });\nfunction App() {}').name, 'App');
});

test('a file with only lowercase declarations is named after the first one', () => {
  assert.equal(parse('function helper() {}\nconst x = () => 1;').name, 'helper');
});

test('class property state lists the keys of the object literal', () => {
  const result = parse('class Counter extends React.Component { state = { count: 0, label: "x" }; }');
  assert.deepEqual(result.state, ['count', 'label']);
});

test('class property state that is not an object literal is "Dynamic State"', () => {
  const result = parse('class Counter extends React.Component { state = makeState(); }');
  assert.deepEqual(result.state, ['Dynamic State']);
});

test('static state is ignored', () => {
  assert.equal(parse('class Counter { static state = { a: 1 }; }').state, null);
});

test('this.state assigned in the constructor lists the keys of the object literal', () => {
  const result = parse(
    'class Counter extends React.Component { constructor() { super(); this.state = { count: 0 }; } }'
  );
  assert.deepEqual(result.state, ['count']);
});

test('this.state assigned a non-literal in the constructor is "Dynamic State"', () => {
  const result = parse(
    'class Counter extends React.Component { constructor() { super(); this.state = makeState(); } }'
  );
  assert.deepEqual(result.state, ['Dynamic State']);
});

test('this.state assigned outside the constructor is ignored', () => {
  const result = parse('class Counter extends React.Component { reset() { this.state = { a: 1 }; } }');
  assert.equal(result.state, null);
});

test('useState and useReducer are recorded by the first destructured variable name', () => {
  const result = parse(
    'function C() { const [a] = useState(1); const [b] = useState(2); const [c] = useReducer(f, 0); return <div />; }'
  );
  assert.deepEqual(result.state, ['a', 'b', 'c']);
});

test('bare hook calls with no variable are labelled by hook name and de-duplicated', () => {
  const result = parse('function C() { useState(0); useState(1); }');
  assert.deepEqual(result.state, ['Hook: useState']);
});

test('hook state is appended after class property state', () => {
  const result = parse('class C { state = { a: 1 }; render() { useState(0); } }');
  assert.deepEqual(result.state, ['a', 'Hook: useState']);
});

test('connect with a block-bodied mapState function lists the store reads', () => {
  const result = parse(
    'function App() {}\nexport default connect(function (state) { return { user: state.user, theme: state.theme }; })(App);'
  );
  assert.deepEqual(result.reduxProps, ['user', 'theme']);
});

test('connect with an arrow mapState and a block body lists the store reads', () => {
  const result = parse('function App() {}\nexport default connect(state => { return { user: state.user }; })(App);');
  assert.deepEqual(result.reduxProps, ['user']);
});

test('connect with an implicit-return arrow mapState records the store reads', () => {
  const result = parse('function App() {}\nexport default connect(state => ({ user: state.user, theme: state.theme }))(App);');
  assert.deepEqual(result.reduxProps, ['user', 'theme']);
});

test('connect with mapState passed by name resolves an arrow declared in the file', () => {
  const result = parse(
    'function App() {}\nconst mapStateToProps = state => { return { user: state.user }; };\nexport default connect(mapStateToProps)(App);'
  );
  assert.deepEqual(result.reduxProps, ['user']);
});

test('connect with mapState passed by name resolves a function declaration, even one declared later', () => {
  const result = parse(
    'function App() {}\nexport default connect(mapState)(App);\nfunction mapState(state) { return { a: state.a, b: state.b }; }'
  );
  assert.deepEqual(result.reduxProps, ['a', 'b']);
});

test('connect mapState preserves output keys and guard reads across if/else, switch and try', () => {
  const mixed = parse('connect(s => { if (s.a) { return { a: 1 }; } return { b: 2 }; })(App);');
  assert.deepEqual(mixed.reduxProps, ['a', 'b']);
  const nested = parse('connect(s => { if (s.a) { return { a: 1, c: 3 }; } else { return { b: 2, a: 4 }; } })(App);');
  assert.deepEqual(nested.reduxProps, ['a', 'c', 'b']);
  const other = parse(
    'connect(function (s) { switch (s.k) { case 1: return { x: 1 }; default: try { return { y: 2 }; } catch (e) { return { z: 3 }; } } })(App);'
  );
  assert.deepEqual(other.reduxProps, ['x', 'y', 'z', 'k']);
});

test('connect mapDispatch with nested returns collects every returned object', () => {
  const result = parse('connect(null, d => { if (d) { return { a: 1 }; } return { b: 2 }; })(App);');
  assert.deepEqual(result.actions, ['a', 'b']);
});

test('store reads inside a nested function are not counted', () => {
  const result = parse(
    'connect(s => { const pick = k => { return { inner: k }; }; function h() { return { inner2: s.inner2 }; } return { outer: pick(s.outer) }; })(App);'
  );
  assert.deepEqual(result.reduxProps, ['outer']);
  assert.deepEqual(
    parse('connect(s => { const f = () => { return { inner: 1 }; }; return f(); })(App);').reduxProps,
    []
  );
});

test('connect with an unresolvable mapState identifier records nothing', () => {
  const result = parse('import { mapState } from "./sel";\nfunction App() {}\nexport default connect(mapState)(App);');
  assert.deepEqual(result.reduxProps, []);
  assert.deepEqual(parse('connect(missing)(App);').reduxProps, []);
});

test('connect mapDispatch as an object records shorthand and renamed action keys', () => {
  const result = parse('function App() {}\nexport default connect(null, { addTodo, remove: removeTodo })(App);');
  assert.deepEqual(result.actions, ['addTodo', 'remove']);
  assert.deepEqual(result.reduxProps, []);
});

test('connect mapDispatch as a function or arrow returning an object records its keys', () => {
  assert.deepEqual(
    parse('connect(null, dispatch => ({ add: () => dispatch({ type: "ADD" }) }))(App);').actions,
    ['add']
  );
  assert.deepEqual(
    parse('connect(null, function (dispatch) { return { add: 1, del: 2 }; })(App);').actions,
    ['add', 'del']
  );
});

test('connect mapDispatch passed by name resolves a function declared in the file', () => {
  const result = parse(
    'const mapDispatch = dispatch => ({ save: () => dispatch({ type: "S" }) });\nconnect(null, mapDispatch)(App);'
  );
  assert.deepEqual(result.actions, ['save']);
  assert.deepEqual(parse('import { md } from "./x";\nconnect(null, md)(App);').actions, []);
});

test('useSelector records the store path it reads and useDispatch records nothing', () => {
  const result = parse(
    'function C() { const a = useSelector(s => s.a); const b = useSelector(s => s.b); const d = useDispatch(); }'
  );
  assert.deepEqual(result.reduxProps, ['a', 'b']);
});

test('useSelector with a nested member chain records the dotted path', () => {
  assert.deepEqual(
    parse('function Forecast() { useSelector(s => s.weather.daily); }').reduxProps,
    ['weather.daily']
  );
});

test('useSelector records paths from parameter and local destructuring', () => {
  const result = parse(`function Forecast() {
    useSelector(({ weather: { hourly: rows } }) => rows);
    useSelector(state => {
      const { alerts: notices } = state.weather;
      return notices;
    });
  }`);
  assert.deepEqual(result.reduxProps, ['weather.hourly', 'weather.alerts']);
});

test('connect records a nested store path rather than its output prop alias', () => {
  const result = parse(`function Forecast() {}
    connect(state => ({ outlook: state.weather.daily }))(Forecast);`);
  assert.deepEqual(result.reduxProps, ['weather.daily']);
});

test('connect keeps a selector prop alongside another prop’s static store path', () => {
  const result = parse('connect(state => ({ items: getItems(state), title: state.page.title }))(App);');
  assert.deepEqual(result.reduxProps, ['items', 'page.title']);
});

test('connect keeps the output prop for a dynamic computed store read', () => {
  const result = parse('connect(state => ({ item: state.byId[id] }))(App);');
  assert.deepEqual(result.reduxProps, ['item']);
  assert.deepEqual(
    parse('connect(state => ({ item: state.byId["first"]?.value }))(App);').reduxProps,
    ['byId.first.value']
  );
});

test('connect keeps each output prop when all store reads are through selector calls', () => {
  const result = parse(`connect(state => ({
    items: getItems(state),
    details: { ...getDetails(state) },
  }))(App);`);
  assert.deepEqual(result.reduxProps, ['items', 'details']);
});

test('connect preserves a fallback from one return even when the same prop has a path in another', () => {
  const result = parse(`connect(state => state.ready
    ? { title: state.page.title }
    : { title: selectTitle(state) })(App);`);
  assert.deepEqual(result.reduxProps, ['page.title', 'title', 'ready']);
});

test('connect attributes destructured store paths to the props that use them', () => {
  const result = parse(`connect(({ page, lists }) => {
    const { title } = page;
    return { heading: title, items: selectItems(lists) };
  })(App);`);
  assert.deepEqual(result.reduxProps, ['page.title', 'lists']);
});

test('connect preserves legacy keys for literals and ownProps values', () => {
  const result = parse(`connect((state, ownProps) => ({
    enabled: true, id: ownProps.id, heading: state.page.title,
  }))(App);`);
  assert.deepEqual(result.reduxProps, ['enabled', 'id', 'page.title']);
});

test('useSelector that is not a plain member chain records nothing', () => {
  assert.deepEqual(parse('function C() { useSelector(s => s); }').reduxProps, []);
  assert.deepEqual(parse('function C() { useSelector(s => s[k]); }').reduxProps, []);
});

test('useSelector whose member chain is rooted at another variable records nothing', () => {
  assert.deepEqual(parse('function C() { useSelector(s => other.a); }').reduxProps, []);
});

test('useSelector given a same-file named selector resolves it', () => {
  const result = parse('const selectUser = s => s.user;\nfunction C() { useSelector(selectUser); }');
  assert.deepEqual(result.reduxProps, ['user']);
});

test('connect adds its keys to those from useSelector, without duplicates', () => {
  const result = parse(
    'function C() { useSelector(s => s.x); }\nconnect(s => ({ a: s.a, b: s.b }))(C);'
  );
  assert.deepEqual(result.reduxProps, ['x', 'a', 'b']);
});

test('default, named (aliased) and namespace imports populate importMap by local name', () => {
  const result = parse(
    'import React from "react";\nimport Def, { Named as Alias, Plain } from "./n";\nimport * as Mod from "./m";'
  );
  assert.deepEqual(result.importMap, {
    React: 'react',
    Def: './n',
    Alias: './n',
    Plain: './n',
    Mod: './m',
  });
});

test('side-effect-only imports add nothing to importMap', () => {
  assert.deepEqual(parse('import "./styles.css";').importMap, {});
});

test('JSX children: capitalised elements only, de-duplicated, with merged props', () => {
  const result = parse(
    'function App() { return <div><TodoItem id="1" /><TodoItem done /><span /><Counter {...rest} /></div>; }'
  );
  assert.deepEqual(result.children, ['TodoItem', 'Counter']);
  assert.deepEqual(result.props, {
    TodoItem: ['id', 'done'],
    Counter: ['...spread'],
  });
});

test('children inside fragments and nested elements are found', () => {
  const result = parse('function App() { return <><div><Inner /></div></>; }');
  assert.deepEqual(result.children, ['Inner']);
});

test('a child with no attributes gets an empty props list', () => {
  assert.deepEqual(parse('function App() { return <Kid />; }').props, { Kid: [] });
});

test('a member-expression element is recorded by its full dotted name', () => {
  const result = parse('import * as Mod from "./m";\nfunction App() { return <Mod.Inner />; }');
  assert.deepEqual(result.children, ['Mod.Inner']);
  assert.deepEqual(result.importMap, { Mod: './m' });
});

test('a deeper member-expression element keeps every segment; lowercase last property is excluded', () => {
  const result = parse('function App() { return <><A.B.C /><motion.div /></>; }');
  assert.deepEqual(result.children, ['A.B.C']);
  assert.deepEqual(result.props, { 'A.B.C': [] });
});

test('TypeScript syntax parses', () => {
  const result = parse('const n: number = 1;\nfunction App(): JSX.Element { return <Kid />; }');
  assert.equal(result.name, 'App');
  assert.deepEqual(result.children, ['Kid']);
});

test('a file that fails to parse returns a ParseError record', (t) => {
  const { result, errors } = parseQuietly(t, 'function App() { return <div>; }');
  assert.equal(result.name, 'ParseError');
  assert.match(result.error, /Unterminated JSX contents/);
  assert.deepEqual(
    { ...result, error: undefined },
    {
      name: 'ParseError',
      state: null,
      reduxProps: [],
      actions: [],
      children: [],
      props: {},
      importMap: {},
      filePath: 'Fixture.jsx',
      error: undefined,
    }
  );
  // The parser only returns the error; the analysis reports it, so a library caller sees no output.
  assert.equal(errors.mock.callCount(), 0);
});

test('an anonymous default-exported class is named after the file basename', (t) => {
  const source = 'export default class extends React.Component { render() { return <div />; } }';
  const { result, errors } = parseQuietly(t, source);
  assert.equal(result.name, 'Fixture');
  assert.equal(result.error, undefined);
  assert.equal(errors.mock.callCount(), 0);
});

test('an anonymous default-exported class in an index file is named after its directory', () => {
  const source = 'export default class extends React.Component {}';
  assert.equal(parseComponent(source, [], '/src/Widget/index.js').name, 'Widget');
  assert.equal(parseComponent(source, [], '/src/Panel.tsx').name, 'Panel');
});

test('a .ts file with angle-bracket type assertions and generic arrows parses', () => {
  const source = [
    'export const identity = <T,>(x: T): T => x;',
    'export function toNumber(value: unknown) { return <number>value; }',
  ].join('\n');
  const result = parseComponent(source, [], 'util.ts');
  assert.equal(result.error, undefined);
});

test('a .tsx file still parses JSX', () => {
  const result = parseComponent('export default function Panel() { return <Card />; }', [], 'Panel.tsx');
  assert.equal(result.error, undefined);
  assert.deepEqual(result.children, ['Card']);
});

test('a class with a legacy decorator parses', () => {
  const source = [
    'function observer(c) { return c; }',
    '@observer',
    'export default class Store extends React.Component { state = { ready: false }; render() { return <View />; } }',
  ].join('\n');
  const result = parse(source);
  assert.equal(result.error, undefined);
  assert.equal(result.name, 'Store');
  assert.deepEqual(result.state, ['ready']);
  assert.deepEqual(result.children, ['View']);
});

test('hooks called through a namespace, such as React.useState, are recorded', () => {
  const source = [
    "import * as React from 'react';",
    "import * as ReactRedux from 'react-redux';",
    'export default function Clock() {',
    '  const [time, setTime] = React.useState(0);',
    '  const [mode, dispatch] = React.useReducer(reducer, "auto");',
    '  const zone = ReactRedux.useSelector(state => state.settings.zone);',
    '  return <Face time={time} />;',
    '}',
  ].join('\n');
  const result = parse(source);
  assert.deepEqual(result.state, ['time', 'mode']);
  assert.deepEqual(result.reduxProps, ['settings.zone']);
});

test('a useState called on an object other than React is not recorded as state', () => {
  const source = [
    "import * as React from 'react';",
    'export default function Panel() {',
    '  const [x] = cache.useState();',
    '  const [time, setTime] = React.useState(0);',
    '  return <Face time={time} />;',
    '}',
  ].join('\n');
  const result = parse(source);
  assert.deepEqual(result.state, ['time']);
});
