const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PROP_LABEL_LIMIT = 4;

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
const escapeHtml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function edgeLabel(lines) {
  if (!lines.length) return '""';
  const text = lines.map(escapeHtml).join('<BR ALIGN="LEFT"/>');
  return `<<TABLE BORDER="0" CELLBORDER="0" CELLSPACING="0" CELLPADDING="2" BGCOLOR="${GRAPH_STYLE.card}"><TR><TD>${text}</TD></TR></TABLE>>`;
}

function fileGroups(components, modules, rootDir, nodeIds) {
  const directories = new Map();
  const fileTypes = new Set();
  const grouped = new Set();
  for (const { filePath, error } of [...components, ...modules]) {
    const id = nodeIds.get(filePath);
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

function graphLegend(fileTypes, { renders, imports, redux, hasParseErrors }) {
  const { error, card, groupBorder, labelSize, subtleForeground, reduxTint } = GRAPH_STYLE;
  const rows = [...fileTypes].sort().map(type =>
    `<TR><TD BGCOLOR="${fileTypeTint(type)}">${escapeHtml(type)}</TD></TR>`
  );
  if (redux) rows.push(`<TR><TD BGCOLOR="${reduxTint}">Redux Store</TD></TR>`);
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

/**
 * Generate a Graphviz DOT representation of the component tree
 */
function generateDotContent(data) {
  const {
    background, card, foreground, subtleForeground, groupBorder, edge, error, reduxTint,
    font, nodeSize, detailSize, labelSize, nodeWidth, edgeWidth,
  } = GRAPH_STYLE;
  let dotContent = 'digraph G {\n';
  dotContent += '  rankdir=TB;\n';
  dotContent += '  nodesep=0.5;\n';
  dotContent += '  ranksep=0.8;\n';
  dotContent += `  graph [bgcolor="${background}", fontname="${font}", fontsize=${nodeSize}, fontcolor="${subtleForeground}", color="${groupBorder}", penwidth=${nodeWidth}, labeljust=l, labelloc=b];\n`;
  dotContent += `  node [shape=box, style="rounded,filled", fillcolor="${card}", color="${edge}", penwidth=${nodeWidth}, fontname="${font}", fontsize=${nodeSize}, fontcolor="${foreground}"];\n`;
  dotContent += `  edge [color="${edge}", penwidth=${edgeWidth}, fontname="${font}", fontsize=${labelSize}, fontcolor="${subtleForeground}"];\n`;

  const components = data?.components || [];
  const modules = data?.modules || [];
  const rootDir = path.dirname(components[0]?.filePath || '.');
  const componentNames = new Map(components.map(record => [record.filePath, record.name]));
  const nodeIds = new Map(componentNames);
  const renderEdges = new Set();
  const reduxEdges = new Set();
  const errorStyle = `style=rounded, color="${error}", fontcolor="${error}"`;
  let hasParseErrors = false;

  // Generate nodes and edges
  components.forEach(component => {
    const id = JSON.stringify(component.name);
    const style = component.error
      ? errorStyle
      : component.filePath
        ? `fillcolor="${fileTypeTint(fileType(component.filePath))}"`
        : '';
    const stateText = component.error
      ? `Error: ${component.error.substring(0, 30)}...`
      : component.state
        ? Array.isArray(component.state)
          ? component.state.join(', ')
          : component.state
        : 'None';

    if (component.error) {
      hasParseErrors = true;
    }

    dotContent += `  ${id} [label=<${escapeHtml(component.name || 'component')}<BR/><FONT POINT-SIZE="${detailSize}" COLOR="${component.error ? error : subtleForeground}">State: ${escapeHtml(String(stateText))}</FONT>
    >${style ? `, ${style}` : ''}];\n`;

    // Draw one arrow per unique child component
    if (component.children && Array.isArray(component.children)) {
      const propsByTarget = new Map();
      for (const child of component.children) {
        const target = componentNames.get(component.renderTargets?.[child]) || child;
        const props = component.props?.[child] || [];
        if (propsByTarget.has(target)) {
          propsByTarget.set(target, [...new Set([...propsByTarget.get(target), ...props])]);
        } else {
          propsByTarget.set(target, props);
        }
      }
      for (const [target, props] of propsByTarget) {
        const labelLines = props.slice(0, PROP_LABEL_LIMIT);
        if (props.length > PROP_LABEL_LIMIT) {
          labelLines.push(`+${props.length - PROP_LABEL_LIMIT} more`);
        }
        const label = edgeLabel(labelLines.length ? ['Props:', ...labelLines] : []);
        const edgeKey = `${id} -> ${JSON.stringify(target)}`;

        if (!renderEdges.has(edgeKey)) {
          dotContent += `  ${edgeKey} [label=${label}, style=solid];\n`;
          renderEdges.add(edgeKey);
        }
      }
    }

    // Draw Redux-related edges
    if (component.reduxProps && Array.isArray(component.reduxProps)) {
      component.reduxProps.forEach(prop => {
        reduxEdges.add(`  "Redux Store" -> ${id} [label=${edgeLabel([prop])}, style=dotted];\n`);
      });
    }

    // Draw Redux action edges
    if (component.actions && Array.isArray(component.actions)) {
      component.actions.forEach(action => {
        reduxEdges.add(`  ${id} -> "Redux Store" [label=${edgeLabel([action])}, style=dotted];\n`);
      });
    }
  });

  if (reduxEdges.size) {
    dotContent += `  "Redux Store" [fillcolor="${reduxTint}"];\n`;
    dotContent += [...reduxEdges].join('');
  }

  for (const module of modules) {
    const file = path.relative(rootDir, module.filePath).split(path.sep).join('/');
    const id = `module:${file}`;
    nodeIds.set(module.filePath, id);
    const label = module.error ? `${file}\nError: ${module.error.slice(0, 30)}...` : file;
    const style = module.error ? errorStyle : `fillcolor="${fileTypeTint(fileType(module.filePath))}"`;
    if (module.error) hasParseErrors = true;
    dotContent += `  ${JSON.stringify(id)} [label=${JSON.stringify(label)}, ${style}];\n`;
  }

  let hasImports = false;
  for (const { source, target } of data?.imports || []) {
    if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
    const edge = `${JSON.stringify(nodeIds.get(source))} -> ${JSON.stringify(nodeIds.get(target))}`;
    if (renderEdges.has(edge)) continue;
    dotContent += `  ${edge} [label=${edgeLabel(['imports'])}, style=dashed];\n`;
    hasImports = true;
  }

  const groups = fileGroups(components, modules, rootDir, nodeIds);
  dotContent += groups.dot + graphLegend(groups.fileTypes, {
    renders: renderEdges.size,
    imports: hasImports,
    redux: reduxEdges.size,
    hasParseErrors,
  }) + '}';

  return { dotContent, hasParseErrors };
}

/**
 * Write DOT and SVG files with the given output stem.
 */
function generateGraph(data, quiet = false, outputStem = 'graph') {
  if (!data || !data.components) {
    if (!quiet) console.error('✗ No component data provided');
    return false;
  }

  const { dotContent, hasParseErrors } = generateDotContent(data);

  // Write DOT file
  const dotFile = `${outputStem}.dot`;
  const svgFile = `${outputStem}.svg`;
  try {
    fs.writeFileSync(dotFile, dotContent);
    if (!quiet) console.log(`✓ Generated ${dotFile}`);
  } catch (error) {
    console.error(`✗ Failed to write ${dotFile}: ${error.message}`);
    return false;
  }

  // Check if graphviz is available
  if (!isGraphvizAvailable()) {
    console.error(
      `✗ Graphviz is not installed. Install it to generate SVG output:\n  macOS: brew install graphviz\n  Linux: sudo apt-get install graphviz\n  Windows: choco install graphviz`
    );
    if (!quiet) console.log(`\n✓ DOT file saved to ${dotFile} - you can manually convert it using: dot -Tsvg ${dotFile} -o ${svgFile}`);
    return false;
  }

  // Generate SVG from DOT
  execFile('dot', ['-Tsvg', path.resolve(dotFile), '-o', path.resolve(svgFile)], (error) => {
    if (error) {
      console.error(`✗ Graphviz error: ${error.message}`);
      return false;
    }
    if (!quiet) {
      console.log(`✓ Generated ${svgFile}`);
      if (hasParseErrors) {
        console.warn(`\n⚠️  Note: Some components had parse errors (shown in red). Check the --debug flag for details.`);
      }
    }
    return true;
  });

  return true;
}

module.exports = generateGraph;
