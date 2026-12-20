# react-ast-parser

[![CI](https://github.com/jose-m-hernandez/react-ast-parser/actions/workflows/ci.yml/badge.svg)](https://github.com/jose-m-hernandez/react-ast-parser/actions/workflows/ci.yml)
![Node 18+](https://img.shields.io/badge/node-%3E%3D18-339933)
![License: ISC](https://img.shields.io/badge/license-ISC-blue)

**Point it at one React file and get a map of the app behind it: which component renders which,
what state each one keeps, and where Redux is read and written.** It reads the code with Babel's
parser and never runs it, so it works on a codebase you just cloned and can't build yet.

![Component graph of a small notes app: NotesPage renders Header, FilterBar, NotesList and a sheet; NotesList renders NoteCard and EmptyState; Header and NoteCard render Badge. NotesList, NoteCard and FilterBar show their state.](docs/img/example-default.svg)

*One command on the made-up notes app in [`docs/example`](docs/example):
`node main.js docs/example/app/page.jsx`. Each box is a component, each arrow a render, and
`State:` lists the state a component declares.*

## Why

Opening an unfamiliar React codebase usually means clicking through imports for an hour to learn
how the screens fit together. This does that walk for you and draws the result, so you can:

- **onboard** onto a codebase by seeing its component tree before reading its files;
- **plan a refactor** by finding every component that reads a Redux store path or binds an action;
- **review a change** by comparing the graph before and after;
- **query a large app** by loading the graph into Neo4j ([docs/neo4j.md](docs/neo4j.md)).

## Quick start

Requires Node.js 18 or newer, and [Graphviz](https://graphviz.org/download/) for the SVG
(`brew install graphviz`, `sudo apt-get install graphviz` or `choco install graphviz`). Without
Graphviz you still get the tree, the JSON and the `.dot` file.

```bash
git clone https://github.com/jose-m-hernandez/react-ast-parser.git
cd react-ast-parser
npm install
node main.js docs/example/app/page.jsx --out-dir graphs
open graphs/NotesPage.svg   # xdg-open on Linux
```

Then point it at your own app's entry, such as `src/App.tsx` or `app/page.tsx`. To run it from
anywhere as `react-ast-parser`, install it from the clone with `npm install -g .`. It is not
published to npm.

## What you get

**A tree on the terminal**, as it walks the code:

```
- NotesPage
  -> Fragment
  -> Header
  -> FilterBar
  ...
  - Header
    -> Link
    -> Badge
    - Badge
  - FilterBar
    - notesSlice.js (module)
```

**JSON with one record per component**, for scripts and `jq`. This is the record for
[`FilterBar`](docs/example/components/FilterBar.jsx), a class component wrapped in `connect()`
(shortened):

```json
{
  "name": "FilterBar",
  "state": ["draft"],
  "reduxProps": ["notes.filter"],
  "actions": ["setFilter"],
  "exports": ["default"],
  "filePath": ".../docs/example/components/FilterBar.jsx"
}
```

**A picture that grows with flags.** The default shows only your components and renders. Add
`--redux` for the store, `--imports` for every file and import grouped by folder, `--packages` for
components from libraries, and `--props` for the props on each arrow:

![The same app drawn with --redux --imports --packages: folders group the files, dashed arrows show imports, dotted arrows show NotesList and FilterBar reading notes.filter and FilterBar binding setFilter, and grey boxes show components from react, next/link and @radix-ui/react-dialog.](docs/img/example-detailed.svg)

*`node main.js docs/example/app/page.jsx --redux --imports --packages`*

**A Neo4j script** with `--cypher`, to ask questions such as "which components read
`notes.filter`, and what renders them?" See [docs/neo4j.md](docs/neo4j.md).

## What it understands

- **Function and class components**, including several per file, `memo()`, `forwardRef()`,
  `connect(...)(Component)`, and anonymous default exports, which are named after their file.
- **State** from `useState`, `useReducer` (also as `React.useState`), class `state` and
  `this.state` in a constructor.
- **Redux** store paths read by `useSelector` and `mapStateToProps`, traced through destructuring,
  so `({ notes: { filter } }) => filter` reports `notes.filter`; and actions bound by
  `mapDispatchToProps`.
- **Imports the way your bundler resolves them**: relative paths, `tsconfig.json` or
  `jsconfig.json` `paths` aliases such as `@/components/*`, `index` files, barrel re-exports
  (`export * from`), extensionless and dotted names such as `./notes.server`.
- **JavaScript and TypeScript**: `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts`, `.cts`, and
  decorated classes.
- **Real codebases**: a file that fails to parse becomes a red box and the run carries on; an import
  cycle is reported, kept as an edge, and each file in it is parsed once.

The full rules, and what it does not follow (dynamic `import()`, `require()`, `tsconfig` `extends`,
components passed as props), are in [docs/reference.md](docs/reference.md).

## Usage

```bash
node main.js <component-file> [options]
```

| Option | Effect |
| --- | --- |
| `--redux` | Show the Redux store, the store paths each component reads and the actions it binds. |
| `--imports` | Show every component found, other source files, import arrows, and folder groups. |
| `--packages` | Show components from packages, such as `Fragment` or `SheetPrimitive.Root`. |
| `--props` | Show the props passed to each child on the render arrows. |
| `--out-dir <dir>` | Write the `.dot`, `.svg` and `.cypher` files there instead of the current directory. |
| `--cypher` | Also write a Cypher script for Neo4j. |
| `--json-only` | Print only the JSON on stdout; draw no graph. Progress and `--debug` lines go to stderr. |
| `--graph-only` | Draw only the graph; print no JSON. |
| `--components-only` | Follow only imports used as JSX children (the original, narrower walk). |
| `--quiet` | Print nothing but the JSON (warnings still go to stderr). |
| `--debug` | Show how each import resolves, on stderr. |
| `-h`, `--help` | Show the options. |

The graph flags change only the picture; the JSON and the Cypher script always contain everything.
Exit status is 0 on success, 1 for a usage error or when the input is missing, is a directory,
or cannot be read, 2 when a file failed to parse (all output is still written), 3 when Graphviz
failed and 4 when an output file could not be written. See
[docs/reference.md](docs/reference.md#exit-status).

## Use it as a library

```js
const { analyze, generateDot } = require('react-ast-parser');

const data = analyze('src/App.tsx');               // { components, modules, imports }
const readers = data.components
  .filter(c => c.reduxProps.includes('notes.filter'))
  .map(c => c.name);

const dot = generateDot(data, { redux: true });    // Graphviz source; nothing is written
```

`analyze()` prints nothing and writes nothing. Pass `{ logger: { info, warn, error, debug } }` to
see its progress and warnings. [`scripts/render-example.js`](scripts/render-example.js), which
draws the pictures above, is a complete example. The package also exports `parseFile` and
`generateCypher`.

## How it works

The CLI is a thin layer over a small library: `src/parse.js` walks each file's Babel AST,
`src/resolve.js` resolves imports, `src/analyze.js` walks the files from the entry and joins each
JSX child to the component it names, and `src/graph.js` and `src/cypher.js` turn the result into
DOT and Cypher. [docs/architecture.md](docs/architecture.md) has the diagram and the design
decisions.

## Development

```bash
npm test              # node:test suite; needs no Graphviz and no network
npm run docs:example  # re-render the pictures in docs/img (needs Graphviz)
```

CI runs the tests on Node 18, 20, 22 and 24. They cover the CLI, per-component attribution, import
resolution, DOT and Cypher output, Graphviz failures, the library API, and that the README's
example and pictures still match the code.

## License

ISC. See [LICENSE](LICENSE).
