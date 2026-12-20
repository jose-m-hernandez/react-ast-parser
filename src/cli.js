'use strict';

// The command line: read the arguments, run the analysis, print the tree and JSON, write the
// graph and Cypher files, and choose the exit status. Everything else lives in the library.

const fs = require('fs');
const path = require('path');
const { analyze } = require('./analyze');
const generateGraph = require('./graph');
const { writeCypher } = require('./cypher');

function parseArgs(args) {
  const config = {
    filePath: null,
    debug: false,
    quiet: false,
    cypher: false,
    componentsOnly: false,
    help: false,
    outDir: '.',
    outputFormat: 'both', // 'both', 'json', 'graph'
    graph: { props: false, imports: false, packages: false, redux: false },
  };
  const graphFlags = { '--props': 'props', '--imports': 'imports', '--packages': 'packages', '--redux': 'redux' };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--debug') {
      config.debug = true;
    } else if (args[i] === '--quiet') {
      config.quiet = true;
    } else if (args[i] === '--components-only') {
      config.componentsOnly = true;
    } else if (args[i] === '--cypher') {
      config.cypher = true;
    } else if (args[i] === '--json-only') {
      config.outputFormat = 'json';
    } else if (args[i] === '--graph-only') {
      config.outputFormat = 'graph';
    } else if (graphFlags[args[i]]) {
      config.graph[graphFlags[args[i]]] = true;
    } else if (args[i] === '--out-dir' || args[i].startsWith('--out-dir=')) {
      let value;
      if (args[i] !== '--out-dir') value = args[i].slice('--out-dir='.length);
      // A following option is not the directory; --out-dir=<dir> still allows a leading hyphen.
      else if (!/^-./.test(args[i + 1] ?? '')) value = args[++i];
      if (!value) config.error ||= '--out-dir needs a directory.';
      else config.outDir = value;
    } else if (args[i] === '--help' || args[i] === '-h') {
      config.help = true;
    } else if (args[i].startsWith('-') && args[i] !== '-') {
      config.error ||= `Unknown option: ${args[i]}`;
    } else if (config.filePath) {
      config.error ||= `Only one component file can be analyzed at a time (got ${config.filePath} and ${args[i]}).`;
    } else {
      config.filePath = args[i];
    }
  }

  return config;
}

function graphOutputStem(entryPath, entryComponent) {
  const name = entryComponent && !entryComponent.error && entryComponent.name !== 'Unknown'
    ? entryComponent.name
    : path.parse(entryPath).name;
  const safeName = name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 100);
  return safeName || 'component';
}

function printUsage() {
  console.log(`
Usage: react-ast-parser <component-file-path> [options]

Output:
  --json-only        Output only JSON, skip graph generation
  --graph-only       Generate only the graph, skip JSON output
  --cypher           Also write a Cypher script for Neo4j
  --out-dir <dir>    Write the .dot, .svg and .cypher files there (created if
                     missing; default: the current directory)
  --quiet            Suppress console output during analysis
  --debug            Show detailed parsing information

What to follow:
  --components-only  Follow only imports used as JSX children

The graph shows, by default, one box per component reachable from the entry
file and one arrow per parent and child, left to right. These add detail back
(the JSON always has everything):
  --props            Prop names on the render arrows
  --imports          Every component, other source files, import arrows and folders
  --packages         Components from packages, such as Fragment or SheetPrimitive.Root
  --redux            The Redux store, the store keys each component reads and its actions

  -h, --help         Show this help

Exit status: 0 success, 1 usage error, or an input that is missing, a directory or unreadable,
2 a file failed to parse, 3 Graphviz failed (the picture is incomplete), 4 an output file could
not be written.

Examples:
  react-ast-parser ./src/components/App.jsx
  react-ast-parser ./src/components/App.jsx --props --redux
  react-ast-parser ./src/components/App.jsx --graph-only --imports --out-dir graphs
`);
}

// The CLI's logger: the tree and progress lines on stdout unless --quiet or --json-only, warnings,
// errors and debug lines on stderr (debug lines only with --debug). Stdout is left to the JSON.
function consoleLogger({ quiet }) {
  return {
    info: quiet ? () => {} : text => console.log(text),
    warn: text => console.warn(text),
    error: text => console.error(text),
    debug: text => console.error(text),
  };
}

/** Run the CLI with the given arguments (without `node main.js`). Returns the exit status. */
function run(args) {
  const config = parseArgs(args);

  if (config.help) {
    printUsage();
    return 0;
  }

  // A mistyped flag such as --grpah-only used to be ignored, so the run did something else quietly.
  if (config.error) {
    console.error(`Error: ${config.error} Run with --help to see the options.`);
    return 1;
  }

  if (!config.filePath) {
    console.error('Error: No component file path provided.');
    printUsage();
    return 1;
  }

  const componentFilePath = path.resolve(config.filePath);
  if (!fs.existsSync(componentFilePath)) {
    console.error(`Error: Component file not found at ${componentFilePath}`);
    return 1;
  }
  // Checked before any output: an empty analysis would overwrite an earlier run's files.
  if (!fs.statSync(componentFilePath).isFile()) {
    console.error(`Error: Not a file: ${componentFilePath}`);
    return 1;
  }
  // Checked before any output too: an unreadable entry analyses to nothing, and the run would
  // overwrite an earlier run's files with an empty graph.
  try {
    fs.accessSync(componentFilePath, fs.constants.R_OK);
  } catch (error) {
    console.error(`Error: Cannot read ${componentFilePath} (${error.code}).`);
    return 1;
  }

  // --json-only prints only the JSON on stdout, so it has no headings and no tree.
  const showProgress = !config.quiet && config.outputFormat === 'both';
  if (showProgress) console.log('Analyzing component structure...\n');

  const logger = consoleLogger({ quiet: config.quiet || config.outputFormat === 'json' });
  const allComponents = analyze(componentFilePath, {
    componentsOnly: config.componentsOnly,
    debug: config.debug,
    logger,
  });

  if (showProgress) console.log('\n' + '='.repeat(50));

  if (config.outputFormat === 'json' || config.outputFormat === 'both') {
    if (config.outputFormat === 'both' && !config.quiet) console.log('\nComponent Data (JSON):');
    console.log(JSON.stringify(allComponents, null, 2));
  }

  const writesFiles = config.cypher || config.outputFormat !== 'json';
  if (writesFiles && config.outDir !== '.') {
    try {
      fs.mkdirSync(config.outDir, { recursive: true });
    } catch (error) {
      console.error(`✗ Could not create ${config.outDir}: ${error.message}`);
      return 4;
    }
  }
  // Relative, so messages name the file as the user would type it.
  const outputStem = path.join(config.outDir, graphOutputStem(componentFilePath, allComponents.components[0]));

  let graphResult = null;
  if (config.outputFormat === 'graph' || config.outputFormat === 'both') {
    if (!config.quiet) console.log('\nGenerating graph...');
    graphResult = generateGraph(allComponents, config.quiet, outputStem, config.graph);
  }

  const cypherWritten = !config.cypher || writeCypher(allComponents, config.quiet, outputStem);

  // 3: Graphviz failed, so the picture is missing. 4: an output file could not be written.
  // 2: some file failed to parse (all output is still written). 1: a usage error or a missing input.
  if (graphResult === 'failed') return 3;
  if (graphResult === 'write-failed' || !cypherWritten) return 4;
  if ([...allComponents.components, ...(allComponents.modules || [])].some(record => record.error)) return 2;
  return 0;
}

module.exports = { run, parseArgs, graphOutputStem };
