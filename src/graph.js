const { randomUUID } = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PROP_LABEL_LIMIT = 4;
const PACKAGE_TINT = '#f2f2f2';

const GRAPH_STYLE = {
  background: '#fcfcfc',
  foreground: '#222222',
  subtleForeground: '#6d6d6d',
  card: '#ffffff',
  groupBorder: '#e5e5e5',
  edge: '#737373',
  jsxTint: '#e0f7f7',
  sourceTint: '#f1f5de',
  reduxTint: '#f1eaff',
  error: '#b42318',
  font: 'Inter',
  nodeSize: 14,
  detailSize: 13,
  labelSize: 12,
  nodeWidth: 1,
  edgeWidth: 1.5,
};

const fileType = filePath => path.extname(filePath).toLowerCase() || '(no extension)';
const fileTypeTint = type => type === '.jsx' || type === '.tsx' ? GRAPH_STYLE.jsxTint : GRAPH_STYLE.sourceTint;
// A parse error message cut to fit in a box, with an ellipsis only when something was cut.
const ERROR_LABEL_LIMIT = 30;
const shortError = message => message.length > ERROR_LABEL_LIMIT ? `${message.slice(0, ERROR_LABEL_LIMIT)}...` : message;
const escapeHtml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function edgeLabel(lines) {
  if (!lines.length) return '""';
  const text = lines.map(escapeHtml).join('<BR ALIGN="LEFT"/>');
  return `<<TABLE BORDER="0" CELLBORDER="0" CELLSPACING="0" CELLPADDING="2" BGCOLOR="${GRAPH_STYLE.card}"><TR><TD>${text}</TD></TR></TABLE>>`;
}

// nodes: [{ filePath, id, error }], id being the DOT node id
function fileGroups(nodes, rootDir) {
  const directories = new Map();
  const fileTypes = new Set();
  const grouped = new Set();
  for (const { filePath, error, id } of nodes) {
    if (!filePath || grouped.has(id)) continue;
    const directory = path.relative(rootDir, path.dirname(filePath)).split(path.sep).join('/') || '.';
    const type = fileType(filePath);
    if (!directories.has(directory)) directories.set(directory, new Map());
    const types = directories.get(directory);
    if (!types.has(type)) types.set(type, []);
    types.get(type).push(id);
    if (!error) fileTypes.add(type);
    grouped.add(id);
  }

  let dot = '';
  let clusterId = 0;
  for (const [directory, types] of directories) {
    dot += `  subgraph cluster_${clusterId++} {\n    label=${JSON.stringify(directory)};\n`;
    for (const [type, ids] of types) {
      dot += `    subgraph cluster_${clusterId++} {\n`;
      dot += `      label=${JSON.stringify(type)};\n`;
      for (const id of ids) dot += `      ${JSON.stringify(id)};\n`;
      dot += '    }\n';
    }
    dot += '  }\n';
  }
  return { dot, fileTypes };
}

function graphLegend(fileTypes, { renders, imports, redux, hasParseErrors, hasUnresolved, hasPackages }) {
  const { error, card, groupBorder, labelSize, subtleForeground, reduxTint } = GRAPH_STYLE;
  const rows = [...fileTypes].sort().map(type =>
    `<TR><TD BGCOLOR="${fileTypeTint(type)}">${escapeHtml(type)}</TD></TR>`
  );
  if (redux) rows.push(`<TR><TD BGCOLOR="${reduxTint}">Redux Store</TD></TR>`);
  if (hasPackages) rows.push(`<TR><TD BGCOLOR="${PACKAGE_TINT}">From a package</TD></TR>`);
  if (hasUnresolved) rows.push('<TR><TD STYLE="dashed">Not resolved</TD></TR>');
  if (hasParseErrors) rows.push(`<TR><TD COLOR="${error}"><FONT COLOR="${error}">Parse error</FONT></TD></TR>`);
  if (renders) rows.push('<TR><TD ALIGN="LEFT">Solid: renders</TD></TR>');
  if (imports) rows.push('<TR><TD ALIGN="LEFT">Dashed: imports</TD></TR>');
  if (redux) rows.push('<TR><TD ALIGN="LEFT">Dotted: Redux</TD></TR>');
  if (!rows.length) return '';
  return `  "legend:file-types" [shape=plain, style="", fontsize=${labelSize}, fontcolor="${subtleForeground}", label=<
    <TABLE BORDER="0" CELLBORDER="1" CELLSPACING="0" CELLPADDING="4" BGCOLOR="${card}" COLOR="${groupBorder}">
      <TR><TD>Legend</TD></TR>
      ${rows.join('\n      ')}
    </TABLE>
  >];\n`;
}

/**
 * Check if graphviz is installed
 */
function isGraphvizAvailable() {
  try {
    execFileSync('dot', ['-V'], { stdio: 'pipe' });
    return true;
  } catch (error) {
    return false;
  }
}

const STATE_LABEL_LIMIT = 3;

function stateLine(state) {
  if (!state || (Array.isArray(state) && !state.length)) return null;
  const names = Array.isArray(state) ? state : [state];
  const shown = names.slice(0, STATE_LABEL_LIMIT).join(', ');
  return names.length > STATE_LABEL_LIMIT ? `${shown} +${names.length - STATE_LABEL_LIMIT} more` : shown;
}

/**
 * Generate a Graphviz DOT representation of the component tree.
 *
 * By default: one node per component reachable by render edges from the entry file's components,
 * one arrow per parent and child, left to right. Options add detail back:
 *   props    - prop names on render arrows
 *   imports  - every component, the other source files, import arrows, and folder clusters
 *   packages - components from packages (react, next/link, @radix-ui/...)
 *   redux    - the Redux store and its read and action arrows
 */
function generateDotContent(data, options = {}) {
  const {
    background, card, foreground, subtleForeground, groupBorder, edge, error, reduxTint,
    font, nodeSize, detailSize, labelSize, nodeWidth, edgeWidth,
  } = GRAPH_STYLE;
  const show = { props: false, imports: false, packages: false, redux: false, ...options };
  let dotContent = 'digraph G {\n';
  dotContent += '  rankdir=LR;\n';
  dotContent += '  nodesep=0.3;\n';
  dotContent += '  ranksep=0.6;\n';
  dotContent += `  graph [bgcolor="${background}", fontname="${font}", fontsize=${nodeSize}, fontcolor="${subtleForeground}", color="${groupBorder}", penwidth=${nodeWidth}, labeljust=l, labelloc=b];\n`;
  dotContent += `  node [shape=box, style="rounded,filled", fillcolor="${card}", color="${edge}", penwidth=${nodeWidth}, fontname="${font}", fontsize=${nodeSize}, fontcolor="${foreground}"];\n`;
  dotContent += `  edge [color="${edge}", penwidth=${edgeWidth}, fontname="${font}", fontsize=${labelSize}, fontcolor="${subtleForeground}"];\n`;

  const components = data?.components || [];
  const modules = data?.modules || [];
  const rootDir = path.dirname(components[0]?.filePath || '.');
  const relativeFile = filePath => path.relative(rootDir, filePath).split(path.sep).join('/');
  // One node per component record. The DOT id is the component name, or the name and its file
  // when two records share a name.
  const recordId = record => record.id || `${record.filePath}#${record.name}`;
  const byId = new Map(components.map(record => [recordId(record), record]));
  const nameCounts = new Map();
  for (const record of components) nameCounts.set(record.name, (nameCounts.get(record.name) || 0) + 1);
  const componentIds = new Map(components.map(record => [recordId(record),
    nameCounts.get(record.name) > 1 && record.filePath ? `${record.name} (${relativeFile(record.filePath)})` : record.name]));

  // Records drawn: all of them in the file view (imports), else those the entry file's components reach.
  let drawn = components;
  if (!show.imports && components.length) {
    const entryFile = components[0].filePath;
    const reached = new Set();
    const queue = components.filter(record => record.filePath === entryFile).map(recordId);
    while (queue.length) {
      const id = queue.shift();
      if (reached.has(id) || !byId.has(id)) continue;
      reached.add(id);
      queue.push(...Object.values(byId.get(id).childIds || {}));
    }
    drawn = components.filter(record => reached.has(recordId(record)));
  }

  // A file's own node, for import edges: the record exported as default, else its first record.
  const nodeIds = new Map();
  for (const record of drawn) {
    if (!nodeIds.has(record.filePath) || record.exports?.includes('default')) {
      nodeIds.set(record.filePath, componentIds.get(recordId(record)));
    }
  }
  const renderEdges = new Set();
  const renderedFiles = new Set(); // "sourceFile\0targetFile" for every render edge between two records
  const reduxEdges = new Set();
  const extraNodes = new Map(); // DOT id -> node statement, for package and unresolved children
  const errorStyle = `style=rounded, color="${error}", fontcolor="${error}"`;
  const fileTypes = new Set();
  let hasParseErrors = false;
  let hasUnresolved = false;
  let hasPackages = false;

  for (const component of drawn) {
    const id = JSON.stringify(componentIds.get(recordId(component)));
    const style = component.error
      ? errorStyle
      : component.filePath
        ? `fillcolor="${fileTypeTint(fileType(component.filePath))}"`
        : '';
    if (component.filePath && !component.error) fileTypes.add(fileType(component.filePath));
    const detail = component.error
      ? `Error: ${shortError(component.error)}`
      : stateLine(component.state) && `State: ${stateLine(component.state)}`;
    if (component.error) hasParseErrors = true;
    const detailHtml = detail
      ? `<BR/><FONT POINT-SIZE="${detailSize}" COLOR="${component.error ? error : subtleForeground}">${escapeHtml(String(detail))}</FONT>`
      : '';
    dotContent += `  ${id} [label=<${escapeHtml(component.name || 'component')}${detailHtml}>${style ? `, ${style}` : ''}];\n`;

    // One arrow per parent and child node, with the props merged across the child's uses.
    const propsByTarget = new Map();
    for (const child of Array.isArray(component.children) ? component.children : []) {
      const targetId = component.childIds?.[child];
      const packageName = component.childPackages?.[child];
      let target;
      if (targetId && byId.has(targetId)) {
        target = componentIds.get(targetId);
        renderedFiles.add(`${component.filePath}\0${byId.get(targetId).filePath}`);
      } else if (packageName) {
        if (!show.packages) continue;
        target = `package:${packageName}:${child}`;
        hasPackages = true;
        extraNodes.set(target, `  ${JSON.stringify(target)} [label=<${escapeHtml(child)}<BR/><FONT POINT-SIZE="${detailSize}" COLOR="${subtleForeground}">${escapeHtml(packageName)}</FONT>>, fillcolor="${PACKAGE_TINT}", color="${groupBorder}"];\n`);
      } else {
        target = `unresolved:${child}`;
        hasUnresolved = true;
        extraNodes.set(target, `  ${JSON.stringify(target)} [label=${JSON.stringify(child)}, style="rounded,dashed"];\n`);
      }
      const props = component.props?.[child] || [];
      propsByTarget.set(target, [...new Set([...(propsByTarget.get(target) || []), ...props])]);
    }
    for (const [target, props] of propsByTarget) {
      const edgeKey = `${id} -> ${JSON.stringify(target)}`;
      if (renderEdges.has(edgeKey)) continue;
      renderEdges.add(edgeKey);
      const labelLines = props.slice(0, PROP_LABEL_LIMIT);
      if (props.length > PROP_LABEL_LIMIT) labelLines.push(`+${props.length - PROP_LABEL_LIMIT} more`);
      dotContent += show.props && labelLines.length
        ? `  ${edgeKey} [label=${edgeLabel(['Props:', ...labelLines])}];\n`
        : `  ${edgeKey};\n`;
    }

    if (show.redux) {
      for (const prop of Array.isArray(component.reduxProps) ? component.reduxProps : []) {
        reduxEdges.add(`  "Redux Store" -> ${id} [label=${edgeLabel([prop])}, style=dotted];\n`);
      }
      for (const action of Array.isArray(component.actions) ? component.actions : []) {
        reduxEdges.add(`  ${id} -> "Redux Store" [label=${edgeLabel([action])}, style=dotted];\n`);
      }
    }
  }
  dotContent += [...extraNodes.values()].join('');

  if (reduxEdges.size) {
    dotContent += `  "Redux Store" [fillcolor="${reduxTint}"];\n`;
    dotContent += [...reduxEdges].join('');
  }

  let hasImports = false;
  let groups = '';
  if (show.imports) {
    for (const module of modules) {
      const file = relativeFile(module.filePath);
      const id = `module:${file}`;
      nodeIds.set(module.filePath, id);
      const label = module.error ? `${file}\nError: ${shortError(module.error)}` : file;
      const style = module.error ? errorStyle : `fillcolor="${fileTypeTint(fileType(module.filePath))}"`;
      if (module.error) hasParseErrors = true;
      dotContent += `  ${JSON.stringify(id)} [label=${JSON.stringify(label)}, ${style}];\n`;
    }
    for (const { source, target } of data?.imports || []) {
      if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
      const importEdge = `${JSON.stringify(nodeIds.get(source))} -> ${JSON.stringify(nodeIds.get(target))}`;
      if (renderEdges.has(importEdge) || renderedFiles.has(`${source}\0${target}`)) continue;
      dotContent += `  ${importEdge} [label=${edgeLabel(['imports'])}, style=dashed];\n`;
      hasImports = true;
    }
    const clustered = fileGroups([
      ...drawn.map(record => ({ ...record, id: componentIds.get(recordId(record)) })),
      ...modules.map(record => ({ ...record, id: nodeIds.get(record.filePath) })),
    ], rootDir);
    groups = clustered.dot;
    for (const type of clustered.fileTypes) fileTypes.add(type);
  }

  dotContent += groups + graphLegend(fileTypes, {
    renders: renderEdges.size,
    imports: hasImports,
    redux: reduxEdges.size,
    hasParseErrors,
    hasUnresolved,
    hasPackages,
  }) + '}';

  return { dotContent, hasParseErrors };
}

/**
 * Write DOT and SVG files with the given output stem. Returns true when the SVG was written,
 * 'failed' when Graphviz ran and failed, 'write-failed' for output or cleanup errors,
 * and false otherwise (no data or no Graphviz).
 */
function generateGraph(data, quiet = false, outputStem = 'graph', options = {}) {
  if (!data || !data.components) {
    if (!quiet) console.error('✗ No component data provided');
    return false;
  }

  const { dotContent, hasParseErrors } = generateDotContent(data, options);

  // Write DOT file
  const dotFile = `${outputStem}.dot`;
  const svgFile = `${outputStem}.svg`;
  try {
    fs.writeFileSync(dotFile, dotContent);
    if (!quiet) console.log(`✓ Generated ${dotFile}`);
  } catch (error) {
    console.error(`✗ Failed to write ${dotFile}: ${error.message}`);
    return 'write-failed';
  }

  // Check if graphviz is available
  if (!isGraphvizAvailable()) {
    console.error(
      `✗ Graphviz is not installed. Install it to generate SVG output:\n  macOS: brew install graphviz\n  Linux: sudo apt-get install graphviz\n  Windows: choco install graphviz`
    );
    if (!quiet) console.log(`\n✓ DOT file saved to ${dotFile} - you can manually convert it using: dot -Tsvg ${dotFile} -o ${svgFile}`);
    return false;
  }

  // Keep the previous picture intact until a same-directory rename can publish the new one.
  const tempFile = path.join(path.dirname(svgFile), `.react-ast-parser-${randomUUID()}.svg`);
  let result;
  try {
    if (fs.statSync(svgFile, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('it is a directory');
    }
    const run = spawnSync('dot', ['-Tsvg', path.resolve(dotFile), '-o', path.resolve(tempFile)], { encoding: 'utf8' });
    if (!run.error && run.status === 0) {
      // An existing destination decides whether the new picture replaces it: a link is left alone,
      // a read-only file is left alone, and a writable file keeps its permission bits.
      const existing = fs.lstatSync(svgFile, { throwIfNoEntry: false });
      if (existing?.isSymbolicLink()) {
        throw new Error(`${svgFile} is a symbolic link; it was not replaced`);
      }
      if (existing) {
        fs.accessSync(svgFile, fs.constants.W_OK);
        fs.chmodSync(tempFile, existing.mode & 0o777);
      }
      fs.renameSync(tempFile, svgFile);
    } else {
      const reason = run.error ? run.error.message
        : run.signal ? `killed by ${run.signal}` : `exit code ${run.status}`;
      const detail = (run.stderr || '').trim().split('\n').slice(0, 5).join('\n');
      console.error(`✗ Graphviz failed (${reason})${detail ? `:\n${detail}` : ''}`);
      result = 'failed';
      console.error(`✗ The picture is incomplete: no ${svgFile} was written. ${dotFile} is complete.`);
    }
  } catch (error) {
    console.error(`✗ Failed to write ${svgFile}: ${error.message}`);
    result = 'write-failed';
  }
  if (result) {
    try {
      fs.rmSync(tempFile, { force: true });
    } catch (error) {
      console.error(`✗ Failed to write ${svgFile}: Could not remove temporary SVG ${tempFile}: ${error.message}`);
      return 'write-failed';
    }
    return result;
  }
  if (!quiet) {
    console.log(`✓ Generated ${svgFile}`);
    if (hasParseErrors) {
      console.warn(`\n⚠️  Note: Some components had parse errors (shown in red). Check the --debug flag for details.`);
    }
  }
  return true;
}

module.exports = generateGraph;
module.exports.generateDotContent = generateDotContent;
