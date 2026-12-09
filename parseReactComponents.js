const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const nodePath = require('path');

// Name for a component that has no identifier: the file's basename without
// extension, or its directory's name when the file is index.*
function nameFromFilePath(filePath) {
  if (!filePath) return '';
  const base = nodePath.basename(filePath, nodePath.extname(filePath));
  return base === 'index' ? nodePath.basename(nodePath.dirname(filePath)) : base;
}

const isFunctionNode = node =>
  node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionDeclaration';

// A function path, or an identifier that resolves to one declared in this file
function resolveFunction(arg) {
  if (!arg?.isIdentifier()) return isFunctionNode(arg?.node) ? arg : null;
  const declaration = arg.scope.getBinding(arg.node.name)?.path;
  const fn = declaration?.isVariableDeclarator() ? declaration.get('init') : declaration;
  return isFunctionNode(fn?.node) ? fn : null;
}

const objectKeys = objectExpression =>
  objectExpression.properties.filter(prop => prop.key?.name).map(prop => prop.key.name);

function returnedObjects(fn, includeConditional = false) {
  const objects = [];
  function collect(expression) {
    if (expression.isObjectExpression()) {
      objects.push(expression);
    } else if (includeConditional && expression.isConditionalExpression()) {
      collect(expression.get('consequent'));
      collect(expression.get('alternate'));
    } else if (includeConditional && expression.isLogicalExpression()) {
      if (expression.node.operator !== '&&') collect(expression.get('left'));
      collect(expression.get('right'));
    }
  }

  const body = fn.get('body');
  if (body.isBlockStatement()) {
    body.traverse({
      Function(path) { path.skip(); },
      ReturnStatement(path) {
        collect(path.get('argument'));
        path.skip();
      },
    });
  } else {
    collect(body);
  }
  return objects;
}

function collectDestructuredPaths(pattern, prefix, report) {
  if (pattern.type === 'AssignmentPattern') pattern = pattern.left;
  if (pattern.type !== 'ObjectPattern') {
    report(pattern, prefix);
    return;
  }
  for (const property of pattern.properties) {
    if (property.type === 'ObjectProperty' && !property.computed && property.key.type === 'Identifier') {
      collectDestructuredPaths(property.value, [...prefix, property.key.name], report);
    }
  }
}

// Attribute each static read to its destination so connect can fall back per property.
function visitStoreReads(fn, report, followBindings = false) {
  function visitBinding(pattern, prefix, scope, source) {
    if (followBindings && pattern.type === 'Identifier') {
      const binding = scope.getBinding(pattern.name);
      if (binding?.identifier === pattern && binding.constant && visitReferences(binding, prefix)) return;
    }
    if (prefix.length) report(source, prefix.join('.'));
  }

  function visitReferences(binding, prefix) {
    const references = binding.referencePaths.filter(reference => reference.getFunctionParent() === fn);
    for (const reference of references) {
      const parts = [...prefix];
      let read = reference;
      while (read.key === 'object' && (read.parentPath.isMemberExpression() ||
        (followBindings && read.parentPath.isOptionalMemberExpression()))) {
        const { computed, property } = read.parentPath.node;
        if (!computed && property.type === 'Identifier') parts.push(property.name);
        else if (followBindings && (property.type === 'StringLiteral' || property.type === 'NumericLiteral')) {
          parts.push(String(property.value));
        } else {
          if (followBindings) parts.length = 0;
          break;
        }
        read = read.parentPath;
      }
      const parent = read.parentPath;
      if (parent.isVariableDeclarator() && read.key === 'init') {
        collectDestructuredPaths(parent.node.id, parts, (pattern, path) => {
          visitBinding(pattern, path, parent.scope, read);
        });
      } else if (parts.length && !(parent.isAssignmentExpression({ operator: '=' }) && read.key === 'left')) {
        report(read, parts.join('.'));
      }
    }
    return references.length > 0;
  }

  const firstParam = fn.node.params[0];
  const param = firstParam?.type === 'AssignmentPattern' ? firstParam.left : firstParam;
  if (param?.type === 'ObjectPattern') {
    collectDestructuredPaths(param, [], (pattern, path) => visitBinding(pattern, path, fn.scope, fn));
  } else if (param?.type === 'Identifier') {
    visitReferences(fn.scope.getBinding(param.name), []);
  }
}

function connectStorePaths(fn) {
  const properties = new Map();
  for (const object of returnedObjects(fn, true)) {
    for (const property of object.get('properties')) properties.set(property.node, new Set());
  }

  const otherReads = new Set();
  visitStoreReads(fn, (read, storePath) => {
    let value = read;
    while (value.parentPath && !properties.has(value.parentPath.node)) value = value.parentPath;
    if (value.key === 'value' && value.parentPath) properties.get(value.parentPath.node).add(storePath);
    else otherReads.add(storePath);
  }, true);

  const found = new Set();
  for (const [property, paths] of properties) {
    if (paths.size) {
      for (const path of paths) found.add(path);
    } else if (property.key) {
      // Keep the legacy output key when its value has no attributable static path.
      const { key } = property;
      if (key.name) found.add(key.name);
      else if (key.type === 'StringLiteral' || key.type === 'NumericLiteral') found.add(String(key.value));
    }
  }
  for (const path of otherReads) found.add(path);
  return found;
}

// Dotted name of a JSX element name: Mod.Inner, A.B.C
function jsxMemberName(node) {
  if (node.type === 'JSXIdentifier') return node.name;
  if (node.type === 'JSXMemberExpression') {
    const object = jsxMemberName(node.object);
    return object ? `${object}.${node.property.name}` : undefined;
  }
  return undefined;
}

function parseComponentForStateAndRedux(fileContent, componentHierarchy, filePath = '', collectImports = false) {
  try {
    const ast = parser.parse(fileContent, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      allowImportExportEverywhere: true,
      allowReturnOutsideFunction: true,
    });

    let state = null;
    const reduxProps = new Set();
    let actions = [];
    let componentName = '';
    let capitalisedName = ''; // first named declaration starting with A-Z; wins over componentName
    const childrenSet = new Set(); // Use Set to prevent duplicates
    let props = {};
    const importMap = {}; // Track import paths
    const importSources = new Set();
    let hasJsx = false;
    let hookState = []; // Track useState/useReducer

    traverse(ast, {
      // Handle class components
      ClassDeclaration(path) {
        if (!componentName) {
          componentName = path.node.id ? path.node.id.name : nameFromFilePath(filePath);
        }
        if (!capitalisedName && /^[A-Z]/.test(path.node.id?.name || '')) {
          capitalisedName = path.node.id.name;
        }
      },
      ClassProperty(path) {
        if (path.node.key.name === 'state' && !path.node.static) {
          if (path.node.value?.type === 'ObjectExpression') {
            state = path.node.value.properties
              .filter(prop => prop.key?.name)
              .map(prop => prop.key.name);
          } else {
            state = ['Dynamic State'];
          }
        }
      },

      // Handle functional components and arrow functions
      AssignmentExpression(path) {
        const { left, right, operator } = path.node;
        if (
          operator === '=' &&
          left.type === 'MemberExpression' && !left.computed &&
          left.object.type === 'ThisExpression' && left.property.name === 'state'
        ) {
          const method = path.getFunctionParent()?.node;
          if (method?.type === 'ClassMethod' && method.kind === 'constructor') {
            state = right.type === 'ObjectExpression' ? objectKeys(right) : ['Dynamic State'];
          }
        }
      },
      FunctionDeclaration(path) {
        if (!componentName && path.node.id) {
          componentName = path.node.id.name;
        }
        if (!capitalisedName && /^[A-Z]/.test(path.node.id?.name || '')) {
          capitalisedName = path.node.id.name;
        }
      },
      VariableDeclarator(path) {
        if (!componentName && path.node.init?.type === 'ArrowFunctionExpression') {
          if (path.node.id?.name) {
            componentName = path.node.id.name;
          }
        }
        if (!capitalisedName && path.node.init?.type === 'ArrowFunctionExpression' && /^[A-Z]/.test(path.node.id?.name || '')) {
          capitalisedName = path.node.id.name;
        }
      },

      // Handle useState and useReducer hooks for state detection
      CallExpression(path) {
        const callee = path.node.callee;

        if (callee.type === 'Identifier') {
          // Redux connect handling
          if (callee.name === 'connect') {
            const mapStateToProps = resolveFunction(path.get('arguments')[0]);
            if (mapStateToProps) {
              for (const key of connectStorePaths(mapStateToProps)) reduxProps.add(key);
            }
            const mapDispatchToProps = path.node.arguments[1];
            if (mapDispatchToProps?.type === 'ObjectExpression') {
              actions = objectKeys(mapDispatchToProps);
            } else {
              const mapDispatch = resolveFunction(path.get('arguments')[1]);
              if (mapDispatch) {
                actions = [...new Set(returnedObjects(mapDispatch).flatMap(object => objectKeys(object.node)))];
              }
            }
          }
          // React hooks for state
          else if (['useState', 'useReducer'].includes(callee.name)) {
            if (!hookState) hookState = [];
            const parent = path.parent;
            const id = parent.type === 'VariableDeclarator' && parent.init === path.node ? parent.id : null;
            const first = id?.type === 'ArrayPattern' ? id.elements[0] : null;
            hookState.push(first?.type === 'Identifier' ? first.name : `Hook: ${callee.name}`);
          }
          // Redux hooks: useSelector records the store path it reads; useDispatch records nothing
          else if (callee.name === 'useSelector') {
            const selector = resolveFunction(path.get('arguments')[0]);
            if (selector) {
              visitStoreReads(selector, (_read, storePath) => reduxProps.add(storePath));
            }
          }
        }
      },

      ImportDeclaration(path) {
        const importedModule = path.node.source.value;
        importSources.add(importedModule);
        path.node.specifiers.forEach(specifier => {
          if (specifier.type === 'ImportDefaultSpecifier' || specifier.type === 'ImportNamespaceSpecifier') {
            importMap[specifier.local.name] = importedModule;
          } else if (specifier.type === 'ImportSpecifier') {
            // Also track named imports for named components
            importMap[specifier.local.name] = importedModule;
          }
        });
      },

      'ExportNamedDeclaration|ExportAllDeclaration'(path) {
        if (path.node.source) importSources.add(path.node.source.value);
      },

      JSXElement(path) {
        hasJsx = true;
        const elementName = path.node.openingElement.name;
        let childName;

        // Handle simple identifiers like <Component />
        if (elementName.type === 'JSXIdentifier') {
          childName = elementName.name;
        }
        // Handle member expressions like <Module.Component />
        else if (elementName.type === 'JSXMemberExpression') {
          childName = jsxMemberName(elementName);
        }

        // Exclude standard HTML tags (lowercase); a member expression is judged by its last property
        if (!childName || /^[a-z]/.test(childName.slice(childName.lastIndexOf('.') + 1))) return;

        // Add to set to avoid duplicates
        childrenSet.add(childName);

        // Capture attributes/props for this child
        const attributes = path.node.openingElement.attributes || [];
        if (!props[childName]) {
          props[childName] = [];
        }
        const childProps = attributes
          .map(attr => {
            if (attr.name?.name) {
              return attr.name.name;
            } else if (attr.type === 'JSXSpreadAttribute') {
              return '...spread';
            }
            return null;
          })
          .filter(Boolean);

        props[childName] = [...new Set([...props[childName], ...childProps])];
      },

      JSXFragment() {
        hasJsx = true;
      }
    });

    // Merge hookState into state if present
    if (hookState.length > 0) {
      state = state ? [...(Array.isArray(state) ? state : [state]), ...hookState] : hookState;
      state = [...new Set(state)];
    }

    return {
      name: capitalisedName || componentName || 'Unknown',
      state,
      reduxProps: [...reduxProps],
      actions: actions.length > 0 ? actions : [],
      children: Array.from(childrenSet), // Convert Set to array
      props,
      importMap,
      filePath,
      ...(collectImports && { importSources: [...importSources], hasJsx }),
    };
  } catch (error) {
    console.error(`Error parsing file ${filePath}: ${error.message}`);
    // Return a minimal component data structure so analysis can continue
    return {
      name: 'ParseError',
      state: null,
      reduxProps: [],
      actions: [],
      children: [],
      props: {},
      importMap: {},
      filePath,
      error: error.message,
    };
  }
}

module.exports = parseComponentForStateAndRedux;
