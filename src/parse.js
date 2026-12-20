'use strict';

// Babel AST walk for one file: the components it defines and, per component, its state, Redux
// store reads and actions, JSX children and the props passed to them.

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

// Name of a JSX element that may be a component, or undefined for an HTML tag (lowercase) or a
// namespaced name. A member expression is judged by its last property.
function jsxChildName(elementName) {
  const name = elementName.type === 'JSXIdentifier' ? elementName.name
    : elementName.type === 'JSXMemberExpression' ? jsxMemberName(elementName) : undefined;
  if (!name || /^[a-z]/.test(name.slice(name.lastIndexOf('.') + 1))) return undefined;
  return name;
}

function jsxPropNames(openingElement) {
  return (openingElement.attributes || [])
    .map(attr => attr.type === 'JSXSpreadAttribute' ? '...spread' : attr.name?.name)
    .filter(Boolean);
}

// The name a call is recognised by: connect(...), useState(...), or a hook read through a namespace.
// State hooks count only bare or as React.useState(...) / React.useReducer(...), so cache.useState()
// is not React state; useSelector is read through any namespace, such as ReactRedux.useSelector(...).
const REACT_STATE_HOOKS = new Set(['useState', 'useReducer']);
function calleeName(callee) {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type !== 'MemberExpression' || callee.computed || callee.object.type !== 'Identifier') return undefined;
  const hook = callee.property.name;
  if (hook === 'useSelector') return hook;
  if (REACT_STATE_HOOKS.has(hook) && callee.object.name === 'React') return hook;
  return undefined;
}

// A component name starts with a capital and is not an ALL_CAPS constant.
const isComponentName = name => /^[A-Z]/.test(name || '') && /[a-z]/.test(name);

const unwrapTs = node => {
  while (node && ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression',
    'TypeCastExpression'].includes(node.type)) node = node.expression;
  return node;
};

/**
 * One record per component defined in the file, with the state, store reads, actions, children and
 * props that belong to it, plus how the file exports and re-exports its components.
 *
 * A definition is a module-level function, class or variable whose name starts with a capital
 * (ALL_CAPS constants excluded), or an anonymous default export, which is named after the file.
 * Facts are attributed to the definition that contains them. Facts inside a module-level lowercase
 * helper or custom hook go to every definition that uses that helper; facts nobody owns go to the
 * file's main definition (the default export, else the first definition with JSX).
 */
function describeComponents(ast, filePath) {
  let program;
  traverse(ast, { Program(path) { program = path; path.stop(); } });
  if (!program) return null;

  const definitions = new Map(); // name -> definition
  const containers = new Map(); // container node -> definition or helper binding name
  const exportsMap = {}; // exported name -> local definition name
  const reexports = {}; // exported name -> { source, imported }
  const starExports = [];
  const importBindings = {}; // local name -> { source, imported }
  const childRefs = {}; // child name -> how it resolves, the first time it is seen

  const define = (name, container, anonymous = false) => {
    if (definitions.has(name)) return definitions.get(name);
    const definition = {
      name, anonymous, hasJsx: false, classState: null, hookState: [], reduxProps: new Set(), actions: null,
      children: new Set(), props: {}, exports: [],
    };
    definitions.set(name, definition);
    containers.set(container, definition);
    return definition;
  };
  const helper = (name, container) => containers.set(container, name);

  // Inline function inside a wrapper call such as memo(() => ...) or forwardRef(function X() {}).
  const inlineFunction = node => {
    node = unwrapTs(node);
    if (isFunctionNode(node) || node?.type === 'ClassExpression') return node;
    if (node?.type === 'CallExpression') {
      for (const arg of node.arguments) {
        const found = inlineFunction(arg);
        if (found) return found;
      }
    }
    return null;
  };

  for (const statementPath of program.get('body')) {
    let statement = statementPath.node;
    if (statement.type === 'ImportDeclaration') {
      for (const specifier of statement.specifiers) {
        importBindings[specifier.local.name] = {
          source: statement.source.value,
          imported: specifier.type === 'ImportSpecifier'
            ? (specifier.imported.name ?? specifier.imported.value)
            : specifier.type === 'ImportDefaultSpecifier' ? 'default' : '*',
        };
      }
      continue;
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration;
      if ((declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') && declaration.id) {
        define(declaration.id.name, declaration).exports.push('default');
        exportsMap.default = declaration.id.name;
      } else if (isFunctionNode(declaration) || declaration.type === 'ClassDeclaration' ||
        declaration.type === 'ClassExpression') {
        const name = nameFromFilePath(filePath) || 'Unknown';
        define(name, declaration, true).exports.push('default');
        exportsMap.default = name;
      } else if (declaration.type === 'CallExpression' && inlineFunction(declaration) &&
        !inlineFunction(declaration).id && unwrapTs(declaration.arguments[0])?.type !== 'Identifier') {
        // export default memo(() => ...): the inline function is the component.
        const name = nameFromFilePath(filePath) || 'Unknown';
        define(name, declaration, true).exports.push('default');
        exportsMap.default = name;
      } else {
        containers.set(declaration, '\0default');
        exportsMap.default = { expression: declaration };
      }
      continue;
    }
    if (statement.type === 'ExportAllDeclaration') {
      if (!statement.exported) starExports.push(statement.source.value);
      continue;
    }
    let exported = false;
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.source) {
        for (const specifier of statement.specifiers) {
          if (specifier.type !== 'ExportSpecifier') continue;
          const name = specifier.exported.name ?? specifier.exported.value;
          reexports[name] = { source: statement.source.value, imported: specifier.local.name ?? specifier.local.value };
        }
        continue;
      }
      for (const specifier of statement.specifiers) {
        if (specifier.type !== 'ExportSpecifier') continue;
        exportsMap[specifier.exported.name ?? specifier.exported.value] = { local: specifier.local.name };
      }
      if (!statement.declaration) continue;
      statement = statement.declaration;
      exported = true;
    }
    if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') {
      const name = statement.id?.name;
      if (!name) continue;
      if (isComponentName(name)) {
        const definition = define(name, statement);
        if (exported) { definition.exports.push(name); exportsMap[name] = name; }
      } else {
        helper(name, statement);
      }
    } else if (statement.type === 'VariableDeclaration') {
      for (const declarator of statement.declarations) {
        if (declarator.id.type !== 'Identifier') continue;
        const name = declarator.id.name;
        if (isComponentName(name)) {
          define(name, declarator);
          // Resolved below, so export const Panel = memo(PanelBody) names PanelBody.
          if (exported) exportsMap[name] = { local: name };
        } else {
          helper(name, declarator);
        }
      }
    }
  }

  // export { A, B as C } and export default X: follow local aliases and wrappers such as connect()(X).
  const resolveLocal = (node, seen = new Set()) => {
    node = unwrapTs(node);
    if (!node) return null;
    if (node.type === 'Identifier') {
      if (seen.has(node.name)) return null;
      seen.add(node.name);
      if (importBindings[node.name]) return { reexport: importBindings[node.name] };
      const binding = program.scope.getBinding(node.name);
      const declarator = binding?.path;
      if (declarator?.isVariableDeclarator() && declarator.node.init) {
        const inner = resolveLocal(declarator.node.init, seen);
        if (inner) return inner;
      }
      return definitions.has(node.name) ? { name: node.name } : null;
    }
    if (node.type === 'CallExpression') {
      for (const arg of node.arguments) {
        const found = resolveLocal(arg, seen);
        if (found) return found;
      }
      if (node.callee.type === 'CallExpression') return resolveLocal(node.callee, seen);
    }
    return null;
  };
  for (const [exportedName, target] of Object.entries(exportsMap)) {
    if (typeof target === 'string') continue;
    const found = target.local
      ? resolveLocal({ type: 'Identifier', name: target.local })
      : resolveLocal(target.expression);
    delete exportsMap[exportedName];
    if (found?.name) {
      exportsMap[exportedName] = found.name;
      definitions.get(found.name).exports.push(exportedName);
    } else if (found?.reexport) {
      reexports[exportedName] = found.reexport;
    }
  }

  // Definitions that own a fact at this path: the containing definition, or the users of the
  // containing helper, followed through references.
  const ownersOf = (path, seen = new Set()) => {
    const containerPath = path.findParent(parent => containers.has(parent.node));
    if (!containerPath) return [];
    const container = containers.get(containerPath.node);
    if (typeof container !== 'string') return [container];
    if (container === '\0default' || seen.has(container)) return [];
    seen.add(container);
    const binding = program.scope.getBinding(container);
    const owners = new Set();
    for (const reference of binding?.referencePaths || []) {
      for (const owner of ownersOf(reference, seen)) owners.add(owner);
    }
    return [...owners];
  };

  const unowned = define('\0unowned', Symbol('unowned'));
  const attribute = path => {
    const owners = ownersOf(path);
    return owners.length ? owners : [unowned];
  };

  const classOwner = path => {
    const classPath = path.findParent(parent => parent.isClass());
    return classPath ? attribute(classPath) : [];
  };

  const refFor = (path, childName) => {
    const [root, member] = childName.split('.');
    const binding = path.scope.getBinding(root);
    if (!binding) return { kind: 'global' };
    if (binding.kind === 'module') {
      const imported = importBindings[root];
      if (!imported) return { kind: 'global' };
      return { kind: 'import', source: imported.source, imported: imported.imported === '*' && member ? member : imported.imported };
    }
    if (binding.scope === program.scope && !member) {
      // const Connected = connect(...)(Panel) or const Button = BaseButton: follow the alias.
      const init = binding.path.isVariableDeclarator() ? binding.path.node.init : null;
      const aliased = init && resolveLocal(init, new Set([root]));
      if (aliased?.name) return { kind: 'local', name: aliased.name };
      if (aliased?.reexport) return { kind: 'import', ...aliased.reexport };
      if (definitions.has(root)) return { kind: 'local', name: root };
    }
    return { kind: 'dynamic' };
  };

  traverse(ast, {
    JSXElement(path) {
      const owners = attribute(path);
      for (const owner of owners) owner.hasJsx = true;
      const childName = jsxChildName(path.node.openingElement.name);
      if (!childName) return;
      if (!childRefs[childName]) childRefs[childName] = refFor(path, childName);
      const childProps = jsxPropNames(path.node.openingElement);
      for (const owner of owners) {
        owner.children.add(childName);
        owner.props[childName] = [...new Set([...(owner.props[childName] || []), ...childProps])];
      }
    },
    JSXFragment(path) {
      for (const owner of attribute(path)) owner.hasJsx = true;
    },
    ClassProperty(path) {
      if (path.node.key.name !== 'state' || path.node.static) return;
      const value = path.node.value;
      const state = value?.type === 'ObjectExpression' ? objectKeys(value) : ['Dynamic State'];
      for (const owner of classOwner(path)) owner.classState = state;
    },
    AssignmentExpression(path) {
      const { left, right, operator } = path.node;
      if (operator !== '=' || left.type !== 'MemberExpression' || left.computed ||
        left.object.type !== 'ThisExpression' || left.property.name !== 'state') return;
      const method = path.getFunctionParent()?.node;
      if (method?.type !== 'ClassMethod' || method.kind !== 'constructor') return;
      const state = right.type === 'ObjectExpression' ? objectKeys(right) : ['Dynamic State'];
      for (const owner of classOwner(path)) owner.classState = state;
    },
    CallExpression(path) {
      const callee = calleeName(path.node.callee);
      if (!callee) return;
      if (callee === 'connect') {
        // connect(mapState, mapDispatch)(Wrapped): the store reads belong to Wrapped.
        let owners = [];
        if (path.parentPath.isCallExpression() && path.parentPath.node.callee === path.node) {
          const wrapped = resolveLocal(path.parentPath.node.arguments[0]);
          if (wrapped?.name) owners = [definitions.get(wrapped.name)];
        }
        if (!owners.length) owners = attribute(path);
        const mapStateToProps = resolveFunction(path.get('arguments')[0]);
        const keys = mapStateToProps ? [...connectStorePaths(mapStateToProps)] : [];
        let actions = null;
        const mapDispatchToProps = path.node.arguments[1];
        if (mapDispatchToProps?.type === 'ObjectExpression') {
          actions = objectKeys(mapDispatchToProps);
        } else {
          const mapDispatch = resolveFunction(path.get('arguments')[1]);
          if (mapDispatch) actions = [...new Set(returnedObjects(mapDispatch).flatMap(object => objectKeys(object.node)))];
        }
        for (const owner of owners) {
          for (const key of keys) owner.reduxProps.add(key);
          if (actions) owner.actions = actions;
        }
      } else if (callee === 'useState' || callee === 'useReducer') {
        const parent = path.parent;
        const id = parent.type === 'VariableDeclarator' && parent.init === path.node ? parent.id : null;
        const first = id?.type === 'ArrayPattern' ? id.elements[0] : null;
        const name = first?.type === 'Identifier' ? first.name : `Hook: ${callee}`;
        for (const owner of attribute(path)) owner.hookState.push(name);
      } else if (callee === 'useSelector') {
        const selector = resolveFunction(path.get('arguments')[0]);
        if (!selector) return;
        const owners = attribute(path);
        visitStoreReads(selector, (_read, storePath) => {
          for (const owner of owners) owner.reduxProps.add(storePath);
        });
      }
    },
  });

  definitions.delete('\0unowned');
  const list = [...definitions.values()];
  const main = definitions.get(exportsMap.default) || list.find(definition => definition.hasJsx);
  const hasUnowned = unowned.hasJsx || unowned.children.size || unowned.hookState.length ||
    unowned.reduxProps.size || unowned.actions || unowned.classState;
  if (main && hasUnowned) {
    main.hasJsx ||= unowned.hasJsx;
    for (const child of unowned.children) {
      main.children.add(child);
      main.props[child] = [...new Set([...(main.props[child] || []), ...unowned.props[child]])];
    }
    main.hookState.push(...unowned.hookState);
    for (const key of unowned.reduxProps) main.reduxProps.add(key);
    if (unowned.actions) main.actions = unowned.actions;
    if (unowned.classState) main.classState = unowned.classState;
  }

  return {
    components: list.map(definition => {
      let state = definition.classState;
      if (definition.hookState.length) state = [...new Set([...(state || []), ...definition.hookState])];
      return {
        name: definition.name,
        hasJsx: definition.hasJsx,
        exports: definition.exports,
        state,
        reduxProps: [...definition.reduxProps],
        actions: definition.actions || [],
        children: [...definition.children],
        props: definition.props,
      };
    }),
    exports: exportsMap,
    reexports,
    starExports,
    childRefs,
    unownedJsx: Boolean(!main && hasUnowned),
  };
}

// Babel plugins for a file. TypeScript-only files (.ts, .mts, .cts) cannot contain JSX, and with the
// jsx plugin on, Babel reads their angle-bracket type assertions (<T>value) and generic arrows
// (<T,>(x: T) => x) as JSX and fails. Legacy decorators (@observer class ...) parse everywhere.
const TS_ONLY = new Set(['.ts', '.mts', '.cts']);
function parserPlugins(filePath) {
  const plugins = ['typescript', 'decorators-legacy'];
  return TS_ONLY.has(nodePath.extname(filePath || '').toLowerCase()) ? plugins : ['jsx', ...plugins];
}

function parseComponentForStateAndRedux(fileContent, componentHierarchy, filePath = '', collectImports = false, perComponent = false) {
  try {
    const ast = parser.parse(fileContent, {
      sourceType: 'module',
      plugins: parserPlugins(filePath),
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
        const callee = calleeName(path.node.callee);

        if (callee) {
          // Redux connect handling
          if (callee === 'connect') {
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
          else if (callee === 'useState' || callee === 'useReducer') {
            const parent = path.parent;
            const id = parent.type === 'VariableDeclarator' && parent.init === path.node ? parent.id : null;
            const first = id?.type === 'ArrayPattern' ? id.elements[0] : null;
            hookState.push(first?.type === 'Identifier' ? first.name : `Hook: ${callee}`);
          }
          // Redux hooks: useSelector records the store path it reads; useDispatch records nothing
          else if (callee === 'useSelector') {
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
      ...(perComponent && { definitions: describeComponents(ast, filePath) }),
    };
  } catch (error) {
    // A minimal record so analysis can continue; the caller reports the error.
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

/**
 * Parse one file's source. Returns the whole-file record (name, state, reduxProps, actions, children,
 * props, importMap, filePath, and error when Babel could not parse it). With collectImports it adds
 * importSources and hasJsx; with perComponent it adds definitions, one record per component.
 */
function parseFile(fileContent, filePath = '', { collectImports = false, perComponent = false } = {}) {
  return parseComponentForStateAndRedux(fileContent, [], filePath, collectImports, perComponent);
}

module.exports = parseComponentForStateAndRedux;
module.exports.parseFile = parseFile;
