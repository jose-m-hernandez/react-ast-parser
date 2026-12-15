# How react-ast-parser works

react-ast-parser is static analysis: it reads source files with Babel and never runs them. One
entry file goes in; a plain data structure comes out; writers turn that data into a picture, JSON
and a Cypher script.

```mermaid
flowchart LR
  entry[entry file] --> analyze
  subgraph library [library: index.js]
    analyze["analyze()<br/>src/analyze.js"] -->|each file| parse["parseFile()<br/>src/parse.js"]
    analyze -->|each import and JSX child| resolve["resolver<br/>src/resolve.js"]
    analyze --> data[("{ components, modules, imports }")]
    data --> dot["generateDot()<br/>src/graph.js"]
    data --> cypher["generateCypher()<br/>src/cypher.js"]
  end
  cli["CLI<br/>main.js → src/cli.js"] --> analyze
  data --> json[JSON on stdout]
  dot --> svg[".dot and .svg (Graphviz)"]
  cypher --> cyp[.cypher]
```

## Modules

| File | Job | Side effects |
| --- | --- | --- |
| `src/parse.js` | Parses one file's source with `@babel/parser` and walks the AST with `@babel/traverse`. Finds each component the file defines and, per component, its state, Redux store reads and bound actions, JSX children, and the props passed to each child. Also records the file's imports, exports and re-exports. | None. A file that fails to parse comes back as a record with `error`. |
| `src/resolve.js` | Turns an import source into a file on disk: relative paths, `compilerOptions.paths` aliases from the nearest `tsconfig.json` or `jsconfig.json`, extensionless and dotted names (`./notes.server`), and directory `index` files. Recognises package imports without following them. | Reads the file system. Caches alias configs per run. |
| `src/analyze.js` | The walk. Starts at the entry file, parses it, follows its imports depth first, and joins every JSX child to the component it names: one in the same file, an export of another file, or a re-export through a barrel file. Detects import cycles. Builds the `components`, `modules` and `imports` lists. | Reads files. Reports progress and warnings only through the logger it is given (silent by default). |
| `src/graph.js` | `generateDotContent()` turns the data into Graphviz DOT; options add props, imports and folders, package components, and Redux arrows. `generateGraph()` writes the `.dot` file and runs `dot -Tsvg`. | The writer writes files and runs Graphviz. |
| `src/cypher.js` | `generateCypher()` turns the data into an idempotent, sorted Neo4j script; `writeCypher()` writes it. | The writer writes a file. |
| `src/cli.js` | Reads arguments, calls `analyze()`, prints the tree and JSON, writes the files, and chooses the exit status. | All of the CLI's printing and file writes. |
| `main.js` | The `bin` shim: `process.exitCode = run(argv)`. | |
| `index.js` | The library API: `analyze`, `parseFile`, `generateDot`, `generateCypher`. | None of its own. |

## Design decisions

- **One record per component, not per file.** A file such as `notes.jsx` that defines
  `NotesList`, `NoteCard` and `EmptyState` gives three records, three boxes and three Neo4j nodes.
  Each component's id is `<filePath>#<name>`, so two components with the same name in different
  files stay apart in the JSON and the graph.
- **Facts belong to the component that contains them.** State, store reads and JSX inside a
  lowercase helper or custom hook go to every component that calls it. Anything no component owns
  goes to the file's default export, else its first component.
- **Wrappers are seen through.** `memo()`, `forwardRef()` and `connect(...)(Panel)` count as the
  component they wrap, and `connect`'s `mapStateToProps` reads are credited to `Panel`.
- **Redux reads are store paths, not prop names.** `state => state.notes.filter`,
  `({ notes: { filter } }) => filter` and `s => ({ f: s.notes.filter })` all report
  `notes.filter`, so a query for "who reads `notes.filter`" finds every reader.
- **The default picture is small on purpose.** It shows only your components that the entry file
  reaches through renders. Flags add props, imports and folders, packages, and Redux back. The JSON
  and the Cypher script always have everything.
- **A bad file never stops the run.** A file that fails to parse becomes a red box and a record with
  `error`; everything else is still analysed and written, and the exit status (2) says so.
- **Output is deterministic.** The same input gives byte-identical DOT and Cypher, which keeps the
  pictures in `docs/img` and the test fixtures stable.
- **The library is silent and side-effect free.** `analyze()` takes a logger, so the CLI can print a
  tree while an editor plugin or script gets clean data.

## The two traversal modes

By default the walk follows every static import (components, hooks, utilities, re-exports), so the
graph can show `--imports`. `--components-only` keeps the original, narrower walk that follows only
imports used as JSX children, and the original JSON shape (`components` only).

## Tests

`npm test` runs the `node:test` suite: CLI behaviour, per-component attribution, import resolution
(aliases, barrels, cycles, dotted names), DOT and Cypher output, Graphviz failure handling with a
stand-in `dot`, a golden JSON file, the library API, and checks that the README's example and
pictures still match the code. A live Neo4j check runs only when `NEO4J_URL` is set. See
[reference.md](reference.md#tests).

## Where to extend it

- A new fact per component (for example `useContext` reads): add it to the definition record in
  `describeComponents()` in `src/parse.js`, then to the record built in `src/analyze.js`.
- A new picture option: add a flag to `parseArgs()` in `src/cli.js` and a branch in
  `generateDotContent()` in `src/graph.js`.
- A new output format: write a pure `generateX(data)` next to `src/cypher.js` and export it from
  `index.js`.
