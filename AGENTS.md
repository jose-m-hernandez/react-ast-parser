# AGENTS.md

This file provides guidance to Claude Code, Codex and other agents when working with code in this repository.

## Project Overview

react-ast-parser is a CLI and a small library that extracts React component dependencies via
Babel AST parsing and renders them as a Graphviz dependency graph (component hierarchy, state, and
Redux connections), JSON, or a Neo4j Cypher script.

## Build, Test, Run

```bash
npm install
node main.js ./path/to/component.jsx   # tree + JSON on stdout, <Entry>.dot/.svg in the current dir
node main.js docs/example/app/page.jsx --redux --imports --out-dir graphs
npm test                                # node:test suite in test/ (Node 18+); needs no Graphviz
npm run docs:example                    # re-render docs/img/*.svg (needs Graphviz)
```

Useful flags: `--debug`, `--quiet`, `--graph-only`, `--json-only`, `--out-dir <dir>`, `--cypher`, and
`--props`, `--imports`, `--packages`, `--redux` to add detail to the graph (see `--help`). Graphviz
must be installed separately (e.g. `brew install graphviz`) for SVG output.

## Layout

- `main.js`: bin shim that calls `src/cli.js`.
- `index.js`: library API (`analyze`, `parseFile`, `generateDot`, `generateCypher`); no printing or writes.
- `src/parse.js`: Babel AST walk for one file. `src/resolve.js`: import and alias resolution.
  `src/analyze.js`: the file walk that builds `{ components, modules, imports }`.
  `src/graph.js`: DOT and SVG. `src/cypher.js`: Cypher. `src/cli.js`: arguments, output, exit status.
- `docs/example`: an invented app used by the README and `test/example.test.js`.

See docs/architecture.md for the design and docs/reference.md for the full behaviour.

## Conventions

- Node.js >= 18.0.0 (per `package.json` `engines`). CommonJS. No runtime dependencies beyond Babel.
- Fixtures and examples are invented; never copy real application code into them.
- If the example app or the graph style changes, run `npm run docs:example` and commit `docs/img`.
- `UPDATE_GOLDEN=1 npm test` rewrites the golden JSON after an intended behaviour change.
