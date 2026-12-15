'use strict';

// Import resolution: turns an import source seen in one file into the file it means on disk.
// Handles relative paths, tsconfig/jsconfig `paths` aliases, extensionless and dotted names
// (./notes.server), and directory index files. Package imports are recognised but not followed.

const fs = require('fs');
const path = require('path');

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

/**
 * A resolver for one analysis run. It caches the alias config found for each folder, so a
 * second run (for example from the library API) never sees a stale tsconfig.
 *
 * options: { componentsOnly, debug, logger } where logger has warn() and debug().
 */
function createResolver({ componentsOnly = false, debug = false, logger }) {
  const aliasConfigs = new Map();

  // The nearest tsconfig.json or jsconfig.json above the importing folder that declares
  // compilerOptions.paths (tsconfig first within one folder). A config without paths is passed over.
  // `extends` is not followed, so an alias declared only in a base config is not seen.
  function findPathAliases(start) {
    for (let dir = start; ; dir = path.dirname(dir)) {
      for (const name of ['tsconfig.json', 'jsconfig.json']) {
        const file = path.join(dir, name);
        if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
        let options;
        try {
          options = parseJsonc(fs.readFileSync(file, 'utf-8')).compilerOptions;
        } catch (error) {
          logger.warn(`⚠️  Could not read ${file}: ${error.message}`);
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

  // Files an alias source can mean, or null when the source is not an alias. The longest matching
  // pattern wins, as in TypeScript. A source starting with '@/' is always treated as an alias, so one
  // no pattern covers comes back as an empty list and is reported as unresolved.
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

  function resolveAlias(source, targets, importer, label) {
    for (const target of targets) {
      const found = resolveFile(target, label);
      if (found) return found;
    }
    // Styles, images and JSON behind an alias are skipped without a warning, as relative ones are.
    const isAsset = targets.some(target => {
      const ext = path.extname(target);
      return Boolean(ext) && !SOURCE_EXTENSIONS.includes(ext) && fs.statSync(target, { throwIfNoEntry: false })?.isFile();
    });
    if (!isAsset) logger.warn(`⚠️  Could not resolve alias '${source}' from ${importer}`);
    return null;
  }

  function resolveFile(resolvedPath, label) {
    if (debug) logger.debug(`  [DEBUG] Resolved '${label}' -> ${resolvedPath}`);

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
      if (debug) logger.debug(`  [DEBUG] Found with extension: ${withExtension}`);
      return withExtension;
    }
    if (stats?.isDirectory()) {
      const index = findFile(extensions.map(ext => path.join(resolvedPath, `index${ext}`)));
      if (index) {
        if (debug) logger.debug(`  [DEBUG] Found index file: ${index}`);
        return index;
      }
    }

    if (debug) logger.debug(`  [DEBUG] No file found for '${label}'`);
    return null;
  }

  /**
   * The absolute file an import source means, seen from basePath (the importing file's folder),
   * or null. `child` names the JSX element being resolved, for debug output; `importer` is the
   * importing file's name, for warnings.
   */
  function resolveImportPath(source, basePath, child, importer) {
    if (!source) {
      if (debug && child) logger.debug(`  [DEBUG] Child '${child}' not found in importMap`);
      return null;
    }
    const label = child || source;

    const aliasTargets = aliasTargetsFor(source, basePath);
    if (aliasTargets) return resolveAlias(source, aliasTargets, importer, label);

    if (!componentsOnly && !isRelativeImport(source)) return null;
    return resolveFile(path.resolve(basePath, source), label);
  }

  // A bare package name such as 'react' or '@radix-ui/react-dialog': not relative, absolute or an alias.
  function isPackageImport(source, folder) {
    return Boolean(source) && !isRelativeImport(source) && !path.isAbsolute(source) && !aliasTargetsFor(source, folder);
  }

  return { resolveImportPath, isPackageImport };
}

module.exports = { createResolver, parseJsonc, SOURCE_EXTENSIONS };
