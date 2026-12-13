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

  if (!componentsOnly && !stats?.isDirectory() && path.extname(resolvedPath)) return null;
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

function analyzeComponent(entryPath, config) {
  const { componentsOnly, debug, quiet } = config;
  const records = new Map();
  const activeFiles = new Set();
  const componentFiles = new Map([[entryPath, null]]);
  const imports = [];

  function visit(filePath, depth = 0) {
    if (records.has(filePath) || activeFiles.has(filePath)) {
      if (componentsOnly || activeFiles.has(filePath)) {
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
      const { importSources = [], hasJsx, ...data } = parseComponentForStateAndRedux(
        fileContent, [], filePath, !componentsOnly
      );
      if (hasJsx && !componentFiles.has(filePath)) componentFiles.set(filePath, null);
      records.set(filePath, data);

      if (data.error) {
        console.warn(`⚠️  Parse error in ${path.basename(filePath)}: ${data.error}`);
        return;
      }

      if (!quiet) {
        if (componentsOnly || componentFiles.has(filePath)) logTree(data, depth);
        else console.log(`${'  '.repeat(depth)}- ${path.basename(filePath)} (module)`);
      }

      const basePath = path.dirname(filePath);
      const importer = path.basename(filePath);
      const resolved = new Map();
      const resolve = (source, child) => {
        if (componentsOnly) return resolveImportPath(source, basePath, config, child, importer);
        if (!resolved.has(source)) resolved.set(source, resolveImportPath(source, basePath, config, child, importer));
        return resolved.get(source);
      };
      const renderTargets = {};
      const childPaths = new Set();

      for (const child of data.children) {
        if (debug) console.debug(`Processing child: ${child}`);
        // <Mod.Inner /> is recorded as 'Mod.Inner'; the import is bound to 'Mod'.
        const importName = child.split('.')[0];
        const target = resolve(data.importMap[importName], child);
        if (target) {
          if (!componentFiles.get(target)) componentFiles.set(target, child);
          renderTargets[child] = target;
          childPaths.add(target);
          visit(target, depth + 1);
        } else {
          console.warn(`⚠️  Could not resolve component '${child}' from ${path.basename(filePath)}`);
          if (debug && Object.keys(data.importMap).length) {
            const suggestions = Object.entries(data.importMap).map(([name, imp]) => `${name} -> ${imp}`);
            console.debug(`    Available imports:\n    ${suggestions.join('\n    ')}`);
          }
        }
      }

      if (componentsOnly) return;
      if (childPaths.size) data.renderTargets = renderTargets;
      const targets = new Set(importSources.map(source => resolve(source)).filter(Boolean));
      for (const target of targets) {
        imports.push({ source: filePath, target });
        if (!childPaths.has(target)) visit(target, depth + 1);
      }
    } catch (error) {
      console.error(`✗ Error analyzing ${path.basename(filePath)}: ${error.message}`);
      if (debug) console.error(error.stack);
    } finally {
      activeFiles.delete(filePath);
    }
  }

  visit(entryPath);
  const components = [];
  const modules = [];
  for (const [filePath, data] of records) {
    if (componentFiles.has(filePath)) {
      const referencedName = componentFiles.get(filePath);
      if (data.error && referencedName) data.name = referencedName;
      components.push(data);
    } else {
      const name = data.name === 'Unknown' || data.error ? path.parse(filePath).name : data.name;
      modules.push({ name, filePath, ...(data.error && { error: data.error }) });
    }
  }
  return componentsOnly ? { components } : {
    components,
    modules,
    imports: imports.filter(({ target }) => records.has(target)),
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
    outputFormat: 'both', // 'both', 'json', 'graph'
  };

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

Options:
  --debug          Show detailed parsing information
  --quiet          Suppress console output during analysis
  --json-only      Output only JSON, skip graph generation
  --graph-only     Generate only the graph, skip JSON output
  --components-only Follow only imports used as JSX children
  --cypher         Also write a Cypher script for Neo4j

Examples:
  node main.js ./src/components/App.jsx
  node main.js ./src/components/App.jsx --debug
  node main.js ./src/components/App.jsx --graph-only
`);
}

// Parse command line arguments
const config = parseArgs();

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
if (config.outputFormat === 'graph' || config.outputFormat === 'both') {
  if (!config.quiet) {
    console.log('\nGenerating graph...');
  }
  generateGraph(allComponents, config.quiet, outputStem);
}

if (config.cypher) {
  writeCypher(allComponents, config.quiet, outputStem);
}

// Exit 2: some file failed to parse (1 is a usage error or a missing input file). All output is already written.
if ([...allComponents.components, ...(allComponents.modules || [])].some(record => record.error)) {
  process.exitCode = 2;
}
