# Neo4j export

`--cypher` writes a plain Cypher script (Neo4j 5 syntax) next to the DOT file, so you can load a
codebase's component graph into Neo4j and query it. The tool needs no Neo4j driver and no running
server; you load the script yourself.

```bash
node main.js src/App.jsx --cypher --json-only --out-dir graphs
cypher-shell -u <user> -p <password> -f graphs/App.cypher
```

Then ask questions the picture can't answer at scale. For example, the components that read the
store path `notes.filter`, and everything that renders them:

```cypher
MATCH (c:Component)-[:SELECTS]->(:StoreKey {name: 'notes.filter'})
OPTIONAL MATCH (parent:Component)-[:RENDERS*1..]->(c)
RETURN c.name, c.file, collect(DISTINCT parent.name) AS renderedBy;
```

## Schema

| Kind | Label or type | Properties |
| --- | --- | --- |
| Node | `Component` | `name`, `file` (relative to the directory of the analyzed file, forward slashes; absent for a component from a package or a child that never resolved), `parseError` (boolean), `state` (list; omitted when none) |
| Node | `Module` | `file` (relative to the entry directory, forward slashes), `name`, `parseError` (boolean) |
| Node | `StoreKey` | `name`, one per Redux store path |
| Node | `Action` | `name`, one per action name |
| Relationship | `IMPORTS` | Connects a `Component` or `Module` to a `Component` or `Module`. A file with several components is represented by its default export, else its first component. |
| Relationship | `(Component)-[:RENDERS]->(Component)` | `props` (list, may be empty) |
| Relationship | `(Component)-[:SELECTS]->(StoreKey)` | none |
| Relationship | `(Component)-[:DISPATCHES]->(Action)` | none |

The script creates uniqueness constraints on `name` for components, store keys and actions, and on
`file` when there are module nodes (`IF NOT EXISTS`), then uses `MERGE` for every node and
relationship, so loading it twice gives the same graph. Output is sorted and byte-identical for the
same input.

## Re-loading after the code changes

The script only adds and updates (it is `MERGE`-only), so components, edges and properties that you
have since removed from the source **persist** after a re-load. The one exception is a property of a
node that still exists: when a Component's `state` is null or its `file` is absent, its statement
ends in `REMOVE n.state` or `REMOVE n.file`, so a re-load clears a stale value. To mirror a changed
codebase exactly, clear the database before loading (for example `MATCH (n) DETACH DELETE n;`, or
start from an empty database).

## Known limit

A Component is keyed by `name`. Two components with the same name in different files merge into one
node (the first one found supplies `file` and `state`), although the JSON and the graph keep them
apart.

## Live Neo4j check (opt-in)

`test/neo4j.live.test.js` runs the script against a real Neo4j.
It is skipped unless `NEO4J_URL` is set, so `npm test` makes no network call.
Set `NEO4J_URL` (for example `http://localhost:7474`) and `NEO4J_PASSWORD`; `NEO4J_USER` (default `neo4j`) and `NEO4J_DATABASE` (default `neo4j`) are optional.
It needs an empty database and refuses to run otherwise; afterwards it deletes every node and drops only the constraints it created.
It loads the `tree` fixture's script twice, then checks node and relationship counts and sample queries, and that the second load changed nothing.
It was run against Neo4j Community 2026.09.0 on a local machine on 2026-10-22.
