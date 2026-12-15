'use strict';

/**
 * react-ast-parser as a library.
 *
 *   const { analyze, generateDot, generateCypher } = require('react-ast-parser');
 *   const data = analyze('/abs/path/to/App.jsx');
 *   const dot = generateDot(data, { redux: true });
 *
 * Nothing here writes files or prints, unless you pass a logger to analyze().
 */

const { analyze } = require('./src/analyze');
const { parseFile } = require('./src/parse');
const { generateDotContent } = require('./src/graph');
const { generateCypher } = require('./src/cypher');

/** Graphviz DOT source for analysis data. options: { props, imports, packages, redux } (all false). */
function generateDot(data, options = {}) {
  return generateDotContent(data, options).dotContent;
}

module.exports = { analyze, parseFile, generateDot, generateCypher };
