# react-ast-parser

A CLI that maps React component dependencies from the Babel AST and draws them as Graphviz graphs. It is for someone reading an unfamiliar React codebase who wants the component tree and the Redux wiring in one picture.

![Example graph of a small weather app: a Redux store, three React components and two modules, grouped by folder](docs/example.svg)

*Output for a small made-up weather app. Solid arrows are renders, dashed arrows are imports, dotted arrows are Redux reads.*

## What it does

- Starts from one component file and recursively follows static relative imports and `paths` aliases such as `@/*`, including side-effect imports and re-exports. It finds components, hooks, utilities, and other source modules. Use `--components-only` to follow only imports referenced by JSX children.
- Reports, per component, the state it declares (class `state`, `useState`, `useReducer`), the Redux store keys it reads, the Redux actions it binds, its children, and the props it passes to each child.
- Prints a text tree and JSON of that data, and writes a Graphviz graph named after the entry component. With `--cypher` it also writes a Cypher script for Neo4j (see "Graph database export").

## Requirements

- Node.js. It was tested on the current LTS (`.nvmrc`); the test suite needs Node 18 or newer.
- Graphviz, only for the SVG. Without it the run still writes the DOT file, prints how to install Graphviz and exits 0. Downloads: https://graphviz.org/download/ (macOS `brew install graphviz`, Ubuntu/Debian `sudo apt-get install graphviz`, Windows `choco install graphviz`).

## Install

The package is not published to npm. Install it from a clone:

```bash
git clone https://github.com/jose-m-hernandez/react-ast-parser.git
cd react-ast-parser
npm install
npm install -g .
```

Or run it from the clone without installing:
```bash
node main.js ./path/to/component.jsx
```

## Run

From a clone, run the bundled fixture:

```bash
node main.js test/fixtures/tree/App.jsx
```

It prints a tree of the components it found:

```
Analyzing component structure...

- App
  -> TodoList
  -> Counter
  - TodoList
    -> TodoItem
    - TodoItem
  - Counter
```

It then prints JSON with these fields:

| Field | Contents |
| --- | --- |
| `components` | The entry file, files resolved from JSX children, and other imported files containing JSX. Records contain `name`, `state`, `reduxProps` (Redux store paths), `actions`, `children`, `props`, `importMap`, and `filePath`. When a JSX child resolves to a file, `renderTargets` maps the child name to that file's absolute path. |
| `modules` | Other imported source files. Each record has `name`, `filePath`, and an optional `error` if parsing failed. |
| `imports` | One record per importing file and resolved dependency, with absolute file paths in `source` and `target`. An imported component used in JSX appears here and in the parent's `children`. |

With `--components-only`, JSON has only the original `components` field and records. The CLI writes `App.dot` and, when Graphviz is installed, `App.svg`. With `--cypher`, it also writes `App.cypher`.

Output goes into the current directory. The filenames use the parsed entry component name. Rerunning overwrites existing output files, so two entries with the same component name overwrite each other's output when run in the same directory. If the parser cannot determine a component name, the CLI uses the input filename without its extension. It replaces characters outside ASCII letters, digits, and underscores with underscores and caps the name at 100 characters.

## Options and exit codes

```bash
node main.js <component-file> [options]
```

| Option | Effect |
| --- | --- |
| `--debug` | Show detailed parsing information, including how each import is resolved. |
| `--quiet` | Suppress console output during analysis. |
| `--graph-only` | Generate only the graph; skip the JSON. |
| `--json-only` | Print only the JSON; skip graph generation. |
| `--components-only` | Use the original JSX-child traversal and output formats. |
| `--cypher` | Also write a Cypher script for Neo4j (see "Graph database export"). |

Exit status: 0 on success; 1 for a usage error or a missing input file; 2 when any file failed to parse (all output is still written).

## What the graph shows

- DOT and SVG group source files by directory relative to the entry file (`.` for the entry directory), then by file extension. The legend describes the fills, edge styles, and parse errors present in the graph.
- Rounded source nodes use a pale teal fill for JSX and TSX and a pale green fill for other source files. Components show their name and a `State:` line. Modules show their path relative to the entry directory.
- A solid grey arrow runs from a component to each child it renders. The label shows the props passed to that child. For more than four props, the label shows the first four followed by `+N more`. JSON and Cypher include the full list.
- A dashed grey arrow labelled `imports` connects an importing file to its dependency. If the graph already shows a solid render arrow between the same files in that direction, the solid arrow serves both.
- The Redux Store has a pale purple fill. Dotted grey arrows point from the store to components for the store keys they read, and from components to the store for the actions they bind.
- A file that failed to parse has a red outline and a red `Error:` message.

`useSelector` and `connect()`'s `mapStateToProps` report static paths read from the first parameter. For example, `s => s.weather.daily`, `({ weather: { daily } }) => daily`, and `s => ({ outlook: s.weather.daily })` all report `weather.daily`. The parser follows direct member reads and object destructuring in parameters and local declarations of inline or same-file named functions.

For each returned `mapStateToProps` property, the parser reports its static store paths when it can trace them. It keeps the output property name as a fallback for values such as `selectItems(state)` and `state.byId[id]`, and preserves legacy output names for literals and `ownProps` values. A `mapStateToProps` or `useSelector` function imported from another file is outside this analysis.

`connect()` records actions from `mapDispatchToProps`. Actions dispatched through `useDispatch` are outside this analysis. Component state comes from class `state`, `this.state` in a constructor, `useState`, and `useReducer`.

## Graph database export

`--cypher` writes a `.cypher` file using the same entry-based stem as the DOT
file, including when `--json-only` or `--graph-only` is set. The CLI reports
the generated filename unless `--quiet` is set. The file
is a plain Cypher script (Neo4j 5 syntax). The tool needs no Neo4j driver and no
running server.

| Kind | Label or type | Properties |
| --- | --- | --- |
| Node | `Component` | `name`, `file` (relative to the directory of the analyzed file, forward slashes; absent for a child that never resolved), `parseError` (boolean), `state` (list; omitted when none) |
| Node | `Module` | `file` (relative to the entry directory, forward slashes), `name`, `parseError` (boolean) |
| Node | `StoreKey` | `name`, one per Redux store path |
| Node | `Action` | `name`, one per action name |
| Relationship | `IMPORTS` | Connects a `Component` or `Module` to a `Component` or `Module` |
| Relationship | `(Component)-[:RENDERS]->(Component)` | `props` (list, may be empty) |
| Relationship | `(Component)-[:SELECTS]->(StoreKey)` | none |
| Relationship | `(Component)-[:DISPATCHES]->(Action)` | none |

The script creates uniqueness constraints on `name` for components, store keys, and actions, and on `file` when there are module nodes
(`IF NOT EXISTS`), then uses `MERGE` for every node and relationship, so loading
it twice gives the same graph. Output is sorted and byte-identical for the same input.

The script
only adds and updates (it is `MERGE`-only), so components, edges and properties
that you have since removed from the source **persist** after a re-load. The one
exception is a property of a node that still exists: when a Component's `state`
is null or its `file` is absent, its statement ends in `REMOVE n.state` or
`REMOVE n.file`, so a re-load clears a stale value. To mirror a changed
codebase exactly, clear the database before loading (for example
`MATCH (n) DETACH DELETE n;`, or start from an empty database).

Load it with:

```bash
cypher-shell -u <user> -p <password> -f <generated-cypher-file>
```

or paste it into Neo4j Browser. For example, the components that select the
store key `user`:

```cypher
MATCH (c:Component)-[:SELECTS]->(:StoreKey {name: 'user'}) RETURN c.name, c.file;
```

**Known limit:** a Component is keyed by `name`, the same key the DOT output
uses. Two components with the same name in different files merge into one node
(the first one found supplies `file` and `state`).

The tests check the generated script's text and shape.

### Live Neo4j check (opt-in)

`test/neo4j.live.test.js` runs the script against a real Neo4j.
It is skipped unless `NEO4J_URL` is set, so `npm test` makes no network call.
Set `NEO4J_URL` (for example `http://localhost:7474`) and `NEO4J_PASSWORD`; `NEO4J_USER` (default `neo4j`) and `NEO4J_DATABASE` (default `neo4j`) are optional.
It needs an empty database and refuses to run otherwise; afterwards it deletes every node and drops only the constraints it created.
It loads the `tree` fixture's script twice, then checks node and relationship counts and sample queries, and that the second load changed nothing.
It was run against Neo4j Community 2026.09.0 on a local machine on 2026-10-22.

## What it does not do

- By default, import paths that are not aliases must start with `./` or `../` (including `.` and `..` for directory imports). The resolver accepts `.jsx`, `.js`, `.tsx`, `.ts`, `.mjs`, `.cjs`, `.mts`, and `.cts` files, including extensionless paths to those files and directories with an `index` file of those types. Assets such as styles, images, and JSON are skipped, as are package imports.
- Path aliases are resolved only from `compilerOptions.paths` (with `baseUrl` when set) in the nearest `tsconfig.json` or `jsconfig.json` that declares it, searched upward from the importing file. An alias declared only in a config that `extends` another file is not seen. Aliases such as `@/*` resolve to source files; a style, image or JSON behind one is skipped like a relative one.
- Dynamic `import()` and `require()` are not followed.
- A child whose import does not resolve is not analysed: it has no entry in the JSON `components` list and no state or children, though its parent still lists it and the graph still draws the arrow to it. The run prints a warning naming it.
- Components are keyed by name, so two components with the same name in different files merge.
- Only the Babel `jsx` and `typescript` plugins are enabled, so Flow syntax does not parse.

## Troubleshooting

- `Graphviz is not installed`: install Graphviz (see Requirements). The CLI still writes the DOT file and prints a command to convert it to SVG when `--quiet` is off.
- `Circular import detected: <file>`: a file imports, directly or through others, a file already on the current traversal path. The edge remains visible and the file is parsed once. With `--components-only`, the same warning also appears for shared children.
- `Error parsing file <path>` and `Parse error in <file>`: Babel could not parse that file. It appears as a pink node in the graph and the run exits 2; every other file is still processed.
- `Could not resolve component '<Name>'`: the import for that JSX element did not resolve to a file (see "What it does not do"). Run with `--debug` to see how each import was resolved and which imports were available.
- `Could not resolve alias '<source>' from <file>`: an import that matches a `paths` alias, or starts with `@/`, resolves to no source file. An alias that points at a style, image or JSON file is skipped without a warning.

## Tests

After `npm install`, `npm test` runs the `node --test` suite in `test/`. It needs no Graphviz and makes no network call.
One test, the live Neo4j check described above, is skipped unless `NEO4J_URL` is set.

## License

ISC. See [LICENSE](LICENSE).
