// Match the declaration and the actual value application, not the shared
// dictionary binding. In purs 0.15.17 the latter often points at the first use.
import { parseAst } from "vite";
import MagicString from "magic-string";

export const runtime = "virtual:purs-solid/warnings";
const component = (op) => op === "setup" || op === "component";
const memo = (op) => op === "createMemo" || op === "createMemoWith";
const qualified = (ref) => ref?.value?.moduleName?.join(".");
const synthetic = (expr) => expr.annotation?.meta?.metaType === "IsSyntheticApp";

function walk(node, visit, parent, grandparent, scope) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parent, grandparent, scope);
    return;
  }
  visit(node, parent, grandparent, scope);
  if (node.type === "FunctionExpression") scope = node;
  for (const child of Object.values(node)) walk(child, visit, node, parent, scope);
}

// CoreFn counts source characters. Editors such as VS Code use UTF-16.
export function position(lines, span, op) {
  const { start: [line, column], end: [last, after] } = span;
  if (![line, column, last, after].every((n) => Number.isSafeInteger(n) && n > 0) ||
      last > lines.length || last < line || (last === line && after <= column) ||
      after > [...lines[last - 1]].length + 1) return;
  const prefix = [...lines[line - 1]].slice(0, column - 1).join("");
  const text = lines[line - 1].slice(prefix.length);
  const token = /^(?:[A-Z][\w']*\.)*([a-z][\w']*)/.exec(text);
  if (token?.[1] !== op || (last === line && column + token[0].length > after)) return;
  return { line, column: prefix.length + token[0].length - op.length + 1 };
}

// CoreFn marks dictionary applications as synthetic. Count only the arguments
// written in PureScript so a partial application can't claim a site.
function coreSites(core, lines) {
  const moduleName = core.moduleName.join(".");
  const aliases = new Map();
  for (const { identifier, expression } of core.decls) {
    let ref = expression;
    while (ref?.type === "App" && synthetic(ref)) ref = ref.abstraction;
    if (qualified(ref) === "Solid.Reactivity" && memo(ref.value.identifier)) aliases.set(identifier, ref.value.identifier);
  }
  const sites = [];
  for (const decl of core.decls) {
    walk(decl, (node, parent, grand) => {
      if (node.type !== "App" || synthetic(node)) return;
      let ref = node.abstraction;
      let args = 1;
      while (ref.type === "App") {
        if (!synthetic(ref)) args++;
        ref = ref.abstraction;
      }
      if (ref.type !== "Var") return;
      const module = qualified(ref);
      const op = module === moduleName ? aliases.get(ref.value.identifier) : ref.value.identifier;
      if (module === "Solid.Component" && component(op) && args === 1) {
        const pos = position(lines, ref.annotation.sourceSpan, op);
        if (pos) sites.push({ op, ...pos, name: decl.identifier, direct: decl.expression === node });
      } else if (memo(op) && (module === "Solid.Reactivity" || module === moduleName) &&
                 args === (op === "createMemoWith" ? 2 : 1)) {
        const pos = position(lines, node.annotation.sourceSpan, op);
        if (!pos || !decl.identifier) return;
        // A do binding compiles to bind(memo(...))(function (name) { ... }).
        const binder = parent?.argument === node && grand?.abstraction === parent &&
          grand.argument?.type === "Abs" ? grand.argument.argument : undefined;
        const returned = parent?.type === "Abs" && parent.body === node ? parent.argument : undefined;
        const argument = node.argument.type === "Var" && node.argument.value.sourcePos ? node.argument.value.identifier : undefined;
        if (binder || node === decl.expression || returned)
          sites.push({ op, ...pos, name: decl.identifier, binder, returned, argument });
      }
    });
  }
  return sites;
}

const unary = (expr) => expr?.type === "CallExpression" && expr.arguments.length === 1;
const member = (node) => node?.type === "MemberExpression" && !node.computed && node.object.type === "Identifier";
const jsName = (name) => name?.replaceAll("'", "$prime");

// Only follow plain namespace imports and pure dictionary specializations.
// Reject shadowed identifiers even in an unrelated branch of the declaration.
function generatedSites(code) {
  const imports = new Map(), declarations = new Map(), aliases = new Map();
  for (const node of parseAst(code).body) {
    if (node.type === "ImportDeclaration" && node.specifiers[0]?.type === "ImportNamespaceSpecifier")
      imports.set(node.specifiers[0].local.name, node.source.value);
    for (const { id, init } of node.declarations ?? []) if (init) declarations.set(id.name, init);
  }
  const from = (ref, module) => member(ref) && imports.get(ref.object.name) === "../" + module + "/index.js";
  // purs emits createMemo(dict) and createMemoWith(dict)(). The empty
  // call corresponds to the erased Row.Union constraint.
  function specialization(node) {
    const row = node?.type === "CallExpression" && !node.arguments.length;
    const call = row ? node.callee : node;
    if (!unary(call) || !from(call.callee, "Solid.Reactivity")) return;
    const op = call.callee.property.name;
    const [dict] = call.arguments;
    if (op !== (row ? "createMemoWith" : "createMemo") || !from(dict, "Solid.Internal.Tracked") ||
        !["trackedAccessor", "trackedAsync"].includes(dict.property.name)) return;
    return { op, dict, module: call.callee.object.name };
  }
  for (const [name, init] of declarations) {
    const spec = specialization(init);
    if (spec) aliases.set(name, spec);
  }
  const specOf = (callee) => aliases.get(callee.name) ?? specialization(callee);
  const sites = [];
  for (const [name, init] of declarations) {
    if (unary(init) && from(init.callee, "Solid.Component") && component(init.callee.property.name))
      sites.push({ name, op: init.callee.property.name, node: init });
    const shadowed = new Set(), calls = [];
    walk(init, (node, parent, grand, scope) => {
      if (node.params) for (const param of node.params) shadowed.add(param.name);
      if (node.type === "VariableDeclarator") shadowed.add(node.id.name);
      if (!unary(node)) return;
      const opts = unary(node.callee) && specOf(node.callee.callee)?.op === "createMemoWith" ? node.callee : null;
      const callee = opts?.callee ?? node.callee;
      const spec = specOf(callee);
      if (!spec || !!opts !== (spec.op === "createMemoWith")) return;
      const binder = unary(parent) && parent.arguments[0] === node && unary(grand) && grand.callee === parent &&
        grand.arguments[0].type === "FunctionExpression" ? grand.arguments[0].params[0]?.name : undefined;
      const returned = parent?.type === "ReturnStatement" && scope?.body.body.at(-1) === parent ? scope.params[0]?.name : undefined;
      if (!binder && node !== init && !returned) return;
      calls.push({ name, binder, returned, ...spec, options: opts?.arguments[0], node, alias: callee.name });
    });
    for (const call of calls) {
      if (![call.alias, call.module, call.dict.object.name].some((id) => shadowed.has(id))) sites.push(call);
    }
  }
  return sites;
}

const siteKey = ({ name, op, binder, returned }) => JSON.stringify([jsName(name), op, jsName(binder), jsName(returned)]);

// Require a unique match in both CoreFn and JS. The binding and operation
// survive line moves. The registry also checks the expression before reusing an ID.
export function matchSites(code, core, source) {
  const authored = coreSites(core, source.split(/\r?\n/));
  const byKey = Map.groupBy(authored.filter((site) => site.direct || memo(site.op)), siteKey);
  const sites = [];
  for (const [key, calls] of Map.groupBy(generatedSites(code), siteKey)) {
    const matches = byKey.get(key);
    if (calls.length !== 1 || matches?.length !== 1) continue;
    const [call] = calls;
    const { line, column, argument } = matches[0];
    if (argument && jsName(argument) !== call.node.arguments[0].name) continue;
    sites.push({ ...call, line, column, key });
  }
  return { sites, authored };
}

// Offsets below belong to the unmodified compiler output. Keep the clean
// version for hot signatures, which should never depend on source positions.
export function instrument(code, id, sites, batch) {
  const edits = new MagicString(code);
  const owners = new Map();
  function wrap({ start, end }, callee, first) {
    edits.appendLeft(start, `${callee}(${first}, `);
    edits.prependRight(end, ")");
  }
  let api = "$pursLocations";
  while (code.includes(api)) api += "$";
  if (batch) {
    edits.prepend(`import * as ${api} from "${runtime}";\n${api}.register(${JSON.stringify(batch)});\n`);
  }
  for (const { op, name, binder, node, options, module, dict, location } of sites) {
    const site = JSON.stringify(location);
    if (component(op)) {
      owners.set(name, batch ? `${api}.component(${site})` : site);
      continue;
    }
    // createMemo is createMemoWith {}. Give each call fresh defaults so
    // explicit options win and a shared options record stays untouched.
    const defaults = JSON.stringify({ loc: location.loc, name: binder });
    if (options) {
      wrap(options, "Object.assign", defaults);
    } else {
      const dictionary = code.slice(dict.start, dict.end);
      edits.overwrite(node.callee.start, node.callee.end, `${module}.createMemoWith(${dictionary})()(${defaults})`);
    }
    if (batch) wrap(node.arguments[0], api + ".compute", site);
  }
  return { owners, code: edits.toString(), map: edits.generateMap({ source: id, hires: true }) };
}
