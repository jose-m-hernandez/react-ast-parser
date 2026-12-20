# Reference

Everything the CLI writes, what each part of the picture means, how imports are resolved, and what
the analysis does not cover. For a tour, start with the [README](../README.md); for how the code is
organised, see [architecture.md](architecture.md).

- [Output files](#output-files)
- [JSON](#json)
- [The picture](#the-picture)
- [What counts as a component](#what-counts-as-a-component)
- [State and Redux](#state-and-redux)
- [Import resolution](#import-resolution)
- [What it does not do](#what-it-does-not-do)
- [Troubleshooting](#troubleshooting)
- [Tests](#tests)

## Output files

The CLI writes `<Entry>.dot` and, when Graphviz is installed, `<Entry>.svg`; with `--cypher` it also
writes `<Entry>.cypher`. They go into the current directory, or into `--out-dir <dir>`, which is
created when missing.

`<Entry>` is the parsed entry component's name, such as `NotesPage`. If the parser cannot determine
one, the CLI uses the input filename without its extension. Characters outside ASCII letters, digits
and underscores become underscores, and the name is capped at 100 characters. Rerunning overwrites
existing files, so two entries with the same component name overwrite each other's output in the
same directory.

## JSON

The JSON goes to stdout. With `--json-only`, or with `--quiet`, stdout is exactly one JSON document,
ready for `jq`; the progress lines and the `--debug` lines go to stderr. Without either flag, stdout
also has the component tree and the graph messages:

```bash
node main.js docs/example/app/page.jsx --json-only --quiet | jq '.components[] | {name, state, reduxProps, actions}'
```

| Field | Contents |
| --- | --- |
| `components` | One record per component: each component defined in the entry file, in files resolved from JSX children, and in other imported files containing JSX. Records contain `name`, `state`, `reduxProps` (Redux store paths), `actions`, `children`, `props`, `importMap` (the file's imports), `filePath`, `id` (`<filePath>#<name>`), `exports` (the names the file exports it under, such as `default`), `childIds` (child name to the `id` of the component it renders) and `childPackages` (child name to the package it comes from, such as `react`). When a JSX child resolves to a file, `renderTargets` maps the child name to that file's absolute path. |
| `modules` | Other imported source files. Each record has `name`, `filePath`, and an optional `error` if parsing failed. |
| `imports` | One record per importing file and resolved dependency, with absolute file paths in `source` and `target`. An imported component used in JSX appears here and in the parent's `children`. |

With `--components-only`, JSON has only the `components` field. File paths are absolute.

## The picture

By default the graph is small: one rounded box per component that the entry file's components reach through renders, and one solid grey arrow from each parent to each child it renders, laid out left to right. A component's box shows a `State:` line only when it declares state (the first three names, then `+N more`). JSX and TSX components have a pale teal fill, other source files a pale green one, and the legend lists the fills and arrows present.

- Components from packages, such as `Fragment`, `Link` from `next/link` or `SheetPrimitive.Root`, are hidden. With `--packages` they are pale grey boxes labelled with their package.
- A child that resolves to no component, such as an import of a missing file, is a dashed box.
- Two components with the same name in different files are separate boxes, labelled with the file when the names clash.
- `--props` labels each render arrow with the props passed to that child. For more than four props, the label shows the first four followed by `+N more`.
- `--imports` draws every component found, including those the entry does not reach, and the other source files as boxes labelled with their path relative to the entry directory. A dashed grey arrow labelled `imports` connects an importing file to its dependency, unless a render arrow already joins the two files. Boxes are grouped by directory relative to the entry file (`.` for the entry directory), then by file extension.
- `--redux` adds the Redux Store with a pale purple fill. Dotted grey arrows point from the store to components for the store keys they read, and from components to the store for the actions they bind.
- A file that failed to parse has a red outline and a red `Error:` message.

The flags change only the picture; the JSON and Cypher always contain everything.

## What counts as a component

A module-level function, class or variable whose name starts with a capital letter (`ALL_CAPS`
constants excluded), and an anonymous default export, which is named after its file (or its folder
for `index` files). Wrappers such as `memo()`, `forwardRef()` and `connect()(Panel)` count as the
component they wrap. A definition is listed when it contains JSX or something renders it. JSX,
state and store reads inside a lowercase helper or custom hook in the same file belong to the
components that use it; anything no component owns belongs to the file's default export, else its
first component. A file with no such definition is one component record.

## State and Redux

Component state comes from class `state`, `this.state` in a constructor, `useState` and
`useReducer`, including calls through a namespace such as `React.useState`.

`useSelector` and `connect()`'s `mapStateToProps` report static paths read from the first
parameter. For example, `s => s.weather.daily`, `({ weather: { daily } }) => daily`, and
`s => ({ outlook: s.weather.daily })` all report `weather.daily`. The parser follows direct member
reads and object destructuring in parameters and local declarations of inline or same-file named
functions.

For each returned `mapStateToProps` property, the parser reports its static store paths when it can
trace them. It keeps the output property name as a fallback for values such as `selectItems(state)`
and `state.byId[id]`, and preserves legacy output names for literals and `ownProps` values. A
`mapStateToProps` or `useSelector` function imported from another file is outside this analysis.

`connect()` records actions from `mapDispatchToProps`, as an object or a function returning one.
Actions dispatched through `useDispatch` are outside this analysis.

## Import resolution

The walk starts at the entry file and follows static imports, side-effect imports and re-exports
(`export * from`, `export { X } from`) depth first. Each JSX child is joined to the component it
names: one in the same file, a default or named export of another file, or a re-export through a
barrel file such as `ui/index.js`. A file reached twice is parsed once; a file that imports one
already on the current path is reported as a cycle and the edge is kept.

## What it does not do

- By default, import paths that are not aliases must start with `./` or `../` (including `.` and `..` for directory imports). The resolver accepts `.jsx`, `.js`, `.tsx`, `.ts`, `.mjs`, `.cjs`, `.mts`, and `.cts` files, including extensionless paths to those files, dotted names such as `./notes.server` for `notes.server.js`, and directories with an `index` file of those types. Assets such as styles, images, and JSON are skipped, as are package imports.
- Path aliases are resolved only from `compilerOptions.paths` (with `baseUrl` when set) in the nearest `tsconfig.json` or `jsconfig.json` that declares it, searched upward from the importing file. An alias declared only in a config that `extends` another file is not seen. Aliases such as `@/*` resolve to source files; a style, image or JSON behind one is skipped like a relative one.
- Dynamic `import()` and `require()` are not followed.
- A child whose import does not resolve is not analysed: it has no entry in the JSON `components` list and no state or children, though its parent still lists it and the graph draws a dashed box for it. The run prints a warning naming it. A child rendered from a variable, such as `<Icon />` where `Icon` is a prop, is reported the same way.
- A component defined inside another component, or rendered as a static property such as `<Select.Option />` of a default import, is not a separate node; the latter joins the default export.
- In the Cypher export components are keyed by name, so two components with the same name in different files merge there (see [neo4j.md](neo4j.md#known-limit)).
- Components passed as props (`<Layout sidebar={Nav} />`) are not drawn as renders.
- Files are parsed with Babel's `typescript` and `decorators-legacy` plugins, plus `jsx` for every extension except `.ts`, `.mts` and `.cts`. Flow syntax does not parse.

## Troubleshooting

Run with `--debug` to see how each import resolves and which imports a file had.

- `Graphviz is not installed`: install Graphviz (see Requirements). The CLI still writes the DOT file and prints a command to convert it to SVG when `--quiet` is off.
- `Circular import detected: <file>`: a file imports, directly or through others, a file already on the current traversal path. The edge remains visible and the file is parsed once. With `--components-only`, the same warning also appears for shared children.
- `Error parsing file <path>` and `Parse error in <file>`: Babel could not parse that file. It appears as a red-outlined box in the graph and the run exits 2; every other file is still processed.
- `Graphviz failed` and `The picture is incomplete`: Graphviz could not draw the graph, often because it is too large. The run exits 3 and removes any partial SVG; the DOT file is complete. Try a smaller entry file, or leave out `--imports`, `--packages` and `--props`.
- `Could not resolve component '<Name>'`: the import for that JSX element did not resolve to a file (see "What it does not do"). Components from packages are not warned about. Run with `--debug` to see how each import was resolved and which imports were available.
- `Could not resolve alias '<source>' from <file>`: an import that matches a `paths` alias, or starts with `@/`, resolves to no source file. An alias that points at a style, image or JSON file is skipped without a warning.
- `Failed to write <file>` or `Could not create <dir>`: an output file or the `--out-dir` directory could not be written, for example because a folder has that name or the disk is read-only. The run exits 4.
- `Unknown option: <flag>`: the flag is mistyped or not supported. Run with `--help` for the list. The run exits 1 and writes nothing.

## Exit status

| Status | Meaning |
| --- | --- |
| 0 | Success. Also when Graphviz is not installed: the DOT file is written and the CLI prints how to convert it. |
| 1 | Usage error (no file, an unknown option, a second file), or the input is missing, a directory, or a file that cannot be read. Nothing is written. |
| 2 | A file failed to parse. All output is still written. |
| 3 | Graphviz is installed but failed, so no new SVG is written. An SVG from an earlier run is kept. The DOT file is complete. Takes precedence over 2 and 4. |
| 4 | A `.dot` or `.cypher` file, or the `--out-dir` directory, could not be written, a partial `.svg` could not be removed, or a finished picture could not be published: an existing `.svg` that is read-only or a symbolic link is not replaced. Takes precedence over 2. |

## Tests

After `npm install`, `npm test` runs the `node --test` suite in `test/` on Node 18 or newer. It needs
no Graphviz (the Graphviz failure tests put a stand-in `dot` on `PATH`, on macOS and Linux only) and
makes no network call. The live Neo4j check is skipped unless `NEO4J_URL` is set; see
[neo4j.md](neo4j.md#live-neo4j-check-opt-in).

`UPDATE_GOLDEN=1 npm test` rewrites `test/fixtures/tree.expected.json` after an intended change.
`npm run docs:example` re-renders the README pictures in `docs/img` (needs Graphviz).
