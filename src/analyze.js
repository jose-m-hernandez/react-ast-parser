'use strict';

// The analysis: starting from one entry file, parse it, resolve its imports and JSX children, and
// walk outward file by file. The result is plain data (components, modules, imports) that the
// graph and Cypher writers, the CLI and the library API all read.

const fs = require('fs');
const path = require('path');
const { parseFile } = require('./parse');
const { createResolver } = require('./resolve');

const noop = () => {};
// The library default: say nothing. The CLI passes a console-backed logger.
const SILENT = { info: noop, warn: noop, error: noop, debug: noop };

const componentId = (filePath, name) => `${filePath}#${name}`;

// The definition a file exports as default, else its first definition with JSX.
function mainDefinition(info) {
  if (!info?.definitions) return null;
  const { components, exports } = info.definitions;
  return components.find(definition => definition.name === exports.default) ||
    components.find(definition => definition.hasJsx) || null;
}

/**
 * Analyze the component tree that starts at entryPath (resolved against the current directory).
 *
 * options:
 *   componentsOnly  follow only imports used as JSX children (the original traversal)
 *   debug           report how each import resolves through logger.debug
 *   logger          { info, warn, error, debug }; silent by default
 *
 * Returns { components, modules, imports }, or { components } with componentsOnly.
 */
function analyze(entryPath, options = {}) {
  entryPath = path.resolve(entryPath);
  const { componentsOnly = false, debug = false, logger = SILENT } = options;
  const { resolveImportPath, isPackageImport } = createResolver({ componentsOnly, debug, logger });
  const logTree = (record, depth) => {
    logger.info(`${'  '.repeat(depth)}- ${record.name}`);
    for (const child of record.children || []) logger.info(`${'  '.repeat(depth)}  -> ${child}`);
  };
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
      if (componentsOnly) return resolveImportPath(source, basePath, child, importer);
      if (!cache.has(source)) cache.set(source, resolveImportPath(source, basePath, child, importer));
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
      if (debug) logger.debug(`Processing child: ${child}`);
      const ref = refs ? refs[child] : undefined;
      const target = resolveChild(filePath, child, ref, depth);
      if (target?.package) {
        links[child] = target;
      } else if (target) {
        if (!target.whole) markRendered(target.filePath, target.name);
        links[child] = target;
      } else {
        logger.warn(`⚠️  Could not resolve component '${child}' from ${path.basename(filePath)}`);
        const importMap = files.get(filePath).data.importMap;
        if (debug && Object.keys(importMap).length) {
          const suggestions = Object.entries(importMap).map(([name, imp]) => `${name} -> ${imp}`);
          logger.debug(`    Available imports:\n    ${suggestions.join('\n    ')}`);
        }
      }
    }
    childLinks.set(ownerId, links);
  }

  function visit(filePath, depth = 0) {
    if (files.has(filePath) || activeFiles.has(filePath)) {
      if (activeFiles.has(filePath)) {
        if (debug) logger.debug(`  [DEBUG] Circular import detected: ${filePath}`);
        logger.warn(`⚠️  Circular import detected: ${path.basename(filePath)}`);
      }
      return;
    }
    activeFiles.add(filePath);

    try {
      if (!fs.existsSync(filePath)) {
        logger.error(`✗ File not found: ${filePath}`);
        return;
      }
      if (!fs.statSync(filePath).isFile()) {
        logger.error(`✗ Not a file: ${filePath}`);
        return;
      }

      const fileContent = fs.readFileSync(filePath, 'utf-8');
      const { importSources = [], hasJsx, definitions, ...data } = parseFile(fileContent, filePath, {
        collectImports: !componentsOnly,
        perComponent: true,
      });
      const file = { data, hasJsx, definitions };
      files.set(filePath, file);

      if (data.error) {
        logger.error(`Error parsing file ${filePath}: ${data.error}`);
        logger.warn(`⚠️  Parse error in ${path.basename(filePath)}: ${data.error}`);
        return;
      }

      const withJsx = definitions.components.filter(definition => definition.hasJsx);
      const showWhole = !withJsx.length && (wholeFile.has(filePath) || hasJsx || definitions.unownedJsx);
      if (withJsx.length) withJsx.forEach(definition => logTree(definition, depth));
      else if (showWhole || componentsOnly) logTree(data, depth);
      else logger.info(`${'  '.repeat(depth)}- ${path.basename(filePath)} (module)`);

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
      logger.error(`✗ Error analyzing ${path.basename(filePath)}: ${error.message}`);
      if (debug) logger.error(error.stack);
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

module.exports = { analyze, componentId, SILENT };
