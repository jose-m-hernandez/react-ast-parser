#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const parseComponentForStateAndRedux = require('./parseReactComponents');
const generateGraph = require('./generateGraph');
const { writeCypher } = require('./generateCypher');

function logTree(componentData, depth = 0) {
  const prefix = '  '.repeat(depth);
  console.log(`${prefix}- ${componentData.name}`);
  if (componentData.children && componentData.children.length > 0) {
    componentData.children.forEach(child => {
      console.log(`${prefix}  -> ${child}`);
    });
  }
}

const COMPONENT_EXTENSIONS = ['.jsx', '.js', '.tsx', '.ts'];
const SOURCE_EXTENSIONS = [...COMPONENT_EXTENSIONS, '.mjs', '.cjs', '.mts', '.cts'];
const isRelativeImport = source => /^(?:\.\.?(?:\/|$))/.test(source);

// tsconfig.json and jsconfig.json allow comments and trailing commas, which JSON.parse rejects.
// Comments and commas are removed only outside strings; a comma before a closer is dropped.
const CLOSER_AHEAD = /\s*[}\]]/y;
function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      out += text.slice(i, end + 1);
      i = end;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? text.length : close + 1;
      out += ' ';
    } else if (ch === ',') {
      CLOSER_AHEAD.lastIndex = i + 1;
      if (!CLOSER_AHEAD.test(text)) out += ch;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out);
}

// The nearest tsconfig.json or jsconfig.json above the importing folder that declares compilerOptions.paths
// (tsconfig first within one folder). A config without paths is passed over. `extends` is not followed,
// so an alias declared only in a base config is not seen. TODO(alias-extends): follow it if a repo needs it.
const aliasConfigs = new Map();
function findPathAliases(start) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const file = path.join(dir, name);
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      let options;
      try {
        options = parseJsonc(fs.readFileSync(file, 'utf-8')).compilerOptions;
      } catch (error) {
        console.warn(`⚠️  Could not read ${file}: ${error.message}`);
        continue;
      }
      if (options?.paths && typeof options.paths === 'object') {
        // paths are relative to baseUrl when it is set, otherwise to the config's own folder (as TypeScript does).
        return { base: options.baseUrl ? path.resolve(dir, options.baseUrl) : dir, paths: options.paths };
      }
    }
    if (path.dirname(dir) === dir) return null;
  }
}

// Files an alias source can mean, or null when the source is not an alias. The longest matching pattern
// wins, as in TypeScript. A source starting with '@/' is always treated as an alias, so one no pattern
// covers comes back as an empty list and is reported as unresolved.
function aliasTargetsFor(source, folder) {
  // Relative and absolute paths are never mapped, even by a catch-all pattern such as "*" (as in TypeScript).
  if (isRelativeImport(source) || path.isAbsolute(source)) return null;
  if (!aliasConfigs.has(folder)) aliasConfigs.set(folder, findPathAliases(folder));
  const config = aliasConfigs.get(folder);
  let best = null;
  for (const [pattern, targets] of Object.entries(config?.paths || {})) {
    const star = pattern.indexOf('*');
    const prefix = star === -1 ? pattern : pattern.slice(0, star);
    const suffix = star === -1 ? '' : pattern.slice(star + 1);
    const fits = star === -1
      ? source === pattern
      : source.length >= prefix.length + suffix.length && source.startsWith(prefix) && source.endsWith(suffix);
    if (fits && (!best || prefix.length > best.prefix.length)) best = { star, prefix, suffix, targets };
  }
  if (!best) return source.startsWith('@/') ? [] : null;
  const captured = best.star === -1 ? '' : source.slice(best.prefix.length, source.length - best.suffix.length);
  if (!Array.isArray(best.targets)) return [];
  return best.targets
    .filter(target => typeof target === 'string')
    // A replacement function, not a string: '$&' or '$1' in a captured name must stay literal.
    .map(target => path.resolve(config.base, target.replace('*', () => captured)));
}

function resolveImportPath(source, basePath, config, child, importer) {
  if (!source) {
    if (config.debug && child) console.debug(`  [DEBUG] Child '${child}' not found in importMap`);
    return null;
  }
  const label = child || source;

  const aliasTargets = aliasTargetsFor(source, basePath);
  if (aliasTargets) return resolveAlias(source, aliasTargets, importer, config, label);

  if (!config.componentsOnly && !isRelativeImport(source)) return null;
  return resolveFile(path.resolve(basePath, source), config, label);
}

function resolveAlias(source, targets, importer, config, label) {
  for (const target of targets) {
    const found = resolveFile(target, config, label);
    if (found) return found;
  }
  // Styles, images and JSON behind an alias are skipped without a warning, as relative ones are.
  const isAsset = targets.some(target => {
    const ext = path.extname(target);
    return Boolean(ext) && !SOURCE_EXTENSIONS.includes(ext) && fs.statSync(target, { throwIfNoEntry: false })?.isFile();
  });
  if (!isAsset) console.warn(`⚠️  Could not resolve alias '${source}' from ${importer}`);
  return null;
}

function resolveFile(resolvedPath, { componentsOnly, debug }, label) {
  if (debug) console.debug(`  [DEBUG] Resolved '${label}' -> ${resolvedPath}`);

  const stats = fs.statSync(resolvedPath, { throwIfNoEntry: false });
  if (stats?.isFile()) {
    return componentsOnly || SOURCE_EXTENSIONS.includes(path.extname(resolvedPath)) ? resolvedPath : null;
  }

  // A dotted name such as './notes.server' is tried with each extension too: '.server' is not an extension.
  const extensions = componentsOnly ? COMPONENT_EXTENSIONS : SOURCE_EXTENSIONS;
  const findFile = candidates => candidates.find(candidate => componentsOnly
    ? fs.existsSync(candidate)
    : fs.statSync(candidate, { throwIfNoEntry: false })?.isFile());
  const withExtension = findFile(extensions.map(ext => resolvedPath + ext));
  if (withExtension) {
    if (debug) console.debug(`  [DEBUG] Found with extension: ${withExtension}`);
    return withExtension;
  }
  if (stats?.isDirectory()) {
    const index = findFile(extensions.map(ext => path.join(resolvedPath, `index${ext}`)));
    if (index) {
      if (debug) console.debug(`  [DEBUG] Found index file: ${index}`);
      return index;
    }
  }

  if (debug) console.debug(`  [DEBUG] No file found for '${label}'`);
  return null;
}

// A bare package name such as 'react' or '@radix-ui/react-dialog': not relative, absolute or an alias.
function isPackageImport(source, folder) {
  return Boolean(source) && !isRelativeImport(source) && !path.isAbsolute(source) && !aliasTargetsFor(source, folder);
}

const componentId = (filePath, name) => `${filePath}#${name}`;

// The definition a file exports as default, else its first definition with JSX.
function mainDefinition(info) {
  if (!info?.definitions) return null;
  const { components, exports } = info.definitions;
  return components.find(definition => definition.name === exports.default) ||
    components.find(definition => definition.hasJsx) || null;
}

function analyzeComponent(entryPath, config) {
  const { componentsOnly, debug, quiet } = config;
  const files = new Map(); // filePath -> parsed file, in visit order
  const activeFiles = new Set();
  const rendered = new Map(); // filePath -> names of definitions something renders
  const wholeFile = new Map([[entryPath, null]]); // files shown as one component record, -> name a parent used
  const childLinks = new Map(); // component id -> { child: target }
  const imports = [];

  const markRendered = (filePath, name) => {
    if (!rendered.has(filePath)) rendered.set(filePath, new Set());
    rendered.get(filePath).add(name);
  };

  function resolverFor(filePath) {
    const basePath = path.dirname(filePath);
    const importer = path.basename(filePath);
    const cache = new Map();
    return (source, child) => {
      if (componentsOnly) return resolveImportPath(source, basePath, config, child, importer);
      if (!cache.has(source)) cache.set(source, resolveImportPath(source, basePath, config, child, importer));
      return cache.get(source);
    };
  }

  // The definition that `imported` names in a file, following re-exports. null when not found.
  function findExport(filePath, imported, depth, seen = new Set()) {
    const key = `${filePath}\0${imported}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const info = files.get(filePath)?.definitions;
    if (!info) return null;
    if (imported === '*' || imported === 'default') {
      const main = imported === '*' ? mainDefinition(files.get(filePath)) : null;
      if (main) return { filePath, name: main.name };
    }
    const local = info.exports[imported];
    if (local) return { filePath, name: local };
    const reexport = info.reexports[imported];
    const resolve = resolverFor(filePath);
    if (reexport) {
      const target = resolve(reexport.source);
      if (!target) return null;
      visit(target, depth + 1);
      return findExport(target, reexport.imported, depth, seen);
    }
    if (imported === 'default') return null;
    for (const source of info.starExports) {
      const target = resolve(source);
      if (!target) continue;
      visit(target, depth + 1);
      const found = findExport(target, imported, depth, seen);
      if (found) return found;
    }
    // Not exported under that name: a definition of that name, as a last resort.
    return info.components.some(definition => definition.name === imported) ? { filePath, name: imported } : null;
  }

  // Where a JSX child of a component in filePath leads: { component }, { package }, or null.
  function resolveChild(filePath, child, ref, depth) {
    const file = files.get(filePath);
    const resolve = resolverFor(filePath);
    if (ref?.kind === 'local') return { filePath, name: ref.name };
    // Without a reference (a file shown whole), fall back to the import bound to the element's root.
    const importName = child.split('.')[0];
    const source = ref?.kind === 'import' ? ref.source : ref ? undefined : file.data.importMap[importName];
    if (isPackageImport(source, path.dirname(filePath))) return { package: source };
    const target = resolve(source, child);
    if (!target) return null;
    visit(target, depth + 1);
    const imported = ref?.kind === 'import' ? ref.imported : 'default';
    const found = findExport(target, imported, depth);
    if (found) return found;
    // A file without a matching definition is shown whole, as before.
    const targetFile = files.get(target);
    const main = targetFile && !targetFile.data.error && mainDefinition(targetFile);
    if (main && imported !== 'default') return { filePath: target, name: main.name };
    if (!wholeFile.get(target)) wholeFile.set(target, child);
    return { filePath: target, whole: true };
  }

  function linkChildren(filePath, ownerId, children, refs, depth) {
    const links = {};
    for (const child of children) {
      if (debug) console.debug(`Processing child: ${child}`);
      const ref = refs ? refs[child] : undefined;
      const target = resolveChild(filePath, child, ref, depth);
      if (target?.package) {
        links[child] = target;
      } else if (target) {
        if (!target.whole) markRendered(target.filePath, target.name);
        links[child] = target;
      } else {
        console.warn(`⚠️  Could not resolve component '${child}' from ${path.basename(filePath)}`);
        const importMap = files.get(filePath).data.importMap;
        if (debug && Object.keys(importMap).length) {
          const suggestions = Object.entries(importMap).map(([name, imp]) => `${name} -> ${imp}`);
          console.debug(`    Available imports:\n    ${suggestions.join('\n    ')}`);
        }
      }
    }
    childLinks.set(ownerId, links);
  }

  function visit(filePath, depth = 0) {
    if (files.has(filePath) || activeFiles.has(filePath)) {
      if (activeFiles.has(filePath)) {
        if (debug) console.debug(`  [DEBUG] Circular import detected: ${filePath}`);
        console.warn(`⚠️  Circular import detected: ${path.basename(filePath)}`);
      }
      return;
    }
    activeFiles.add(filePath);

    try {
      if (!fs.existsSync(filePath)) {
        console.error(`✗ File not found: ${filePath}`);
        return;
      }
      if (!fs.statSync(filePath).isFile()) {
        console.error(`✗ Not a file: ${filePath}`);
        return;
      }

      const fileContent = fs.readFileSync(filePath, 'utf-8');
      const { importSources = [], hasJsx, definitions, ...data } = parseComponentForStateAndRedux(
        fileContent, [], filePath, !componentsOnly, true
      );
      const file = { data, hasJsx, definitions };
      files.set(filePath, file);

      if (data.error) {
        console.warn(`⚠️  Parse error in ${path.basename(filePath)}: ${data.error}`);
        return;
      }

      const withJsx = definitions.components.filter(definition => definition.hasJsx);
      const showWhole = !withJsx.length && (wholeFile.has(filePath) || hasJsx || definitions.unownedJsx);
      if (!quiet) {
        if (withJsx.length) withJsx.forEach(definition => logTree(definition, depth));
        else if (showWhole || componentsOnly) logTree(data, depth);
        else console.log(`${'  '.repeat(depth)}- ${path.basename(filePath)} (module)`);
      }

      if (withJsx.length) {
        for (const definition of withJsx) {
          linkChildren(filePath, componentId(filePath, definition.name), definition.children, definitions.childRefs, depth);
        }
      } else if (showWhole) {
        linkChildren(filePath, filePath, data.children, null, depth);
      }

      if (componentsOnly) return;
      const resolve = resolverFor(filePath);
      const targets = new Set(importSources.map(source => resolve(source)).filter(Boolean));
      for (const target of targets) {
        imports.push({ source: filePath, target });
        visit(target, depth + 1);
      }
    } catch (error) {
      console.error(`✗ Error analyzing ${path.basename(filePath)}: ${error.message}`);
      if (debug) console.error(error.stack);
    } finally {
      activeFiles.delete(filePath);
    }
  }

  visit(entryPath);

  // Records: per file in visit order, one per definition with JSX or rendered by something,
  // in source order; or one for the whole file when it has no such definition.
  const components = [];
  const modules = [];
  const wholeName = (filePath, data) => {
    const referencedName = wholeFile.get(filePath);
    return (data.error || data.name === 'Unknown') && referencedName ? referencedName : data.name;
  };
  const idOf = new Map(); // "filePath\0name" or filePath (whole file) -> record id
  for (const [filePath, { data, hasJsx, definitions }] of files) {
    const included = data.error ? [] : definitions.components.filter(definition =>
      definition.hasJsx || rendered.get(filePath)?.has(definition.name));
    if (included.length) {
      for (const definition of included) {
        const id = componentId(filePath, definition.name);
        idOf.set(`${filePath}\0${definition.name}`, id);
        const { name, state, reduxProps, actions, children, props, exports } = definition;
        components.push({
          name, state, reduxProps, actions, children, props, importMap: data.importMap, filePath, id, exports,
        });
      }
    } else if (wholeFile.has(filePath) || (!componentsOnly && (hasJsx || definitions?.unownedJsx))) {
      const name = wholeName(filePath, data);
      const id = componentId(filePath, name);
      idOf.set(filePath, id);
      const { name: _name, ...rest } = data;
      components.push({ name, ...rest, id, exports: [] });
    } else if (!componentsOnly) {
      const name = data.name === 'Unknown' || data.error ? path.parse(filePath).name : data.name;
      modules.push({ name, filePath, ...(data.error && { error: data.error }) });
    }
  }

  // Wire each child to the record it resolved to.
  for (const record of components) {
    const links = childLinks.get(record.id) || childLinks.get(record.filePath) || {};
    const childIds = {};
    const childPackages = {};
    const renderTargets = {};
    for (const [child, target] of Object.entries(links)) {
      if (target.package) {
        childPackages[child] = target.package;
        continue;
      }
      const id = target.whole
        ? idOf.get(target.filePath)
        : idOf.get(`${target.filePath}\0${target.name}`) || idOf.get(target.filePath);
      if (!id) continue;
      childIds[child] = id;
      renderTargets[child] = target.filePath;
    }
    record.childIds = childIds;
    record.childPackages = childPackages;
    if (!componentsOnly && Object.keys(renderTargets).length) record.renderTargets = renderTargets;
  }

  return componentsOnly ? { components } : {
    components,
    modules,
    imports: imports.filter(({ target }) => files.has(target)),
  };
}

function parseArgs() {
  const args = process.argv.slice(2);
  const config = {
    filePath: null,
    debug: false,
    quiet: false,
    cypher: false,
    componentsOnly: false,
    help: false,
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
    } else if (args[i] === '--help' || args[i] === '-h') {
      config.help = true;
    } else if (!args[i].startsWith('--')) {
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
Usage: node main.js <component-file-path> [options]

Output:
  --json-only        Output only JSON, skip graph generation
  --graph-only       Generate only the graph, skip JSON output
  --cypher           Also write a Cypher script for Neo4j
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

Exit status: 0 success, 1 usage error or missing file, 2 a file failed to parse,
3 Graphviz failed (the picture is incomplete).

Examples:
  node main.js ./src/components/App.jsx
  node main.js ./src/components/App.jsx --props --redux
  node main.js ./src/components/App.jsx --graph-only --imports
`);
}

// Parse command line arguments
const config = parseArgs();

if (config.help) {
  printUsage();
  process.exit(0);
}

if (!config.filePath) {
  console.error('Error: No component file path provided.');
  printUsage();
  process.exit(1);
}

// Resolve the full path of the input component
const componentFilePath = path.resolve(config.filePath);

if (!fs.existsSync(componentFilePath)) {
  console.error(`Error: Component file not found at ${componentFilePath}`);
  process.exit(1);
}

// Analyze the input component and generate the graph
if (!config.quiet && config.outputFormat !== 'graph') {
  console.log('Analyzing component structure...\n');
}

const allComponents = analyzeComponent(componentFilePath, config);

if (!config.quiet && config.outputFormat !== 'graph') {
  console.log('\n' + '='.repeat(50));
}

// Output JSON if requested
if (config.outputFormat === 'json' || config.outputFormat === 'both') {
  if (!config.quiet) {
    console.log('\nComponent Data (JSON):');
  }
  console.log(JSON.stringify(allComponents, null, 2));
}

const outputStem = graphOutputStem(componentFilePath, allComponents.components[0]);

// Generate graph if requested
let graphFailed = false;
if (config.outputFormat === 'graph' || config.outputFormat === 'both') {
  if (!config.quiet) {
    console.log('\nGenerating graph...');
  }
  graphFailed = generateGraph(allComponents, config.quiet, outputStem, config.graph) === 'failed';
}

if (config.cypher) {
  writeCypher(allComponents, config.quiet, outputStem);
}

// Exit 3: Graphviz failed, so the picture is missing. Exit 2: some file failed to parse (all output is
// still written). 1 is a usage error or a missing input file.
if (graphFailed) {
  process.exitCode = 3;
} else if ([...allComponents.components, ...(allComponents.modules || [])].some(record => record.error)) {
  process.exitCode = 2;
}
