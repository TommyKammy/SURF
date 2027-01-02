// Collect mutation targets without trusting line numbers.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createProject, isCode, normalizeText, oneLine, patternNames, walkAst,
} from "./source.mjs";

function shortHash(value) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 8);
}

const REFUSAL_STATUS = new Set([401, 403, 404, 429]);
const REFUSAL_SEED = ["forbidden", "missing", "deniedTarget"];
const AUDIT_TABLES = [
  "operations", "access_events", "operation_notes", "governance_access_events",
  "surf_case_reads", "surf_proposal_access", "surf_draft_access", "surf_report_reads",
];
const AUDIT_ACTION_TABLES = new Set(["operations", "access_events", "governance_access_events"]);
const IDENTITY_COLUMNS = [
  "requester_id", "user_id", "recipient_id", "assigned_user_id", "owner_id", "created_by",
  "assignee_id", "actor_id", "reviewer_id", "approver_id", "delegator_id", "delegate_id",
  "viewer_id", "author_id", "manager_id", "stand_in_id", "supervisor_id", "subject_id",
  "created_by_id", "updated_by", "granted_by", "approved_by", "decided_by", "executed_by",
  "requested_by",
];
const SQL_PATTERNS = [
  /\b[A-Za-z_]\w*\.role\s*(?:=|<>|!=)\s*'[^']*'/g,
  /\b[A-Za-z_]\w*\.role\s+(?:NOT\s+)?IN\s*\([^)]*\)/gi,
  new RegExp(`\\b[A-Za-z_]\\w*\\.(?:${IDENTITY_COLUMNS.join("|")})\\s*=\\s*(?:u|viewer|actor|su)\\.id`, "g"),
  new RegExp(`\\b(?:u|viewer|actor|su)\\.id\\s*=\\s*[A-Za-z_]\\w*\\.(?:${IDENTITY_COLUMNS.join("|")})`, "g"),
];
const SELF_ID = /^(?:body|response|value)$/;

function unwrap(node) {
  let n = node;
  while (n && [
    "ParenthesizedExpression", "TSAsExpression", "TSNonNullExpression",
    "TSTypeAssertion", "TSSatisfiesExpression",
  ].includes(n.type)) n = n.expression;
  return n;
}

function isFunctionNode(node) {
  return Boolean(node) && ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type);
}

function propertyName(node) {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal") return String(node.value);
  if (node.type === "PrivateIdentifier") return node.name;
  return null;
}

function memberProperty(node) {
  if (!node || node.type !== "MemberExpression") return null;
  return node.computed ? propertyName(node.property) : propertyName(node.property);
}

function paramIdentifierName(param) {
  const p = param;
  if (!p) return null;
  if (p.type === "Identifier") return p.name;
  if (p.type === "AssignmentPattern") return paramIdentifierName(p.left);
  if (p.type === "RestElement") return paramIdentifierName(p.argument);
  if (p.type === "TSParameterProperty") return paramIdentifierName(p.parameter);
  return null;
}

function functionParamInfo(node) {
  return (node?.params ?? []).map((param, index) => ({
    index,
    node: param,
    name: paramIdentifierName(param),
    pattern: param?.type === "TSParameterProperty" ? param.parameter : param,
  }));
}

/**
 * Lexical declaration index used by the collectors: imported functions,
 * local const arrows and SQL constants are resolved from the syntax tree.
 */
function buildScopeModel(project, files) {
  const infos = new Map();
  const model = {
    project,
    info: (file) => infos.get(file) ?? null,
  };

  function addDecl(info, ownerNode, name, kind, node) {
    const key = ownerNode ?? info.m.program;
    if (!info.decls.has(key)) info.decls.set(key, new Map());
    const byName = info.decls.get(key);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push({ name, kind, node, start: node.start });
  }

  for (const file of files) {
    if (infos.has(file)) continue;
    const m = project.moduleOf(file);
    const info = {
      file, m, text: m.text, parents: new Map(), functions: [],
      fnByNode: new Map(), decls: new Map(), classes: [],
    };
    const visit = (node, parent, ownerFn) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, parent, ownerFn);
        return;
      }
      if (typeof node.type !== "string") return;
      info.parents.set(node, parent);
      if (node.type === "VariableDeclarator" && node.id?.type === "Identifier" && node.init) {
        addDecl(info, ownerFn, node.id.name, "variable", node);
      } else if (node.type === "FunctionDeclaration" && node.id?.name) {
        addDecl(info, ownerFn, node.id.name, "function", node);
      } else if (node.type === "ClassDeclaration" && node.id?.name) {
        addDecl(info, ownerFn, node.id.name, "class", node);
        info.classes.push(node);
      } else if (node.type === "ClassExpression" && node.id?.name) {
        info.classes.push(node);
      }
      let nextOwner = ownerFn;
      if (isFunctionNode(node)) {
        const parentInfo = ownerFn ? info.fnByNode.get(ownerFn) : null;
        let name = node.id?.name ?? null;
        if (!name && parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier") name = parent.id.name;
        else if (!name && parent?.type === "Property") name = propertyName(parent.key);
        else if (!name && parent?.type === "PropertyDefinition") name = propertyName(parent.key);
        else if (!name && parent?.type === "MethodDefinition") name = propertyName(parent.key);
        const fnInfo = {
          node, file, name, parentFnNode: ownerFn, parentFn: parentInfo, info,
        };
        info.fnByNode.set(node, fnInfo);
        info.functions.push(fnInfo);
        nextOwner = node;
      }
      for (const key of Object.keys(node)) {
        if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
        const child = node[key];
        if (child && typeof child === "object") visit(child, node, nextOwner);
      }
    };
    visit(m.program, null, null);
    infos.set(file, info);
  }

  function enclosingFunction(info, node) {
    let current = node ? (info.parents.get(node) ?? node) : null;
    while (current && !isFunctionNode(current)) current = info.parents.get(current);
    return current ? info.fnByNode.get(current) ?? null : null;
  }
  model.enclosingFunction = enclosingFunction;

  function lookupDeclInScope(info, ownerNode, name, useNode) {
    const byName = info.decls.get(ownerNode ?? info.m.program);
    const list = byName?.get(name);
    if (!list?.length) return null;
    const before = list.filter((entry) => entry.start <= (useNode?.start ?? Infinity));
    return before.at(-1) ?? list[0];
  }

  function resolveTopLevelExport(file, name, seen = new Set()) {
    const info = infos.get(file);
    if (!info) return null;
    const key = `${file}\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const exp = info.m.exports.get(name);
    if (exp?.from) {
      const target = project.target(file, exp.from);
      if (!target) return null;
      return resolveTopLevelExport(target, exp.name, seen);
    }
    if (exp?.local) {
      const decl = info.decls.get(info.m.program)?.get(exp.local)?.at(-1);
      if (decl) return { info, decl };
    }
    if (!exp) {
      for (const star of info.m.stars) {
        const target = project.target(file, star);
        if (!target) continue;
        const found = resolveTopLevelExport(target, name, seen);
        if (found) return found;
      }
    }
    return null;
  }

  model.resolveDeclaration = (file, useNode, name) => {
    const info = infos.get(file);
    if (!info) return null;
    let fn = enclosingFunction(info, useNode);
    let owner = fn ? fn.node : null;
    for (;;) {
      const decl = lookupDeclInScope(info, owner, name, useNode);
      if (decl) return { info, decl };
      if (!owner) break;
      owner = info.fnByNode.get(owner)?.parentFnNode ?? null;
    }
    const imp = info.m.imports.get(name);
    if (imp && imp.name !== "*") {
      const target = project.target(file, imp.from);
      if (target) {
        const found = resolveTopLevelExport(target, imp.name);
        if (found) return found;
      }
    }
    return null;
  };

  model.resolveFunction = (file, useNode, callee) => {
    const c = unwrap(callee);
    if (!c || c.type !== "Identifier") return null;
    const found = model.resolveDeclaration(file, useNode, c.name);
    if (!found) return null;
    const { info, decl } = found;
    if (decl.kind === "function") return { info, fnNode: decl.node, name: decl.name };
    if (decl.kind === "variable" && isFunctionNode(decl.node.init)) {
      return { info, fnNode: decl.node.init, name: decl.name };
    }
    return null;
  };

  model.resolveVariableInit = (file, useNode, name) => {
    const found = model.resolveDeclaration(file, useNode, name);
    if (!found || found.decl.kind !== "variable") return null;
    return { ...found, init: found.decl.node.init };
  };

  return model;
}

function functionReturnExpressions(fnNode) {
  const returns = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node.type !== "string") return;
    if (node !== fnNode && isFunctionNode(node)) return;
    if (node === fnNode) {
      if (node.body?.type === "BlockStatement") visit(node.body);
      else if (node.body) returns.push(node.body);
      return;
    }
    if (node.type === "ReturnStatement") {
      if (node.argument) returns.push(node.argument);
      return;
    }
    for (const key of Object.keys(node)) {
      if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
      const child = node[key];
      if (child && typeof child === "object") visit(child);
    }
  };
  visit(fnNode);
  return returns;
}

function createResponseAnalyzer(model) {
  const functionCache = new Map();

  function valueResult(values = [], unknown = false) {
    return { values: new Set(values), unknown };
  }

  function combineValues(a, b) {
    const values = new Set([...a.values, ...b.values]);
    return { values, unknown: a.unknown || b.unknown };
  }

  function responseResult(response, values = [], unknown = false) {
    return { response, statuses: new Set(values), unknown };
  }

  function combineResponses(a, b) {
    if (!a.response) return b;
    if (!b.response) return a;
    return {
      response: true,
      statuses: new Set([...a.statuses, ...b.statuses]),
      unknown: a.unknown || b.unknown,
    };
  }

  function statusValues(expr, ctx, depth = 0) {
    if (depth > 12) return valueResult([], true);
    const node = unwrap(expr);
    if (!node) return valueResult([], true);
    if (node.type === "Literal") {
      if (typeof node.value === "number") return valueResult([node.value], false);
      return valueResult([], true);
    }
    if (node.type === "TemplateLiteral" && !node.expressions?.length) {
      const value = Number(node.quasis?.[0]?.value?.cooked);
      return Number.isFinite(value) ? valueResult([value], false) : valueResult([], true);
    }
    if (node.type === "ConditionalExpression") {
      return combineValues(
        statusValues(node.consequent, ctx, depth + 1),
        statusValues(node.alternate, ctx, depth + 1),
      );
    }
    if (node.type === "LogicalExpression") {
      return combineValues(
        statusValues(node.left, ctx, depth + 1),
        statusValues(node.right, ctx, depth + 1),
      );
    }
    if (node.type === "Identifier") {
      if (ctx.env?.has(node.name)) {
        const bound = ctx.env.get(node.name);
        return statusValues(bound.node, bound.ctx, depth + 1);
      }
      const resolved = model.resolveVariableInit(ctx.file, node, node.name);
      if (resolved) {
        return statusValues(resolved.init, {
          file: resolved.info.file,
          fnNode: (() => {
            let p = resolved.info.parents.get(resolved.decl.node);
            while (p && !isFunctionNode(p)) p = resolved.info.parents.get(p);
            return p;
          })(),
          env: resolved.info.file === ctx.file ? (ctx.env ?? new Map()) : new Map(),
        }, depth + 1);
      }
      return valueResult([], true);
    }
    if (node.type === "SequenceExpression" && node.expressions?.length) {
      return statusValues(node.expressions.at(-1), ctx, depth + 1);
    }
    return valueResult([], true);
  }

  function statusFromInit(init, ctx, depth) {
    if (!init) return valueResult([200], false);
    const node = unwrap(init);
    if (node?.type !== "ObjectExpression") return valueResult([], true);
    const prop = (node.properties ?? []).find((item) => item.type === "Property"
      && propertyName(item.key) === "status");
    if (!prop) return valueResult([200], false);
    return statusValues(prop.value, ctx, depth + 1);
  }

  function objectReturnEntries(expr, ctx, depth = 0, stack = new Set()) {
    if (depth > 12) return [];
    const node = unwrap(expr);
    if (!node) return [];
    const key = `${ctx.file}\0${node.start}\0${node.end}`;
    if (stack.has(key)) return [];
    stack.add(key);
    try {
      if (node.type === "AwaitExpression") {
        return objectReturnEntries(node.argument, ctx, depth + 1, stack);
      }
      if (node.type === "ObjectExpression") return [{ node, ctx }];
      if (node.type === "ConditionalExpression") {
        return [
          ...objectReturnEntries(node.consequent, ctx, depth + 1, stack),
          ...objectReturnEntries(node.alternate, ctx, depth + 1, stack),
        ];
      }
      if (node.type === "LogicalExpression") {
        return [
          ...objectReturnEntries(node.left, ctx, depth + 1, stack),
          ...objectReturnEntries(node.right, ctx, depth + 1, stack),
        ];
      }
      if (node.type === "SequenceExpression" && node.expressions?.length) {
        return objectReturnEntries(node.expressions.at(-1), ctx, depth + 1, stack);
      }
      if (node.type === "Identifier") {
        if (ctx.env?.has(node.name)) {
          const bound = ctx.env.get(node.name);
          return objectReturnEntries(bound.node, bound.ctx, depth + 1, stack);
        }
        const resolved = model.resolveVariableInit(ctx.file, node, node.name);
        if (!resolved) return [];
        const ownerFnNode = (() => {
          let p = resolved.info.parents.get(resolved.decl.node);
          while (p && !isFunctionNode(p)) p = resolved.info.parents.get(p);
          return p;
        })();
        return objectReturnEntries(resolved.init, {
          file: resolved.info.file, fnNode: ownerFnNode,
          env: resolved.info.file === ctx.file ? (ctx.env ?? new Map()) : new Map(),
        }, depth + 1, stack);
      }
      if (node.type === "CallExpression") {
        const callee = unwrap(node.callee);
        if (callee?.type !== "Identifier") return [];
        const target = model.resolveFunction(ctx.file, node, callee);
        if (!target) return [];
        const fnNode = target.fnNode;
        const fnKey = `${target.info.file}\0${fnNode.start}\0${fnNode.end}`;
        if (stack.has(fnKey)) return [];
        stack.add(fnKey);
        try {
          const env = new Map();
          for (const param of functionParamInfo(fnNode)) {
            if (!param.name) continue;
            const arg = node.arguments?.[param.index];
            if (arg) env.set(param.name, { node: arg, ctx });
            else if (param.pattern?.type === "AssignmentPattern") {
              env.set(param.name, {
                node: param.pattern.right,
                ctx: { file: target.info.file, fnNode, env: new Map() },
              });
            }
          }
          const nextCtx = { file: target.info.file, fnNode, env };
          return functionReturnExpressions(fnNode).flatMap((ret) => (
            objectReturnEntries(ret, nextCtx, depth + 1, stack)
          ));
        } finally {
          stack.delete(fnKey);
        }
      }
      return [];
    } finally {
      stack.delete(key);
    }
  }

  function responseStatus(expr, ctx, depth = 0, visiting = new Set()) {
    if (depth > 12) return responseResult(false);
    const node = unwrap(expr);
    if (!node) return responseResult(false);
    if (node.type === "AwaitExpression") return responseStatus(node.argument, ctx, depth + 1, visiting);
    if (node.type === "MemberExpression") {
      if (memberProperty(node) === "response") {
        let result = responseResult(false);
        for (const entry of objectReturnEntries(node.object, ctx, depth + 1)) {
          const props = (entry.node.properties ?? []).filter((item) => item.type === "Property"
            && propertyName(item.key) !== null);
          const okProp = props.find((item) => propertyName(item.key) === "ok");
          const responseProp = props.find((item) => propertyName(item.key) === "response");
          if (!okProp || !responseProp) continue;
          const okValue = unwrap(okProp.value);
          if (!(okValue?.type === "Literal" && okValue.value === false)) continue;
          const status = responseStatus(responseProp.value, entry.ctx, depth + 1, visiting);
          if (status.response) result = combineResponses(result, status);
        }
        return result;
      }
      return responseResult(false);
    }
    if (node.type === "ConditionalExpression") {
      return combineResponses(
        responseStatus(node.consequent, ctx, depth + 1, visiting),
        responseStatus(node.alternate, ctx, depth + 1, visiting),
      );
    }
    if (node.type === "LogicalExpression") {
      return combineResponses(
        responseStatus(node.left, ctx, depth + 1, visiting),
        responseStatus(node.right, ctx, depth + 1, visiting),
      );
    }
    if (node.type === "NewExpression") {
      const callee = unwrap(node.callee);
      if (callee?.type === "Identifier" && callee.name === "Response") {
        const init = node.arguments?.[1];
        const initNode = unwrap(init);
        if (initNode?.type === "ObjectExpression" || !init) {
          const status = statusFromInit(init, ctx, depth);
          return responseResult(true, status.values, status.unknown);
        }
        const inherited = responseStatus(init, ctx, depth + 1, visiting);
        return responseResult(true, inherited.statuses, inherited.unknown);
      }
      return responseResult(false);
    }
    if (node.type === "ObjectExpression") {
      const props = (node.properties ?? []).filter((item) => item.type === "Property"
        && propertyName(item.key) !== null);
      const okProp = props.find((item) => propertyName(item.key) === "ok");
      const responseProp = props.find((item) => propertyName(item.key) === "response");
      if (okProp && responseProp) {
        const okValue = unwrap(okProp.value);
        if (okValue?.type === "Literal" && okValue.value === false) {
          return responseStatus(responseProp.value, ctx, depth + 1, visiting);
        }
      }
      return responseResult(false);
    }
    if (node.type === "Identifier") {
      if (ctx.env?.has(node.name)) {
        const bound = ctx.env.get(node.name);
        return responseStatus(bound.node, bound.ctx, depth + 1, visiting);
      }
      const resolved = model.resolveVariableInit(ctx.file, node, node.name);
      if (!resolved) return responseResult(false);
      const ownerFnNode = (() => {
        let p = resolved.info.parents.get(resolved.decl.node);
        while (p && !isFunctionNode(p)) p = resolved.info.parents.get(p);
        return p;
      })();
      const nextCtx = {
        file: resolved.info.file, fnNode: ownerFnNode,
        env: resolved.info.file === ctx.file ? (ctx.env ?? new Map()) : new Map(),
      };
      return responseStatus(resolved.init, nextCtx, depth + 1, visiting);
    }
    if (node.type !== "CallExpression") return responseResult(false);
    const callee = unwrap(node.callee);
    if (callee?.type === "MemberExpression") {
      const object = unwrap(callee.object);
      if (object?.type === "Identifier" && object.name === "Response" && memberProperty(callee) === "json") {
        const init = node.arguments?.[1];
        const status = statusFromInit(init, ctx, depth);
        return responseResult(true, status.values, status.unknown);
      }
      return responseResult(false);
    }
    if (callee?.type !== "Identifier") return responseResult(false);
    const target = model.resolveFunction(ctx.file, node, callee);
    if (!target) {
      if (callee.name === "json" || callee.name === "scimJson") {
        const status = statusValues(node.arguments?.[1], ctx, depth + 1);
        return responseResult(true, status.values, Boolean(node.arguments?.[1]) ? status.unknown : false);
      }
      if (callee.name === "harden") {
        const first = node.arguments?.[0];
        return first ? responseStatus(first, ctx, depth + 1, visiting) : responseResult(false);
      }
      return responseResult(false);
    }
    const fnNode = target.fnNode;
    if (visiting.has(fnNode)) return responseResult(false);
    visiting.add(fnNode);
    try {
      const params = functionParamInfo(fnNode);
      const env = new Map();
      for (const param of params) {
        if (!param.name) continue;
        const arg = node.arguments?.[param.index];
        if (arg) {
          env.set(param.name, { node: arg, ctx });
        } else if (param.pattern?.type === "AssignmentPattern") {
          env.set(param.name, {
            node: param.pattern.right,
            ctx: { file: target.info.file, fnNode, env: new Map() },
          });
        }
      }
      const nextCtx = { file: target.info.file, fnNode, env };
      const returns = functionReturnExpressions(fnNode);
      let result = responseResult(false);
      let nonResponse = false;
      for (const ret of returns) {
        const value = responseStatus(ret, nextCtx, depth + 1, visiting);
        if (!value.response) nonResponse = true;
        result = combineResponses(result, value);
      }
      if (!result.response || nonResponse) return responseResult(false);
      if (fnNode.body?.type === "BlockStatement") {
        const stmts = fnNode.body.body.filter((st) => st.type !== "EmptyStatement");
        const last = stmts.at(-1);
        if (!last || !(last.type === "ReturnStatement" || last.type === "ThrowStatement"
          || (last.type === "IfStatement" && last.alternate
            && ["ReturnStatement", "ThrowStatement"].includes(last.consequent?.type)
            && ["ReturnStatement", "ThrowStatement"].includes(last.alternate?.type)))) {
          return responseResult(false);
        }
      }
      return result;
    } finally {
      visiting.delete(fnNode);
    }
  }

  function refusalStatus(expr, ctx) {
    const result = responseStatus(expr, ctx);
    if (!result.response) return { kind: null, unknown: false, response: false };
    if ([...result.statuses].some((status) => status < 400)) {
      return { kind: null, unknown: false, response: true };
    }
    const refusal = [...result.statuses].filter((status) => REFUSAL_STATUS.has(status));
    if (result.unknown) {
      return { kind: null, unknown: true, response: true };
    }
    if (!refusal.length) return { kind: null, unknown: false, response: true };
    return { kind: `http-${refusal[0]}`, unknown: false, response: true };
  }

  return { responseStatus, refusalStatus, statusValues, functionCache };
}

function defaultParamStatuses(fn) {
  const map = new Map();
  for (const p of fn.params ?? []) {
    if (p.type === "AssignmentPattern" && p.left?.type === "Identifier"
      && p.right?.type === "Literal" && typeof p.right.value === "number") {
      map.set(p.left.name, p.right.value);
    }
  }
  return map;
}

function discoverErrorClasses(model, files) {
  const byNode = new Map();
  for (const file of files) {
    const info = model.info(file);
    if (!info) continue;
    for (const node of info.classes) {
      const entry = { node, file, fixedStatus: null, statusParamIndex: null };
      const body = node.body?.body ?? [];
      for (const element of body) {
        const key = propertyName(element.key);
        if (element.type === "PropertyDefinition" && key === "status") {
          const value = unwrap(element.value);
          if (value?.type === "Literal" && typeof value.value === "number") entry.fixedStatus = value.value;
        }
        if (element.type === "MethodDefinition" && key === "status" && element.kind === "get") {
          const returns = functionReturnExpressions(element.value);
          if (returns.length === 1) {
            const value = unwrap(returns[0]);
            if (value?.type === "Literal" && typeof value.value === "number") entry.fixedStatus = value.value;
          }
        }
        if (element.type === "MethodDefinition" && element.kind === "constructor") {
          const params = functionParamInfo(element.value);
          const statusParam = params.find((param) => param.name === "status");
          entry.statusParamIndex = statusParam ? statusParam.index : null;
          const scan = (n) => {
            if (!n || typeof n !== "object") return;
            if (Array.isArray(n)) { for (const item of n) scan(item); return; }
            if (typeof n.type !== "string") return;
            if (n.type === "CallExpression" && n.callee?.type === "Super") {
              const first = unwrap(n.arguments?.[0]);
              if (first?.type === "Literal" && typeof first.value === "number") entry.fixedStatus = first.value;
            }
            if (n.type === "AssignmentExpression") {
              const left = unwrap(n.left);
              if (left?.type === "MemberExpression" && left.object?.type === "ThisExpression"
                && memberProperty(left) === "status") {
                const right = unwrap(n.right);
                if (right?.type === "Literal" && typeof right.value === "number") entry.fixedStatus = right.value;
              }
            }
            for (const key2 of Object.keys(n)) {
              if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key2)) continue;
              const child = n[key2];
              if (child && typeof child === "object") scan(child);
            }
          };
          scan(element.value.body);
        }
      }
      byNode.set(node, entry);
    }
  }
  return byNode;
}

function statusCandidates(expr, paramDefaults, context, depth = 0) {
  if (depth > 12) return { values: new Set(), unknown: true };
  const n = unwrap(expr);
  if (!n) return { values: new Set(), unknown: true };
  if (n.type === "Literal") {
    if (typeof n.value === "number") return { values: new Set([n.value]), unknown: false };
    return { values: new Set(), unknown: true };
  }
  if (n.type === "TemplateLiteral" && !n.expressions?.length) {
    const value = Number(n.quasis?.[0]?.value?.cooked);
    return Number.isFinite(value)
      ? { values: new Set([value]), unknown: false }
      : { values: new Set(), unknown: true };
  }
  if (n.type === "ConditionalExpression" || n.type === "LogicalExpression") {
    const left = n.type === "ConditionalExpression"
      ? statusCandidates(n.consequent, paramDefaults, context, depth + 1)
      : statusCandidates(n.left, paramDefaults, context, depth + 1);
    const right = n.type === "ConditionalExpression"
      ? statusCandidates(n.alternate, paramDefaults, context, depth + 1)
      : statusCandidates(n.right, paramDefaults, context, depth + 1);
    return {
      values: new Set([...left.values, ...right.values]),
      unknown: left.unknown || right.unknown,
    };
  }
  if (n.type === "Identifier") {
    if (paramDefaults.has(n.name)) return { values: new Set([paramDefaults.get(n.name)]), unknown: false };
    const resolved = context.model.resolveVariableInit(context.file, n, n.name);
    if (resolved) {
      return statusCandidates(resolved.init, new Map(), {
        ...context, file: resolved.info.file,
      }, depth + 1);
    }
    return { values: new Set(), unknown: true };
  }
  return { values: new Set(), unknown: true };
}

function newErrorKind(expr, paramDefaults, context) {
  const n = unwrap(expr);
  if (!n || n.type !== "NewExpression") return null;
  if (n.callee?.type !== "Identifier") return null;
  const resolved = context.model.resolveDeclaration(context.file, n, n.callee.name);
  if (!resolved || resolved.decl.kind !== "class") return null;
  const info = context.classes.get(resolved.decl.node);
  if (!info) return null;
  if (info.fixedStatus !== null) {
    return REFUSAL_STATUS.has(info.fixedStatus) ? `http-${info.fixedStatus}` : null;
  }
  if (info.statusParamIndex === null) return null;
  const arg = n.arguments?.[info.statusParamIndex];
  if (!arg) return null;
  const status = statusCandidates(arg, paramDefaults, context);
  if (status.unknown || !status.values.size) return null;
  const values = [...status.values];
  if (!values.every((value) => REFUSAL_STATUS.has(value))) return null;
  return `http-${values[0]}`;
}

function refusalCallName(expr, known, context) {
  const n = unwrap(expr);
  if (!n) return null;
  if (n.type === "CallExpression" && n.callee?.type === "Identifier") {
    const target = context?.model?.resolveFunction(context.file, n, n.callee);
    if (target) {
      if (context.knownNodes?.has(target.fnNode)) return n.callee.name;
      if (REFUSAL_SEED.includes(n.callee.name)) return n.callee.name;
      return null;
    }
    return REFUSAL_SEED.includes(n.callee.name) && known.has(n.callee.name) ? n.callee.name : null;
  }
  return null;
}

function directRefusalExpr(expr, known, paramDefaults, context) {
  const n = unwrap(expr);
  if (n?.type === "AwaitExpression") {
    return directRefusalExpr(n.argument, known, paramDefaults, context);
  }
  const call = refusalCallName(expr, known, context);
  if (call) return call;
  const errorKind = newErrorKind(expr, paramDefaults, context);
  if (errorKind) return errorKind;
  return null;
}

function refusalExpr(expr, known, paramDefaults, context) {
  const direct = directRefusalExpr(expr, known, paramDefaults, context);
  if (direct) return direct;
  if (context.responses) {
    const result = context.responses.refusalStatus(expr, {
      file: context.file, fnNode: context.fnNode ?? null, env: new Map(),
    });
    if (result.kind) return result.kind;
  }
  return null;
}

function blockEndsWithRefusal(block, known, defaults, context, direct = false) {
  const body = block.body.filter((s) => s.type !== "EmptyStatement");
  if (!body.length) return null;
  const last = body.at(-1);
  if (last.type === "ReturnStatement" && !last.argument) {
    const prev = body.at(-2);
    if (!prev) return null;
    return statementEndsWithRefusal(prev, known, defaults, context, direct);
  }
  return statementEndsWithRefusal(last, known, defaults, context, direct);
}

function statementEndsWithRefusal(statement, known, defaults, context, direct = false) {
  const pick = direct ? directRefusalExpr : refusalExpr;
  const n = statement;
  if (!n) return null;
  if (n.type === "BlockStatement") return blockEndsWithRefusal(n, known, defaults, context, direct);
  if (n.type === "ThrowStatement") {
    return n.argument ? pick(n.argument, known, defaults, context) : null;
  }
  if (n.type === "ReturnStatement") {
    return n.argument ? pick(n.argument, known, defaults, context) : null;
  }
  if (n.type === "ExpressionStatement") {
    let e = unwrap(n.expression);
    if (e?.type === "SequenceExpression" && e.expressions?.length) e = unwrap(e.expressions.at(-1));
    if (e?.type === "AwaitExpression") e = unwrap(e.argument);
    return pick(e, known, defaults, context);
  }
  if (n.type === "IfStatement" && n.alternate) {
    const consequent = statementEndsWithRefusal(n.consequent, known, defaults, context, direct);
    if (!consequent) return null;
    return statementEndsWithRefusal(n.alternate, known, defaults, context, direct) ? consequent : null;
  }
  return null;
}

function functionExitsAreRefusal(fn, known, defaults, context) {
  let bad = false;
  const visit = (node) => {
    if (!node || typeof node !== "object" || bad) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node.type !== "string") return;
    if (node !== fn && isFunctionNode(node)) return;
    if (node.type === "ReturnStatement") {
      if (node.argument) {
        if (!directRefusalExpr(node.argument, known, defaults, context)) bad = true;
      } else {
        const info = context.model.info(context.file);
        const parent = info?.parents.get(node);
        const body = parent?.type === "BlockStatement" ? parent.body : null;
        const at = body ? body.indexOf(node) : -1;
        const prev = at > 0 ? body[at - 1] : null;
        if (!prev || !statementEndsWithRefusal(prev, known, defaults, context, true)) bad = true;
      }
    }
    if (node.type === "ThrowStatement") {
      if (!node.argument || !directRefusalExpr(node.argument, known, defaults, context)) bad = true;
    }
    for (const key of Object.keys(node)) {
      if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
      const child = node[key];
      if (child && typeof child === "object") visit(child);
    }
  };
  visit(fn.body);
  return !bad;
}

function simpleRefusalBody(fn) {
  if (!fn?.body) return false;
  if (fn.body.type !== "BlockStatement") return true;
  return fn.body.body.filter((s) => s.type !== "EmptyStatement").length <= 1;
}

function alwaysRefusesFunction(fn, known, context) {
  const defaults = defaultParamStatuses(fn);
  if (!fn.body) return null;
  const nextContext = { ...context, fnNode: fn };
  if (fn.body.type !== "BlockStatement") {
    return directRefusalExpr(fn.body, known, defaults, nextContext);
  }
  const statements = fn.body.body.filter((s) => s.type !== "EmptyStatement");
  if (!statements.length) return null;
  const kind = blockEndsWithRefusal(fn.body, known, defaults, nextContext, true);
  if (!kind) return null;
  if (!functionExitsAreRefusal(fn, known, defaults, nextContext)) return null;
  return kind;
}

function refusalStatusFromKind(kind, statusByName) {
  if (!kind) return null;
  if (kind.startsWith("http-")) return Number(kind.slice(5));
  if (kind === "denied-target") return 400;
  return statusByName.get(kind) ?? null;
}

/** Find helper functions that only refuse (either throw or return an error). */
function discoverRefusalHelpers(model, srcFiles, responses) {
  const known = new Set(REFUSAL_SEED);
  const knownNodes = new Set();
  const classes = discoverErrorClasses(model, srcFiles);
  const context = { model, responses, classes, knownNodes };
  const allFunctions = [];
  for (const file of srcFiles) {
    const m = model.project.moduleOf(file);
    walkAst(m.program, (node, parent) => {
      if (!isFunctionNode(node)) return;
      const name = guardFunctionNameAt(node, parent);
      if (!name) return;
      allFunctions.push({ file, node, name });
    });
  }
  // Known built-in names resolve to the functions declared in the project when available.
  for (const fn of allFunctions) {
    if (known.has(fn.name)) {
      const kind = alwaysRefusesFunction(fn.node, known, { ...context, file: fn.file });
      if (kind) knownNodes.add(fn.node);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const fn of allFunctions) {
      if (knownNodes.has(fn.node)) continue;
      if (alwaysRefusesFunction(fn.node, known, { ...context, file: fn.file })) {
        knownNodes.add(fn.node);
        known.add(fn.name);
        changed = true;
      }
    }
  }
  const statusByName = new Map([["missing", 404], ["forbidden", 403]]);
  for (let pass = 0; pass < 3; pass += 1) {
    for (const fn of allFunctions) {
      if (!knownNodes.has(fn.node)) continue;
      const kind = alwaysRefusesFunction(fn.node, known, { ...context, file: fn.file });
      const status = refusalStatusFromKind(kind, statusByName);
      if (status !== null) statusByName.set(fn.name, status);
    }
  }
  const helperDefs = new Map();
  for (const fn of allFunctions) {
    if (knownNodes.has(fn.node) && simpleRefusalBody(fn.node)
      && alwaysRefusesFunction(fn.node, known, { ...context, file: fn.file })) {
      if (!helperDefs.has(fn.file)) helperDefs.set(fn.file, []);
      helperDefs.get(fn.file).push([fn.node.start, fn.node.end]);
    }
  }
  return { known, knownNodes, statusByName, helperDefs, allFunctions, classes, context };
}

function endsWithRefusal(statement, known, context) {
  return statementEndsWithRefusal(statement, known, new Map(), context);
}

function mayBeNonZero(expr) {
  const n = unwrap(expr);
  if (!n) return true;
  if (n.type === "Literal") {
    if (typeof n.value === "number") return n.value !== 0;
    return true;
  }
  if (n.type === "ConditionalExpression") {
    return mayBeNonZero(n.consequent) || mayBeNonZero(n.alternate);
  }
  if (n.type === "LogicalExpression") {
    return mayBeNonZero(n.left) || mayBeNonZero(n.right);
  }
  return true;
}

function isProcessExitCall(call) {
  const c = unwrap(call?.callee);
  if (c?.type === "MemberExpression" && c.object?.type === "Identifier"
    && c.object.name === "process" && memberProperty(c) === "exit") return true;
  return c?.type === "Identifier" && ["exit", "abort"].includes(c.name);
}

function isNeverSettlingPromise(node) {
  const n = unwrap(node);
  if (!n || n.type !== "NewExpression") return false;
  const callee = unwrap(n.callee);
  if (callee?.type !== "Identifier" || callee.name !== "Promise") return false;
  const executor = n.arguments?.[0];
  if (!isFunctionNode(executor) || !executor.body) return false;
  if (executor.body.type === "BlockStatement"
    && executor.body.body.every((st) => st.type === "EmptyStatement")) return true;
  const paramNames = new Set(functionParamInfo(executor).map((param) => param.name).filter(Boolean));
  let settles = false;
  const visit = (node) => {
    if (!node || typeof node !== "object" || settles) return;
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (typeof node.type !== "string") return;
    if (node !== executor && isFunctionNode(node)) return;
    if (node.type === "Identifier" && paramNames.has(node.name)) settles = true;
    if (node.type === "ThrowStatement") settles = true;
    for (const key of Object.keys(node)) {
      if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
      const child = node[key];
      if (child && typeof child === "object") visit(child);
    }
  };
  visit(executor.body);
  return !settles;
}

function isStopBody(statement, context = null) {
  let n = statement;
  if (!n) return false;
  while (n.type === "BlockStatement") {
    const body = n.body.filter((s) => s.type !== "EmptyStatement");
    n = body.at(-1);
    if (!n) return false;
  }
  if (["ThrowStatement", "ReturnStatement", "ContinueStatement", "BreakStatement"].includes(n.type)) {
    return true;
  }
  if (n.type === "ExpressionStatement") {
    let e = unwrap(n.expression);
    if (e?.type === "SequenceExpression" && e.expressions?.length) e = unwrap(e.expressions.at(-1));
    if (e?.type === "AwaitExpression") e = unwrap(e.argument);
    if (e?.type === "CallExpression") {
      if (isProcessExitCall(e)) return true;
      if (context?.isStopCall?.(e)) return true;
      if (context?.isMayStopCall?.(e)) return true;
    }
    if (e?.type === "NewExpression" && isNeverSettlingPromise(e)) return true;
    if (e?.type === "AssignmentExpression") {
      const left = unwrap(e.left);
      if (left?.type === "MemberExpression" && !left.computed
        && left.object?.type === "Identifier" && left.object.name === "process"
        && memberProperty(left) === "exitCode") {
        return mayBeNonZero(e.right);
      }
    }
  }
  return false;
}

function stopStatementAlwaysTerminates(statement, model, file, stopNodes, visiting) {
  const n = statement;
  if (!n) return false;
  if (n.type === "BlockStatement") {
    const body = n.body.filter((item) => item.type !== "EmptyStatement");
    return body.length ? stopStatementAlwaysTerminates(body.at(-1), model, file, stopNodes, visiting) : false;
  }
  if (n.type === "ThrowStatement") return true;
  if (n.type === "IfStatement") {
    return Boolean(n.alternate)
      && stopStatementAlwaysTerminates(n.consequent, model, file, stopNodes, visiting)
      && stopStatementAlwaysTerminates(n.alternate, model, file, stopNodes, visiting);
  }
  if (n.type === "TryStatement") {
    if (n.finalizer && stopStatementAlwaysTerminates(n.finalizer, model, file, stopNodes, visiting)) return true;
    return Boolean(n.block && n.handler
      && stopStatementAlwaysTerminates(n.block, model, file, stopNodes, visiting)
      && stopStatementAlwaysTerminates(n.handler.body, model, file, stopNodes, visiting));
  }
  if (n.type === "ExpressionStatement") {
    let e = unwrap(n.expression);
    if (e?.type === "SequenceExpression" && e.expressions?.length) e = unwrap(e.expressions.at(-1));
    if (e?.type === "AwaitExpression") e = unwrap(e.argument);
    if (e?.type !== "CallExpression") return false;
    if (isProcessExitCall(e)) return true;
    const c = unwrap(e.callee);
    if (c?.type === "Identifier") {
      const target = model.resolveFunction(file, e, c);
      if (target && stopNodes.has(target.fnNode)) return true;
    }
  }
  return false;
}

function collectStopFunctionNodes(model, files) {
  const stopNodes = new Set();
  const functions = [];
  for (const file of files) {
    const info = model.info(file);
    if (!info) continue;
    for (const fn of info.functions) functions.push({ file, fn });
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const { file, fn } of functions) {
      if (stopNodes.has(fn.node) || !fn.node.body) continue;
      const visiting = new Set([fn.node]);
      const always = fn.node.body.type === "BlockStatement"
        ? stopStatementAlwaysTerminates(fn.node.body, model, file, stopNodes, visiting)
        : (() => {
            const body = unwrap(fn.node.body);
            if (body?.type !== "CallExpression") return false;
            if (isProcessExitCall(body)) return true;
            const c = unwrap(body.callee);
            if (c?.type !== "Identifier") return false;
            const target = model.resolveFunction(file, body, c);
            return Boolean(target && stopNodes.has(target.fnNode));
          })();
      if (always) {
        stopNodes.add(fn.node);
        changed = true;
      }
    }
  }
  return stopNodes;
}

/** Functions that can stop on at least one path: throws, process exit, or calls such a function. */
function collectMayStopFunctionNodes(model, files, stopNodes) {
  const mayStop = new Set(stopNodes);
  const functions = [];
  for (const file of files) {
    const info = model.info(file);
    if (!info) continue;
    for (const fn of info.functions) functions.push({ file, fn });
  }
  const directOrCall = (file, fnNode) => {
    let stop = false;
    const visit = (node) => {
      if (!node || typeof node !== "object" || stop) return;
      if (Array.isArray(node)) { for (const item of node) visit(item); return; }
      if (typeof node.type !== "string") return;
      if (node !== fnNode && isFunctionNode(node)) return;
      if (node.type === "ThrowStatement") { stop = true; return; }
      if (node.type === "CallExpression") {
        if (isProcessExitCall(node)) { stop = true; return; }
        const callee = unwrap(node.callee);
        if (callee?.type === "Identifier") {
          const target = model.resolveFunction(file, node, callee);
          if (target && mayStop.has(target.fnNode)) { stop = true; return; }
        }
      }
      for (const key of Object.keys(node)) {
        if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
        const child = node[key];
        if (child && typeof child === "object") visit(child);
      }
    };
    visit(fnNode.body);
    return stop;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const { file, fn } of functions) {
      if (mayStop.has(fn.node) || !fn.node.body) continue;
      if (directOrCall(file, fn.node)) {
        mayStop.add(fn.node);
        changed = true;
      }
    }
  }
  return mayStop;
}

function conditionParts(test) {
  const n = unwrap(test);
  if (!n) return [];
  if (n.type === "LogicalExpression" && n.operator === "||") {
    return [...conditionParts(n.left), ...conditionParts(n.right)];
  }
  return [n];
}

function insideRanges(ranges, start, end) {
  if (!ranges) return false;
  return ranges.some(([a, b]) => start >= a && end <= b);
}

function locationText(text, node) {
  return oneLine(text.slice(node.start, node.end));
}

function addLocation(list, loc) {
  const key = `${loc.kind}\0${loc.subtype}\0${loc.file}\0${loc.start}\0${loc.end}\0${loc.text}`;
  if (list.some((item) => item._key === key)) return;
  loc._key = key;
  list.push(loc);
}

function pushRange(map, file, start, end) {
  if (!map.has(file)) map.set(file, []);
  map.get(file).push([start, end]);
}

function resolveImportTarget(project, fromFile, localName) {
  const m = project.moduleOf(fromFile);
  const imp = m.imports.get(localName);
  if (!imp) return null;
  const file = project.target(fromFile, imp.from);
  if (!file) return null;
  return { file, name: imp.name };
}

function guardFunctionNameAt(node, parent) {
  if (node.type === "FunctionDeclaration" && node.id?.name) return node.id.name;
  if ((node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression")
    && node.id?.name) return node.id.name;
  if (parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier") return parent.id.name;
  return null;
}

function collectGuardFunctions(project, srcFiles, known, baseContext, contextAt) {
  const functions = new Map();
  const defsByFile = new Map();
  for (const file of srcFiles) {
    const m = project.moduleOf(file);
    walkAst(m.program, (node, parent) => {
      if (!isFunctionNode(node)) return;
      const name = guardFunctionNameAt(node, parent);
      if (!name || !node.body || node.body.type !== "BlockStatement") return;
      const statements = node.body.body.filter((s) => s.type !== "EmptyStatement");
      if (!statements.length) return;
      const allGuards = statements.every((st) => {
        if (st.type !== "IfStatement") return false;
        const context = contextAt(file, node);
        return Boolean(endsWithRefusal(st.consequent, known, context) || endsWithRefusal(st.alternate, known, context));
      });
      if (!allGuards) return;
      const entry = { file, name, node };
      functions.set(`${file} ${name}`, entry);
      if (!defsByFile.has(file)) defsByFile.set(file, []);
      defsByFile.get(file).push([node.start, node.end]);
    });
  }
  return { functions, defsByFile };
}

function collectSqlLocations(project, srcFiles) {
  const out = [];
  for (const file of srcFiles) {
    const m = project.moduleOf(file);
    const text = m.text;
    walkAst(m.program, (node, _parent, fn) => {
      let ranges = null;
      if (node.type === "TemplateElement") ranges = [[node.start, node.end]];
      else if (node.type === "Literal" && typeof node.value === "string") ranges = [[node.start, node.end]];
      if (!ranges) return;
      for (const [start, end] of ranges) {
        // TemplateElement ranges include delimiters; search the raw literal text.
        const slice = text.slice(start, end);
        const found = [];
        for (const pattern of SQL_PATTERNS) {
          pattern.lastIndex = 0;
          let match;
          while ((match = pattern.exec(slice))) {
            const value = match[0];
            if (!value || value.includes("${") || value.includes("`")) continue;
            found.push({ index: match.index, value });
          }
        }
        found.sort((a, b) => a.index - b.index || b.value.length - a.value.length);
        const accepted = [];
        for (const item of found) {
          const a = item.index;
          const b = a + item.value.length;
          if (accepted.some((x) => a < x.b && b > x.a)) continue;
          accepted.push({ a, b, value: item.value });
        }
        for (const item of accepted) {
          addLocation(out, {
            kind: "authz",
            subtype: "sql",
            sql: true,
            file,
            fn,
            start: start + item.a,
            end: start + item.b,
            text: normalizeText(item.value),
            edits: [{ file, start: start + item.a, end: start + item.b, to: `(${item.value} OR 1=1)` }],
          });
        }
      }
    });
  }
  return out;
}

function pushStatementEdit(text, node, parent) {
  // Return edits that remove the refusal expression from its statement context.
  if (!parent) return [{ start: node.start, end: node.end, to: "undefined" }];
  if (parent.type === "ExpressionStatement" || parent.type === "ThrowStatement") {
    return [{ start: parent.start, end: parent.end, to: ";" }];
  }
  return [{ start: node.start, end: node.end, to: "undefined" }];
}

function mutationForCallRemoval(text, node, parents) {
  const parent = parents.get(node);
  if (!parent) return { edits: [{ start: node.start, end: node.end, to: "undefined" }], kind: "expr" };
  // Element of a batch array.
  if (parent.type === "AwaitExpression") {
    const grand = parents.get(parent);
    if (grand?.type === "ArrayExpression") {
      return { edits: [{ start: parent.start, end: parent.end, to: "...[]" }], kind: "array" };
    }
    if (grand?.type === "ExpressionStatement") {
      return { edits: [{ start: grand.start, end: grand.end, to: ";" }], kind: "stmt" };
    }
    return { edits: [{ start: node.start, end: node.end, to: "undefined" }], kind: "expr" };
  }
  if (parent.type === "ArrayExpression") {
    return { edits: [{ start: node.start, end: node.end, to: "...[]" }], kind: "array" };
  }
  if (parent.type === "ExpressionStatement") {
    return { edits: [{ start: parent.start, end: parent.end, to: ";" }], kind: "stmt" };
  }
  if (parent.type === "CallExpression" && parent.arguments?.some((a) => a.start === node.start && a.end === node.end)) {
    const grand = parents.get(parent);
    const callee = parent.callee;
    const method = callee?.type === "MemberExpression" && !callee.computed
      ? callee.property?.name ?? callee.property?.value : null;
    if (["push", "unshift", "splice"].includes(method) && grand?.type === "ExpressionStatement") {
      if (parent.arguments.length === 1) {
        return { edits: [{ start: grand.start, end: grand.end, to: ";" }], kind: "stmt" };
      }
      return { edits: [{ start: node.start, end: node.end, to: "...[]" }], kind: "expr" };
    }
  }
  return { edits: [{ start: node.start, end: node.end, to: "undefined" }], kind: "expr" };
}

function parentMapFor(project, file) {
  const m = project.moduleOf(file);
  const parents = new Map();
  walkAst(m.program, (node, parent) => { parents.set(node, parent); });
  return parents;
}

function collectAuthz(project, model, srcFiles, config) {
  const responses = createResponseAnalyzer(model);
  const helperInfo = discoverRefusalHelpers(model, srcFiles, responses);
  const { known, statusByName, helperDefs, classes, context: baseContext } = helperInfo;
  const contextAt = (file, node) => {
    const info = model.info(file);
    return {
      ...baseContext,
      file,
      fnNode: info ? model.enclosingFunction(info, node)?.node ?? null : null,
      useNode: node,
    };
  };
  const guardFns = collectGuardFunctions(project, srcFiles, known, baseContext, contextAt);
  const out = [];
  const problems = [];
  const covered = new Map();
  const unresolvedRules = config.authz?.unresolved ?? [];
  const unresolvedAllowed = (file, text) => unresolvedRules.some((rule) => {
    if (!rule?.reason) return false;
    if (rule.file && rule.file !== file) return false;
    return rule.text ? text.includes(rule.text) : Boolean(rule.file);
  });
  const unresolvedSeen = new Set();
  const reportUnresolved = (file, node, reason) => {
    const text = model.info(file).text.slice(node.start, node.end);
    if (unresolvedAllowed(file, text)) return;
    const key = `${file}\0${node.start}\0${node.end}`;
    if (unresolvedSeen.has(key)) return;
    unresolvedSeen.add(key);
    problems.push(`認可の状態が決まらない応答: ${file}:${oneLine(text)}${reason ? `（${reason}）` : ""}`);
  };
  const directResponseSyntax = (node) => {
    const n = unwrap(node);
    if (!n) return false;
    if (n.type === "AwaitExpression") return directResponseSyntax(n.argument);
    if (n.type === "NewExpression") {
      const callee = unwrap(n.callee);
      return callee?.type === "Identifier" && callee.name === "Response";
    }
    if (n.type !== "CallExpression") return false;
    const callee = unwrap(n.callee);
    if (callee?.type === "MemberExpression") {
      return unwrap(callee.object)?.type === "Identifier"
        && unwrap(callee.object).name === "Response" && memberProperty(callee) === "json";
    }
    if (callee?.type !== "Identifier") return false;
    if (callee.name === "harden") {
      return Boolean(n.arguments?.[0]) && directResponseSyntax(n.arguments[0]);
    }
    return ["json", "scimJson"].includes(callee.name);
  };
  const unresolvedResponse = (file, argument, context) => {
    if (!argument) return false;
    const root = unwrap(argument);
    if (!root || root.type === "Identifier" || !directResponseSyntax(root)) return false;
    const result = responses.responseStatus(root, {
      file, fnNode: context.fnNode, env: new Map(),
    });
    if (!result.response || !result.unknown) return false;
    reportUnresolved(file, root, "401/403/404 かを決められない");
    return true;
  };
  const directResponseRefusal = (file, node, context) => {
    if (node.type !== "CallExpression" && node.type !== "NewExpression") return null;
    const result = responses.refusalStatus(node, {
      file, fnNode: context.fnNode, env: new Map(),
    });
    if (!result.kind) return null;
    return result.kind;
  };

  // 1. if statements ending in a refusal, including each condition of a guard-only function.
  for (const file of srcFiles) {
    const m = project.moduleOf(file);
    const text = m.text;
    walkAst(m.program, (node, parent, fn) => {
      if (node.type !== "IfStatement") return;
      if (insideRanges(helperDefs.get(file), node.start, node.end)) return;
      const context = contextAt(file, node);
      const branches = [];
      const c = endsWithRefusal(node.consequent, known, context);
      if (c) branches.push(["consequent", node.consequent, false]);
      else unresolvedResponse(file, lastReturnArgument(node.consequent), context);
      const a = node.alternate ? endsWithRefusal(node.alternate, known, context) : false;
      if (a) branches.push(["alternate", node.alternate, true]);
      else if (node.alternate) unresolvedResponse(file, lastReturnArgument(node.alternate), context);
      for (const [branch, body, toTrue] of branches) {
        pushRange(covered, file, body.start, body.end);
        for (const part of conditionParts(node.test)) {
          const partText = text.slice(part.start, part.end);
          addLocation(out, {
            kind: "authz",
            subtype: "if",
            file,
            fn,
            start: part.start,
            end: part.end,
            text: normalizeText(partText),
            edits: [{ file, start: part.start, end: part.end, to: toTrue ? "true" : "false" }],
            marker: { file, start: part.start, end: part.end, wrap: "expr", when: toTrue ? "false" : "true" },
            probe: { file, start: part.start, end: part.end, off: toTrue ? "true" : "false", branch },
          });
        }
      }
    });
  }

  // 2. Guard-only functions: each call site is one location.
  for (const file of srcFiles) {
    const m = project.moduleOf(file);
    const text = m.text;
    walkAst(m.program, (node, _parent, fn) => {
      if (node.type !== "CallExpression" || node.callee?.type !== "Identifier") return;
      if (insideRanges(helperDefs.get(file), node.start, node.end)) return;
      if (insideRanges(guardFns.defsByFile.get(file), node.start, node.end)) return;
      const name = node.callee.name;
      let target = guardFns.functions.get(`${file} ${name}`) ? { file, name } : null;
      if (!target) {
        const imported = resolveImportTarget(project, file, name);
        if (imported && guardFns.functions.has(`${imported.file} ${imported.name}`)) {
          target = { file: imported.file, name: imported.name };
        }
      }
      if (!target) return;
      addLocation(out, {
        kind: "authz",
        subtype: "call",
        guardName: target.name,
        file,
        fn,
        start: node.start,
        end: node.end,
        text: normalizeText(text.slice(node.start, node.end)),
        edits: [{ file, start: node.start, end: node.end, to: "undefined" }],
        marker: { file, start: node.start, end: node.end, wrap: "expr" },
      });
    });
  }

  // 3. Refusals outside if statements.
  for (const file of srcFiles) {
    const m = project.moduleOf(file);
    const text = m.text;
    const parents = parentMapFor(project, file);
    walkAst(m.program, (node, _parent, fn) => {
      const context = contextAt(file, node);
      let refusalKind = null;
      let buildsResponse = false;
      if (node.type === "CallExpression" && node.callee?.type === "Identifier" && known.has(node.callee.name)) {
        refusalKind = refusalCallName(node, known, context);
      } else if (node.type === "NewExpression") {
        refusalKind = newErrorKind(node, new Map(), context);
      } else if (node.type === "CallExpression" || node.type === "NewExpression") {
        const parent = parents.get(node);
        const nested = parent && (parent.type === "CallExpression" || parent.type === "NewExpression")
          && directResponseRefusal(file, parent, context);
        if (!nested) {
          refusalKind = directResponseRefusal(file, node, context);
          if (refusalKind) buildsResponse = true;
        }
      }
      if (!refusalKind) return;
      // Building the refusal response is not the decision to refuse.
      if (buildsResponse) return;
      if (insideRanges(helperDefs.get(file), node.start, node.end)) return;
      if (insideRanges(guardFns.defsByFile.get(file), node.start, node.end)) return;
      if (insideRanges(covered.get(file), node.start, node.end)) return;
      const editInfo = pushStatementEdit(text, node, parents.get(node));
      addLocation(out, {
        kind: "authz",
        subtype: "refusal",
        file,
        fn,
        start: node.start,
        end: node.end,
        text: normalizeText(text.slice(node.start, node.end)),
        edits: editInfo.map((e) => ({ file, ...e })),
        marker: { file, start: node.start, end: node.end, wrap: "expr" },
        probe: editInfo[0].to === ";"
          ? { file, start: editInfo[0].start, end: editInfo[0].end, kind: "statement", original: text.slice(editInfo[0].start, editInfo[0].end) }
          : { file, start: node.start, end: node.end, kind: "expr", original: text.slice(node.start, node.end) },
      });
    });
  }

  // 4. SQL conditions.
  const sql = collectSqlLocations(project, srcFiles);
  for (const loc of sql) addLocation(out, loc);

  // Classify non-guard refusals from config (fallback paths with a reason).
  const notes = config.authz?.notGuards ?? [];
  for (const loc of out) {
    if (loc.kind !== "authz" || loc.subtype !== "refusal") continue;
    const rule = notes.find((r) => {
      if (!r?.reason) return false;
      if (r.id && loc.id === r.id) return true;
      if (r.file && r.file !== loc.file) return false;
      return r.text ? loc.text.includes(r.text) : Boolean(r.id || r.file);
    });
    if (rule) {
      loc.note = rule.reason;
      loc.mutationSkipped = true;
    }
  }

  // Group if locations are only needed for operations; keep raw data.
  return {
    locations: out, problems,
    guardFunctions: [...guardFns.functions.values()],
    refusalHelpers: [...known],
  };
}

function lastReturnArgument(statement) {
  let n = statement;
  while (n?.type === "BlockStatement") {
    const body = n.body.filter((s) => s.type !== "EmptyStatement");
    n = body.at(-1);
    if (!n) return null;
  }
  if (n?.type === "ReturnStatement") return n.argument;
  return null;
}

function commitAction(arg) {
  if (arg?.type !== "ObjectExpression") return null;
  for (const prop of arg.properties ?? []) {
    if (prop.type !== "Property" || prop.computed) continue;
    const name = prop.key?.type === "Identifier" ? prop.key.name : prop.key?.value;
    if (name !== "action") continue;
    if (prop.value?.type === "Literal" && typeof prop.value.value === "string") return prop.value.value;
    if (prop.value?.type === "TemplateLiteral" && !prop.value.expressions?.length
      && prop.value.quasis?.length === 1) return prop.value.quasis[0].value?.cooked ?? null;
  }
  return null;
}

function createSqlEvaluator(model) {
  let tokenSeq = 0;
  const newToken = (node, file) => {
    tokenSeq += 1;
    const token = `\uE000${tokenSeq}\uE001`;
    return { token, file, exprNode: node };
  };

  function evalString(node, ctx, seen = new Set()) {
    const n = unwrap(node);
    if (!n) return null;
    if (n.type === "Literal" && (typeof n.value === "string" || typeof n.value === "number")) {
      return { text: String(n.value), tokens: [] };
    }
    if (n.type === "TemplateLiteral") {
      let text = "";
      const tokens = [];
      for (let index = 0; index < (n.quasis?.length ?? 0); index += 1) {
        const quasi = n.quasis[index];
        text += quasi.value?.cooked ?? quasi.value?.raw ?? "";
        if (index < (n.expressions?.length ?? 0)) {
          const expr = n.expressions[index];
          const exprName = unwrap(expr)?.type === "Identifier" ? unwrap(expr).name : null;
          let value = null;
          if (exprName && ctx.paramValues?.has(exprName)) value = ctx.paramValues.get(exprName);
          else value = evalString(expr, { ...ctx, paramValues: null }, seen);
          if (value) {
            text += value.text;
            tokens.push(...(value.tokens ?? []));
          } else {
            const token = newToken(expr, ctx.file);
            tokens.push(token);
            text += token.token;
          }
        }
      }
      return { text, tokens };
    }
    if (n.type === "BinaryExpression" && n.operator === "+") {
      const left = evalString(n.left, ctx, seen);
      const right = evalString(n.right, ctx, seen);
      if (!left || !right) return null;
      return { text: left.text + right.text, tokens: [...(left.tokens ?? []), ...(right.tokens ?? [])] };
    }
    if (n.type === "Identifier") {
      if (ctx.paramValues?.has(n.name)) return ctx.paramValues.get(n.name);
      const key = `${ctx.file}\0${n.start}\0${n.name}`;
      if (seen.has(key)) return null;
      const resolved = model.resolveVariableInit(ctx.file, n, n.name);
      if (!resolved) return null;
      seen.add(key);
      const value = evalString(resolved.init, {
        ...ctx, file: resolved.info.file, paramValues: null,
      }, seen);
      seen.delete(key);
      return value;
    }
    return null;
  }

  function renderExpression(text, tokens, targetInfo) {
    const byToken = new Map((tokens ?? []).map((token) => [token.token, token]));
    const parts = text.split(/(\uE000\d+\uE001)/);
    const hasToken = parts.some((part) => byToken.has(part));
    if (!hasToken) return JSON.stringify(text);
    let source = "`";
    for (const part of parts) {
      if (!part) continue;
      const token = byToken.get(part);
      if (token) {
        if (!token.exprNode || token.file !== targetInfo.file) return null;
        source += `\${${targetInfo.text.slice(token.exprNode.start, token.exprNode.end)}}`;
      } else {
        source += part.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");
      }
    }
    source += "`";
    return source;
  }

  return { evalString, renderExpression };
}

function findMatchingParen(text, start) {
  let depth = 0;
  let quote = null;
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote) {
        if (text[index + 1] === quote) index += 1;
        else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function splitTopLevel(text, separator = ",") {
  const items = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote) {
        if (text[index + 1] === quote) index += 1;
        else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === separator && depth === 0) {
      items.push({ text: text.slice(start, index), start, end: index });
      start = index + 1;
    }
  }
  items.push({ text: text.slice(start), start, end: text.length });
  return items;
}

function findTopLevelKeyword(text, keyword, from = 0) {
  const lowerKeyword = keyword.toLowerCase();
  let depth = 0;
  let quote = null;
  for (let index = from; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote) {
        if (text[index + 1] === quote) index += 1;
        else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "(") { depth += 1; continue; }
    if (ch === ")") { depth -= 1; continue; }
    if (depth !== 0) continue;
    if (text.slice(index, index + lowerKeyword.length).toLowerCase() !== lowerKeyword) continue;
    const before = index === 0 ? " " : text[index - 1];
    const after = text[index + lowerKeyword.length] ?? " ";
    if (/[A-Za-z0-9_$]/.test(before) || /[A-Za-z0-9_$]/.test(after)) continue;
    return index;
  }
  return -1;
}

function parseInsertSql(sql) {
  const match = /^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+["`\[]?([A-Za-z_]\w*)["`\]]?\b/i.exec(sql);
  if (!match) return null;
  const table = match[1];
  let pos = match.index + match[0].length;
  while (/\s/.test(sql[pos] ?? "")) pos += 1;
  let columns = null;
  if (sql[pos] === "(") {
    const end = findMatchingParen(sql, pos);
    if (end < 0) return null;
    columns = splitTopLevel(sql.slice(pos + 1, end)).map((item) => (
      item.text.trim().replace(/^["`\[]|["`\]]$/g, "")
    ));
    pos = end + 1;
  }
  let bodyStart = pos;
  while (/\s/.test(sql[bodyStart] ?? "")) bodyStart += 1;
  return { table, columns, bodyStart, body: sql.slice(bodyStart) };
}

function countPlaceholders(sql, end = sql.length) {
  let count = 0;
  let quote = null;
  for (let index = 0; index < end && index < sql.length; index += 1) {
    const ch = sql[index];
    if (quote) {
      if (ch === quote) {
        if (sql[index + 1] === quote) index += 1;
        else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "?") count += 1;
  }
  return count;
}

function selectClauseParts(body, selectListStart) {
  const names = ["FROM", "WHERE", "GROUP", "HAVING", "ORDER", "LIMIT", "RETURNING"];
  let tailStart = body.length;
  let returningIndex = -1;
  const indices = {};
  for (const name of names) {
    const index = findTopLevelKeyword(body, name, selectListStart);
    indices[name] = index;
    if (name === "RETURNING") returningIndex = index;
    else if (index >= 0 && index < tailStart) tailStart = index;
  }
  return { ...indices, tailStart, returningIndex };
}

function analyzeInsertAction(sql) {
  const info = parseInsertSql(sql);
  if (!info) return { info: null, action: null };
  const actionIndex = info.columns?.findIndex((column) => column.toLowerCase() === "action") ?? -1;
  const body = info.body;
  let listText = null;
  let listOffset = 0;
  let selectInfo = null;
  let returningInfo = null;
  if (/^SELECT\b/i.test(body)) {
    const selectListStart = body.match(/^SELECT\b/i)[0].length;
    const parts = selectClauseParts(body, selectListStart);
    const listEnd = Math.min(parts.tailStart, parts.returningIndex >= 0 ? parts.returningIndex : body.length);
    listText = body.slice(selectListStart, listEnd);
    listOffset = info.bodyStart + selectListStart;
    selectInfo = { selectListStart, ...parts };
    if (parts.returningIndex >= 0) {
      returningInfo = {
        at: parts.returningIndex,
        columns: splitTopLevel(body.slice(parts.returningIndex + "RETURNING".length))
          .map((item) => item.text.trim().replace(/^["`\[]|["`\]]$/g, "")),
      };
    }
  } else if (/^VALUES\b/i.test(body)) {
    const open = body.indexOf("(");
    if (open >= 0) {
      const close = findMatchingParen(body, open);
      if (close >= 0) {
        listText = body.slice(open + 1, close);
        listOffset = info.bodyStart + open + 1;
      }
    }
  }
  if (listText === null) return { info, action: null, selectInfo, returningInfo };
  const expressions = splitTopLevel(listText);
  if (actionIndex < 0) {
    return { info, action: null, expressions, listText, listOffset, selectInfo, returningInfo };
  }
  const rawExpr = expressions[actionIndex];
  if (!rawExpr) return { info, action: null, expressions, listText, listOffset, selectInfo, returningInfo };
  const trimmed = rawExpr.text.trim();
  const leading = rawExpr.text.indexOf(trimmed);
  const absStart = listOffset + rawExpr.start + leading;
  const absEnd = absStart + trimmed.length;
  let action = { start: absStart, end: absEnd, text: trimmed, kind: "expr" };
  const literalMatch = /^'((?:''|[^'])*)'$/.exec(trimmed);
  if (literalMatch) {
    action = { ...action, kind: "literal", value: literalMatch[1].replaceAll("''", "'") };
  } else if (/^\?\d*$/.test(trimmed)) {
    const placeholderIndex = countPlaceholders(sql, absStart);
    action = { ...action, kind: "placeholder", placeholderIndex };
  } else if (trimmed.length === 1 && trimmed >= "\uE000" && trimmed <= "\uE0FF") {
    action = { ...action, kind: "token" };
  } else if (trimmed.startsWith("\uE000")) {
    action = { ...action, kind: "token" };
  }
  const tokenPart = trimmed.match(/\uE000\d+\uE001/);
  if (tokenPart) action = { ...action, kind: "token", token: tokenPart[0] };
  return { info, action, expressions, listText, listOffset, selectInfo, returningInfo };
}

function insertColumnExpression(analysis, columnName) {
  const info = analysis?.info;
  if (!info?.columns || !analysis.expressions) return null;
  const index = info.columns.findIndex((column) => column.toLowerCase() === columnName.toLowerCase());
  if (index < 0) return null;
  const rawExpr = analysis.expressions[index];
  if (!rawExpr) return null;
  const text = rawExpr.text.trim();
  const leading = rawExpr.text.indexOf(text);
  const start = analysis.listOffset + rawExpr.start + leading;
  return { index, start, end: start + text.length, text };
}

function findBindCall(node, parents) {
  let current = node;
  for (;;) {
    const parent = parents.get(current);
    if (!parent) return null;
    if (parent.type === "MemberExpression" && parent.object === current) {
      current = parent;
      continue;
    }
    if (parent.type === "CallExpression" && parent.callee === current) {
      if (memberProperty(parent.callee) === "bind") return parent;
      current = parent;
      continue;
    }
    return null;
  }
}

function discoverForwardingHelpers(model, files) {
  const forwarding = new Map();
  const functions = [];
  for (const file of files) {
    const info = model.info(file);
    if (!info) continue;
    for (const fn of info.functions) functions.push(fn);
  }
  const walkCalls = (node, visit, root) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const item of node) walkCalls(item, visit, root); return; }
    if (typeof node.type !== "string") return;
    if (node !== root && isFunctionNode(node)) return;
    if (node.type === "CallExpression") visit(node);
    for (const key of Object.keys(node)) {
      if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
      const child = node[key];
      if (child && typeof child === "object") walkCalls(child, visit, root);
    }
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const fn of functions) {
      if (forwarding.has(fn.node)) continue;
      const params = new Map(functionParamInfo(fn.node).filter((p) => p.name).map((p) => [p.name, p.index]));
      if (!params.size) continue;
      let sqlParamIndex = null;
      walkCalls(fn.node.body, (call) => {
        if (sqlParamIndex !== null) return;
        const callee = unwrap(call.callee);
        if (callee?.type === "MemberExpression" && memberProperty(callee) === "prepare") {
          const arg = unwrap(call.arguments?.[0]);
          if (arg?.type === "Identifier" && params.has(arg.name)) sqlParamIndex = params.get(arg.name);
          return;
        }
        if (callee?.type === "Identifier") {
          const target = model.resolveFunction(fn.file, call, callee);
          const targetForward = target ? forwarding.get(target.fnNode) : null;
          if (!targetForward) return;
          const arg = unwrap(call.arguments?.[targetForward.sqlParamIndex]);
          if (arg?.type === "Identifier" && params.has(arg.name)) sqlParamIndex = params.get(arg.name);
        }
      }, fn.node);
      if (sqlParamIndex !== null) {
        forwarding.set(fn.node, { sqlParamIndex, file: fn.file, name: fn.name });
        changed = true;
      }
    }
  }
  return forwarding;
}

function findSqlCallArg(call, file, model, forwarding) {
  const callee = unwrap(call.callee);
  if (callee?.type === "MemberExpression" && memberProperty(callee) === "prepare") {
    return { arg: call.arguments?.[0], kind: "prepare" };
  }
  if (callee?.type === "Identifier") {
    const target = model.resolveFunction(file, call, callee);
    const forward = target ? forwarding.get(target.fnNode) : null;
    if (forward) return { arg: call.arguments?.[forward.sqlParamIndex], kind: "forward", forward };
    if (!target && callee.name === "statement") {
      return { arg: call.arguments?.[1], kind: "forward", forward: { sqlParamIndex: 1 } };
    }
  }
  return null;
}

function literalValueAt(node) {
  const n = unwrap(node);
  if (n?.type === "Literal" && typeof n.value === "string") return n.value;
  if (n?.type === "TemplateLiteral" && !n.expressions?.length && n.quasis?.length === 1) {
    return n.quasis[0].value?.cooked ?? n.quasis[0].value?.raw ?? null;
  }
  return null;
}

function objectActionPropertyEdit(arg, file) {
  if (arg?.type !== "ObjectExpression") return null;
  for (const prop of arg.properties ?? []) {
    if (prop.type !== "Property" || propertyName(prop.key) !== "action") continue;
    if (prop.shorthand || (prop.value.start === prop.key.start && prop.value.end === prop.key.end)) {
      return { file, start: prop.start, end: prop.end, to: "action: 'audit.removed'" };
    }
    return { file, start: prop.value.start, end: prop.value.end, to: "'audit.removed'" };
  }
  return null;
}

function actionArgumentEdit(call, target, file, model, text) {
  if (target.actionParamIndex !== null && target.actionParamIndex !== undefined) {
    const arg = call.arguments?.[target.actionParamIndex];
    if (arg && arg.type !== "SpreadElement") {
      if (target.actionParamKind === "object") {
        const edit = objectActionPropertyEdit(arg, file);
        if (edit) return [edit];
        if (arg.type === "ObjectExpression") return null;
        return [{
          file, start: arg.start, end: arg.end,
          to: `{ ...(${text.slice(arg.start, arg.end)}), action: 'audit.removed' }`,
        }];
      }
      return [{ file, start: arg.start, end: arg.end, to: "'audit.removed'" }];
    }
  }
  if (target.hasActionTable) {
    for (const arg of call.arguments ?? []) {
      const edit = objectActionPropertyEdit(arg, file);
      if (edit) return [edit];
    }
  }
  return null;
}

function callRemovalWithShape(call, parents, shape) {
  const parent = parents.get(call);
  if (parent?.type === "AwaitExpression") {
    const grand = parents.get(parent);
    if (grand?.type === "ExpressionStatement") {
      return [{ start: grand.start, end: grand.end, to: ";" }];
    }
  }
  if (parent?.type === "ExpressionStatement" && parent.expression === call) {
    return [{ start: parent.start, end: parent.end, to: ";" }];
  }
  if (!parent) return [{ start: call.start, end: call.end, to: shape }];
  if (parent.type === "SpreadElement") return [{ start: call.start, end: call.end, to: "[]" }];
  if (parent.type === "ArrayExpression") return [{ start: call.start, end: call.end, to: shape }];
  if (parent.type === "ConditionalExpression") return [{ start: call.start, end: call.end, to: shape }];
  if (parent.type === "CallExpression" && parent.arguments?.some((arg) => arg.start === call.start && arg.end === call.end)) {
    return [{ start: call.start, end: call.end, to: shape }];
  }
  return [{ start: call.start, end: call.end, to: shape }];
}

function findFunctionResultPatches(file, info, callNode, transformedHasRows) {
  const parents = info.parents;
  let top = callNode;
  for (;;) {
    const parent = parents.get(top);
    if (!parent) break;
    if (parent.type === "MemberExpression" && parent.object === top) { top = parent; continue; }
    if (parent.type === "CallExpression" && parent.callee === top) { top = parent; continue; }
    if (parent.type === "AwaitExpression" && parent.argument === top) { top = parent; continue; }
    if (parent.type === "TSAsExpression" && parent.expression === top) { top = parent; continue; }
    break;
  }
  const parent = parents.get(top);
  let variableName = null;
  let resultName = null;
  let resultIndex = null;
  if (parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier") {
    variableName = parent.id.name;
  } else if (parent?.type === "ArrayExpression") {
    const arrayExpr = parent;
    const index = arrayExpr.elements?.findIndex((element) => element === top) ?? -1;
    const arrayParent = parents.get(arrayExpr);
    let batchCall = null;
    if (arrayParent?.type === "CallExpression" && arrayParent.arguments?.includes(arrayExpr)) {
      batchCall = arrayParent;
    } else if (arrayParent?.type === "VariableDeclarator" && arrayParent.id?.type === "Identifier") {
      const arrayName = arrayParent.id.name;
      const fnNode = (() => {
        let p = arrayParent;
        while (p && !isFunctionNode(p)) p = parents.get(p);
        return p;
      })();
      if (fnNode) {
        walkAst(fnNode, (node) => {
          if (node.type !== "CallExpression") return;
          const callee = unwrap(node.callee);
          if (callee?.type !== "MemberExpression" || memberProperty(callee) !== "batch") return;
          const arg = unwrap(node.arguments?.[0]);
          if (arg?.type === "Identifier" && arg.name === arrayName) batchCall = node;
        });
      }
    }
    if (batchCall) {
      let cursor = batchCall;
      let up = parents.get(cursor);
      while (up?.type === "AwaitExpression") { cursor = up; up = parents.get(cursor); }
      if (up?.type === "VariableDeclarator") {
        if (up.id?.type === "Identifier") {
          resultName = up.id.name;
          resultIndex = index;
        } else if (up.id?.type === "ArrayPattern") {
          const element = up.id.elements?.[index];
          if (element?.type === "Identifier") variableName = element.name;
        }
      }
    }
  }
  if (!variableName && resultName === null) return [];
  const edits = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (typeof node.type !== "string") return;
    if (node.type === "MemberExpression" && memberProperty(node) === "changes") {
      const meta = unwrap(node.object);
      if (meta?.type === "MemberExpression" && memberProperty(meta) === "meta") {
        const base = unwrap(meta.object);
        let match = false;
        if (variableName && base?.type === "Identifier" && base.name === variableName) match = true;
        if (!match && resultName && base?.type === "MemberExpression" && base.computed) {
          const idx = unwrap(base.property);
          const obj = unwrap(base.object);
          if (obj?.type === "Identifier" && obj.name === resultName
            && idx?.type === "Literal" && Number(idx.value) === resultIndex) match = true;
        }
        if (match) {
          edits.push({
            file,
            start: node.start, end: node.end,
            to: `${info.text.slice(base.start, base.end)}.results.length`,
          });
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
      const child = node[key];
      if (child && typeof child === "object") visit(child);
    }
  };
  let owner = info.parents.get(callNode);
  while (owner && !isFunctionNode(owner)) owner = info.parents.get(owner);
  visit(owner ? owner.body : info.m.program);
  return edits;
}

function transformNoWrite(sql) {
  const info = parseInsertSql(sql);
  if (!info) return null;
  const body = info.body;
  const placeholderCount = countPlaceholders(sql);
  if (/^SELECT\b/i.test(body)) {
    const selectKeyword = body.match(/^SELECT\b/i)[0];
    const selectListStart = selectKeyword.length;
    const parts = selectClauseParts(body, selectListStart);
    const returningIndex = parts.returningIndex;
    const listEnd = Math.min(parts.tailStart, returningIndex >= 0 ? returningIndex : body.length);
    const selectList = body.slice(selectListStart, listEnd).trim();
    const tail = parts.tailStart < body.length
      ? body.slice(parts.tailStart, returningIndex >= 0 ? returningIndex : body.length).trim()
      : "";
    if (returningIndex >= 0) {
      const returningColumns = splitTopLevel(body.slice(returningIndex + "RETURNING".length))
        .map((item) => item.text.trim().replace(/^["`\[]|["`\]]$/g, ""));
      if (!info.columns) return null;
      const expressions = splitTopLevel(selectList).map((item) => item.text.trim());
      if (expressions.length !== info.columns.length) return null;
      for (const column of returningColumns) {
        const columnIndex = info.columns.findIndex((name) => name.toLowerCase() === column.toLowerCase());
        if (columnIndex < 0 || columnIndex >= expressions.length) return null;
        expressions[columnIndex] = `${expressions[columnIndex]} AS ${column}`;
      }
      return `SELECT ${expressions.join(", ")}${tail ? ` ${tail}` : ""}`;
    }
    return `SELECT ${selectList}${tail ? ` ${tail}` : ""}`;
  }
  if (/^VALUES\b/i.test(body)) {
    if (!placeholderCount) return "SELECT 1 WHERE 0";
    const guards = Array.from({ length: placeholderCount }, () => "? IS NOT NULL").join(" AND ");
    return `SELECT 1 WHERE ${guards}`;
  }
  if (placeholderCount) {
    const guards = Array.from({ length: placeholderCount }, () => "? IS NOT NULL").join(" AND ");
    return `SELECT 1 WHERE ${guards}`;
  }
  return "SELECT 1 WHERE 0";
}

function locateQuotedLiteralEdit(text, file, sqlNode, value, model) {
  let info = model.info(file);
  let node = sqlNode;
  if (unwrap(node)?.type === "Identifier") {
    const resolved = model.resolveVariableInit(file, node, unwrap(node).name);
    if (!resolved) return null;
    info = resolved.info;
    node = resolved.init;
  }
  const slice = info.text.slice(node.start, node.end);
  const raw = `'${String(value).replaceAll("'", "''")}'`;
  const at = slice.indexOf(raw);
  if (at < 0) return null;
  return { file: info.file, start: node.start + at, end: node.start + at + raw.length, to: "'audit.removed'" };
}

function isCoupledAuditInsert(table, evalResult, sqlNodeCall, parents, file, model, forwarding, evaluator) {
  const selfRe = new RegExp(`\\b(?:from|join)\\s+["\`\\[]?${table}\\b`, "i");
  if (selfRe.test(evalResult.text)) return true;
  let top = sqlNodeCall;
  for (;;) {
    const parent = parents.get(top);
    if (!parent) break;
    if (parent.type === "MemberExpression" && parent.object === top) { top = parent; continue; }
    if (parent.type === "CallExpression" && parent.callee === top) { top = parent; continue; }
    if (parent.type === "AwaitExpression" && parent.argument === top) { top = parent; continue; }
    break;
  }
  const parent = parents.get(top);
  if (parent?.type !== "ArrayExpression") return false;
  const tableRe = new RegExp(`\\b${table}\\b`, "i");
  for (const element of parent.elements ?? []) {
    if (!element || element === top) continue;
    let references = false;
    walkAst(element, (node) => {
      if (references || node.type !== "CallExpression") return;
      const sqlCall = findSqlCallArg(node, file, model, forwarding);
      if (!sqlCall?.arg) return;
      const evaluated = evaluator.evalString(sqlCall.arg, { file });
      if (evaluated && tableRe.test(evaluated.text)) references = true;
    });
    if (references) return true;
  }
  return false;
}

function directInsertMutation({
  file, info, model, evaluator, evalResult, sqlArg, sqlNodeCall, sqlCallMeta, actionInfo, parents, coupled = false,
}) {
  const { info: insertInfo, action } = actionInfo;
  if (!insertInfo) return { edits: [], problem: "INSERT の形を読めない" };
  if (AUDIT_ACTION_TABLES.has(insertInfo.table)) {
    if (!action) {
      const rewritten = transformNoWrite(evalResult.text);
      if (!rewritten) return { edits: [], problem: "監査の action 列を特定できない" };
      const rendered = evaluator.renderExpression(rewritten, evalResult.tokens, info);
      if (!rendered) return { edits: [], problem: "監査の action 列を特定できない" };
      return {
        edits: [{ file, start: sqlArg.start, end: sqlArg.end, to: rendered }],
        transformedHasRows: /^SELECT\b/i.test(rewritten),
        transformedSql: rewritten,
        fallbackNoWrite: true,
      };
    }
    const edits = [];
    if (action.kind === "literal") {
      const literalEdit = locateQuotedLiteralEdit(info.text, file, sqlArg, action.value, model);
      if (literalEdit) edits.push(literalEdit);
      let owner = info.parents.get(sqlNodeCall);
      while (owner && !isFunctionNode(owner)) owner = info.parents.get(owner);
      if (owner) {
        walkAst(owner, (node) => {
          if (node.type !== "Literal" || typeof node.value !== "string" || node.value !== action.value) return;
          if (literalEdit && node.start === literalEdit.start) return;
          edits.push({ file, start: node.start, end: node.end, to: "'audit.removed'" });
        });
      }
      if (!edits.length) return { edits: [], problem: "監査の action の値を特定できない" };
      return { edits };
    }
    if (action.kind === "placeholder") {
      const bind = findBindCall(sqlNodeCall, parents);
      let bindArgs = bind?.arguments ?? null;
      if (!bindArgs && sqlCallMeta?.kind === "forward" && sqlCallMeta.forward) {
        bindArgs = sqlNodeCall.arguments?.slice(sqlCallMeta.forward.sqlParamIndex + 1) ?? null;
      }
      const arg = bindArgs?.[action.placeholderIndex];
      if (!arg || arg.type === "SpreadElement") return { edits: [], problem: "監査の action の引数を特定できない" };
      if (arg.type === "Identifier") {
        const resolved = model.resolveVariableInit(file, arg, arg.name);
        let owner = info.parents.get(sqlNodeCall);
        while (owner && !isFunctionNode(owner)) owner = info.parents.get(owner);
        if (resolved && resolved.info.file === file && owner
          && resolved.decl.node.start >= owner.start && resolved.decl.node.end <= owner.end) {
          return {
            edits: [{
              file, start: resolved.init.start, end: resolved.init.end, to: "'audit.removed'",
            }],
          };
        }
      }
      const literal = literalValueAt(arg);
      if (literal !== null) {
        const edits = [{ file, start: arg.start, end: arg.end, to: "'audit.removed'" }];
        let owner = info.parents.get(sqlNodeCall);
        while (owner && !isFunctionNode(owner)) owner = info.parents.get(owner);
        if (owner) {
          walkAst(owner, (node) => {
            if (node.type !== "Literal" || typeof node.value !== "string" || node.value !== literal) return;
            if (node.start === arg.start && node.end === arg.end) return;
            edits.push({ file, start: node.start, end: node.end, to: "'audit.removed'" });
          });
        }
        return { edits };
      }
      return { edits: [{ file, start: arg.start, end: arg.end, to: "'audit.removed'" }] };
    }
    if (action.kind === "token") {
      const token = evalResult.tokens?.find((item) => item.token === action.token);
      if (token?.exprNode && token.file === file) {
        const expr = unwrap(token.exprNode);
        if (expr?.type === "Identifier") {
          const resolved = model.resolveVariableInit(file, expr, expr.name);
          if (resolved && resolved.info.file === file) {
            return {
              edits: [{
                file, start: resolved.init.start, end: resolved.init.end, to: "'audit.removed'",
              }],
            };
          }
        }
        return {
          edits: [{ file, start: token.exprNode.start, end: token.exprNode.end, to: "'audit.removed'" }],
        };
      }
    }
    return { edits: [], problem: "監査の action の値を特定できない" };
  }

  if (coupled) {
    const purpose = insertColumnExpression(actionInfo, "purpose");
    if (purpose) {
      let replacement = "'audit.removed'";
      if (/^\?\d*$/.test(purpose.text)) replacement = "? || '.removed'";
      else if (purpose.text.includes("?")) {
        if ((purpose.text.match(/\?/g) ?? []).length === 1) replacement = `(${purpose.text}) || '.removed'`;
        else return { edits: [], problem: "監査の項目の値を特定できない" };
      }
      const rewritten = `${evalResult.text.slice(0, purpose.start)}${replacement}${evalResult.text.slice(purpose.end)}`;
      const rendered = evaluator.renderExpression(rewritten, evalResult.tokens, info);
      if (!rendered) return { edits: [], problem: "監査の項目の値を特定できない" };
      return {
        edits: [{ file, start: sqlArg.start, end: sqlArg.end, to: rendered }],
        transformedSql: rewritten,
      };
    }
  }

  const rewritten = transformNoWrite(evalResult.text);
  if (!rewritten) return { edits: [], problem: "監査の記録を書かない文に変換できない" };
  const rendered = evaluator.renderExpression(rewritten, evalResult.tokens, info);
  if (!rendered) return { edits: [], problem: "監査の記録を書かない文に変換できない" };
  const edits = [{ file, start: sqlArg.start, end: sqlArg.end, to: rendered }];
  const patches = findFunctionResultPatches(
    file, info, sqlNodeCall, /^SELECT\b/i.test(rewritten),
  );
  for (const patch of patches) edits.push(patch);
  return {
    edits,
    transformedHasRows: /^SELECT\b/i.test(rewritten),
    transformedSql: rewritten,
  };
}

function collectAudit(project, model, allCodeFiles, srcFiles, localFiles) {
  const out = [];
  const problems = [];
  const evaluator = createSqlEvaluator(model);
  const forwarding = discoverForwardingHelpers(model, allCodeFiles);
  const pureWriters = new Map();
  const pureWriterDefs = new Map();
  const responseReturnRe = /\breturn\s+(?:await\s+)?(?:json|harden|scimJson|noContent|failedAuthentication)\s*\(|new\s+Response\s*\(|\breturn\s+response\b|\breturn\s+csv\.response\b/;

  const callArgsByFunction = new Map();
  for (const file of allCodeFiles) {
    const info = model.info(file);
    if (!info) continue;
    walkAst(info.m.program, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = unwrap(node.callee);
      if (callee?.type !== "Identifier") return;
      const target = model.resolveFunction(file, node, callee);
      if (!target) return;
      if (!callArgsByFunction.has(target.fnNode)) callArgsByFunction.set(target.fnNode, []);
      callArgsByFunction.get(target.fnNode).push({ file, call: node, info: target.info });
    });
  }

  const functionSqlTable = (fnNode, file, info) => {
    const found = [];
    const scan = (node, skipRoot) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { for (const item of node) scan(item); return; }
      if (typeof node.type !== "string") return;
      if (node !== skipRoot && isFunctionNode(node)) return;
      if (node.type === "CallExpression") {
        const sqlCall = findSqlCallArg(node, file, model, forwarding);
        if (sqlCall?.arg) {
          const evaluated = evaluator.evalString(sqlCall.arg, { file });
          if (evaluated) {
            const insert = parseInsertSql(evaluated.text);
            if (insert) found.push({ table: insert.table, sql: evaluated.text, call: node, arg: sqlCall.arg });
          }
        }
      }
      for (const key of Object.keys(node)) {
        if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
        const child = node[key];
        if (child && typeof child === "object") scan(child, fnNode);
      }
    };
    scan(fnNode.body, fnNode);
    return found;
  };

  // Top-level audit-only writers: calls are the mutation places.
  for (const file of allCodeFiles) {
    const m = project.moduleOf(file);
    const text = m.text;
    const info = model.info(file);
    for (const st of m.program.body) {
      const candidates = [];
      if (st.type === "FunctionDeclaration" && st.id?.name) candidates.push([st.id.name, st]);
      else if (st.type === "ExportNamedDeclaration" && st.declaration?.type === "FunctionDeclaration"
        && st.declaration.id?.name) candidates.push([st.declaration.id.name, st.declaration]);
      else if (st.type === "ExportDefaultDeclaration" && st.declaration?.type === "FunctionDeclaration"
        && st.declaration.id?.name) candidates.push([st.declaration.id.name, st.declaration]);
      else if (st.type === "VariableDeclaration") {
        for (const d of st.declarations) {
          if (d.id?.type === "Identifier" && ["ArrowFunctionExpression", "FunctionExpression"].includes(d.init?.type)) {
            candidates.push([d.id.name, d.init]);
          }
        }
      } else if (st.type === "ExportNamedDeclaration" && st.declaration?.type === "VariableDeclaration") {
        for (const d of st.declaration.declarations) {
          if (d.id?.type === "Identifier" && ["ArrowFunctionExpression", "FunctionExpression"].includes(d.init?.type)) {
            candidates.push([d.id.name, d.init]);
          }
        }
      }
      const auditRe = new RegExp(`\\binsert\\s+(?:or\\s+\\w+\\s+)?into\\s+["\`]?(${AUDIT_TABLES.join("|")})\\b`, "i");
      for (const [name, fnNode] of candidates) {
        if (name === "commit") continue;
        const bodyText = text.slice(fnNode.start, fnNode.end);
        if (!auditRe.test(bodyText)) continue;
        const writes = functionSqlCallSites(fnNode, file, info, model, forwarding, evaluator);
        const tables = [...new Set(writes.filter((site) => AUDIT_TABLES.includes(site.table)).map((site) => site.table))];
        if (!tables.length) continue;
        const nonAuditWrites = writes.some((site) => !AUDIT_TABLES.includes(site.table) && site.table !== "set");
        const rawNonAudit = [];
        const anyWriteRe = /\b(?:insert\s+(?:or\s+\w+\s+)?into|update|delete\s+from|replace\s+into)\s+["`]?([a-z_][a-z0-9_]*)\b/gi;
        for (const match of bodyText.matchAll(anyWriteRe)) {
          const table = match[1];
          if (!AUDIT_TABLES.includes(table) && table !== "set") rawNonAudit.push(table);
        }
        if (nonAuditWrites || rawNonAudit.length) continue;
        if (responseReturnRe.test(bodyText)) continue;
        const params = functionParamInfo(fnNode);
        let actionParamIndex = null;
        let actionParamKind = null;
        for (const param of params) {
          if (param.name === "action") {
            actionParamIndex = param.index;
            actionParamKind = "value";
          }
          if (param.pattern?.type === "ObjectPattern") {
            const hasAction = param.pattern.properties?.some((prop) => propertyName(prop.key ?? prop.value) === "action");
            if (hasAction) {
              actionParamIndex = param.index;
              actionParamKind = "object";
            }
          }
        }
        let objectAction = false;
        if (actionParamIndex === null) {
          for (const param of params) {
            if (!param.name) continue;
            walkAst(fnNode, (node) => {
              if (objectAction) return;
              if (node.type === "MemberExpression" && !node.computed
                && node.object?.type === "Identifier" && node.object.name === param.name
                && propertyName(node.property) === "action") objectAction = true;
            });
          }
        }
        const entry = {
          file, name, node: fnNode, tables,
          hasActionTable: tables.some((table) => AUDIT_ACTION_TABLES.has(table)),
          actionParamIndex, actionParamKind, objectAction,
          returnArray: functionReturnExpressions(fnNode).some((expr) => unwrap(expr)?.type === "ArrayExpression"),
          actionLiteralEdits: null,
        };
        pureWriters.set(`${file} ${name}`, entry);
        if (!pureWriterDefs.has(file)) pureWriterDefs.set(file, []);
        pureWriterDefs.get(file).push([fnNode.start, fnNode.end]);
      }
    }
  }

  function functionSqlCallSites(fnNode, file, info, modelArg, forwardingArg, evaluatorArg) {
    const writes = [];
    const scan = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { for (const item of node) scan(item); return; }
      if (typeof node.type !== "string") return;
      if (node.type === "CallExpression") {
        const sqlCall = findSqlCallArg(node, file, modelArg, forwardingArg);
        if (sqlCall?.arg) {
          const evaluated = evaluatorArg.evalString(sqlCall.arg, { file });
          if (evaluated) {
            const insert = parseInsertSql(evaluated.text);
            if (insert) writes.push({ table: insert.table, sql: evaluated.text, call: node, arg: sqlCall.arg });
            else {
              const writeMatch = /\b(?:insert\s+(?:or\s+\w+\s+)?into|update|delete\s+from|replace\s+into)\s+["`]?([a-z_][a-z0-9_]*)\b/i.exec(evaluated.text);
              if (writeMatch) writes.push({ table: writeMatch[1], sql: evaluated.text, call: node, arg: sqlCall.arg });
            }
          }
        }
      }
      for (const key of Object.keys(node)) {
        if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
        const child = node[key];
        if (child && typeof child === "object") scan(child);
      }
    };
    scan(fnNode.body);
    return writes;
  }

  // Commit calls and calls to audit-writing helpers.
  for (const file of allCodeFiles) {
    const m = project.moduleOf(file);
    const text = m.text;
    const info = model.info(file);
    const parents = parentMapFor(project, file);
    walkAst(m.program, (node, parent, fn) => {
      if (node.type !== "CallExpression" || node.callee?.type !== "Identifier") return;
      const name = node.callee.name;
      const markerNode = parent?.type === "AwaitExpression" ? parent : node;
      if (name === "commit" && file.startsWith("src/")) {
        if (insideRanges(pureWriterDefs.get(file), node.start, node.end)) return;
        const arg = node.arguments?.[1];
        let callEdit;
        if (arg?.type === "ObjectExpression") {
          callEdit = { file, start: arg.start + 1, end: arg.start + 1, to: " auditRemoved: true," };
        } else if (arg) {
          callEdit = {
            file, start: arg.start, end: arg.end,
            to: `{ ...(${text.slice(arg.start, arg.end)}), auditRemoved: true }`,
          };
        } else {
          callEdit = null;
        }
        if (callEdit) {
          addLocation(out, {
            kind: "audit",
            subtype: "commit",
            special: "commit",
            action: commitAction(arg),
            tables: ["operations"],
            file,
            fn,
            start: node.start,
            end: node.end,
            text: normalizeText(text.slice(node.start, node.end)),
            edits: [callEdit],
            marker: { file, start: markerNode.start, end: markerNode.end, wrap: "expr" },
          });
        }
        return;
      }
      let target = pureWriters.get(`${file} ${name}`);
      if (!target) {
        const targetFn = model.resolveFunction(file, node, node.callee);
        if (targetFn) {
          const key = [...pureWriters.entries()].find(([, entry]) => entry.node === targetFn.fnNode);
          if (key) target = key[1];
        }
      }
      if (!target) return;
      if (target.file === file && insideRanges(pureWriterDefs.get(file), node.start, node.end)) {
        const def = pureWriterDefs.get(file).find(([a, b]) => node.start >= a && node.end <= b);
        if (def) return;
      }
      let edits = null;
      if (target.hasActionTable) {
        const actionTarget = {
          hasActionTable: true,
          actionParamIndex: target.actionParamIndex,
          actionParamKind: target.actionParamKind,
        };
        if (target.objectAction && actionTarget.actionParamIndex === null) {
          actionTarget.actionParamIndex = null;
        }
        const edit = actionArgumentEdit(node, { ...actionTarget, hasActionTable: true }, file, model, text);
        if (edit) edits = edit;
      }
      if (!edits) {
        const shape = target.hasActionTable ? "undefined" : (target.returnArray ? "[]" : "undefined");
        edits = callRemovalWithShape(node, parents, shape);
      }
      addLocation(out, {
        kind: "audit",
        subtype: "call",
        file,
        fn,
        start: node.start,
        end: node.end,
        text: normalizeText(text.slice(node.start, node.end)),
        edits: edits.map((e) => ({ file, ...e })),
        marker: { file, start: markerNode.start, end: markerNode.end, wrap: "expr" },
        tables: target.tables,
      });
    });
  }

  // Direct INSERT statements into every audit table.
  const insertTablesInSrc = new Set();
  for (const file of srcFiles) {
    const info = model.info(file);
    if (!info) continue;
    walkAst(info.m.program, (node) => {
      if (node.type === "TemplateElement") {
        const raw = node.value?.cooked ?? node.value?.raw ?? "";
        const re = /\binsert\s+(?:or\s+\w+\s+)?into\s+["`]?([a-z_][a-z0-9_]*)\b/gi;
        for (const match of raw.matchAll(re)) insertTablesInSrc.add(match[1]);
      } else if (node.type === "Literal" && typeof node.value === "string") {
        const re = /\binsert\s+(?:or\s+\w+\s+)?into\s+["`]?([a-z_][a-z0-9_]*)\b/gi;
        for (const match of node.value.matchAll(re)) insertTablesInSrc.add(match[1]);
      }
    });
  }
  for (const file of [...srcFiles, ...localFiles]) {
    const info = model.info(file);
    if (!info) continue;
    const text = info.text;
    const parents = parentMapFor(project, file);
    walkAst(info.m.program, (node, _parent, fn) => {
      if (node.type !== "CallExpression") return;
      if (insideRanges(pureWriterDefs.get(file), node.start, node.end)) return;
      if (file === "src/store.ts" && fn === "commit") return;
      const sqlCall = findSqlCallArg(node, file, model, forwarding);
      if (!sqlCall?.arg) return;
      let variants = [];
      const fnInfo = model.enclosingFunction(info, node);
      const direct = evaluator.evalString(sqlCall.arg, { file });
      if (direct) {
        const insert = parseInsertSql(direct.text);
        if (insert && AUDIT_TABLES.includes(insert.table)) variants.push({ eval: direct, insert });
      }
      if (!variants.length && fnInfo) {
        const paramNames = new Set(functionParamInfo(fnInfo.node).map((p) => p.name).filter(Boolean));
        let usesParam = false;
        walkAst(sqlCall.arg, (inner) => {
          if (inner.type === "Identifier" && paramNames.has(inner.name)) usesParam = true;
        });
        if (usesParam) {
          const callSites = callArgsByFunction.get(fnInfo.node) ?? [];
          const params = functionParamInfo(fnInfo.node).filter((param) => param.name);
          const usedParams = new Set();
          walkAst(sqlCall.arg, (inner) => {
            if (inner.type === "Identifier" && paramNames.has(inner.name)) usedParams.add(inner.name);
          });
          const paramVariants = [];
          for (const site of callSites) {
            const paramValues = new Map();
            const callerEval = createSqlEvaluator(model);
            let ok = true;
            for (const param of params) {
              if (!usedParams.has(param.name)) continue;
              const arg = site.call.arguments?.[param.index];
              if (!arg) { ok = false; break; }
              const value = callerEval.evalString(arg, { file: site.file });
              if (!value) { ok = false; break; }
              paramValues.set(param.name, value);
            }
            if (!ok) continue;
            const evaluated = evaluator.evalString(sqlCall.arg, { file, paramValues });
            if (!evaluated) continue;
            const insert = parseInsertSql(evaluated.text);
            if (!insert) continue;
            paramVariants.push({ eval: evaluated, insert });
          }
          if (paramVariants.length && paramVariants.length === callSites.length
            && paramVariants.every((item) => AUDIT_TABLES.includes(item.insert.table))) {
            variants = paramVariants;
          }
        }
      }
      if (!variants.length) return;
      const tables = [...new Set(variants.map((item) => item.insert.table))];
      const first = variants[0];
      let actionInfo = analyzeInsertAction(first.eval.text);
      if (variants.length > 1) {
        const others = variants.slice(1).map((item) => analyzeInsertAction(item.eval.text));
        const signature = (value) => {
          const normalizeTokens = (text) => String(text).replace(/\uE000\d+\uE001/g, "TOKEN");
          return JSON.stringify({
            action: value.action ? {
              kind: value.action.kind, value: value.action.value ?? null,
              placeholderIndex: value.action.placeholderIndex ?? null,
              token: value.action.token ? normalizeTokens(value.action.token) : null,
              text: normalizeTokens(value.action.text),
            } : null,
            expressions: value.expressions?.map((item) => normalizeTokens(item.text.trim())) ?? null,
            returning: value.returningInfo?.columns ?? null,
          });
        };
        if (others.some((other) => signature(other) !== signature(actionInfo))) {
          problems.push(`監査の記録を書かない文に変換できない: ${file}:${normalizeText(text.slice(sqlCall.arg.start, sqlCall.arg.end)).slice(0, 80)}`);
          return;
        }
      }
      const coupled = !AUDIT_ACTION_TABLES.has(first.insert.table)
        && isCoupledAuditInsert(tables[0], first.eval, node, parents, file, model, forwarding, evaluator);
      const mutation = directInsertMutation({
        file, info, model, evaluator, evalResult: first.eval, sqlArg: sqlCall.arg,
        sqlNodeCall: node, sqlCallMeta: sqlCall, actionInfo, parents, coupled,
      });
      if (mutation.problem) {
        problems.push(`${mutation.problem}: ${file}:${normalizeText(text.slice(sqlCall.arg.start, sqlCall.arg.end)).slice(0, 80)}`);
      }
      addLocation(out, {
        kind: "audit",
        subtype: "insert",
        file,
        fn,
        start: node.start,
        end: node.end,
        text: normalizeText(text.slice(sqlCall.arg.start, sqlCall.arg.end)).slice(0, 180),
        edits: mutation.edits,
        marker: { file, start: node.start, end: node.end, wrap: "expr" },
        tables,
      });
    });
  }

  const collectedAuditTables = new Set();
  for (const loc of out) {
    for (const table of loc.tables ?? []) collectedAuditTables.add(table);
  }
  for (const table of AUDIT_TABLES) {
    if (insertTablesInSrc.has(table) && !collectedAuditTables.has(table)) {
      problems.push(`監査の表への書き込みを集められていない: ${table}`);
    }
  }
  for (const loc of out) delete loc._key;
  return { locations: out, problems };
}

function splitMarkdownRow(line) {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let current = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "\\" && inner[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseCommandTable(root) {
  const docPath = join(root, "docs/entrypoints.md");
  if (!existsSync(docPath)) return { entries: [], documentedLocal: new Set(), problems: [] };
  const lines = readFileSync(docPath, "utf8").split("\n");
  const entries = [];
  const documentedLocal = new Set();
  const problems = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith("|")) continue;
    const header = splitMarkdownRow(line).map((c) => c.replace(/`/g, ""));
    const roleIndex = header.indexOf("誰が使うか");
    if (roleIndex < 0) continue;
    const firstHeader = header[0];
    i += 2; // skip separator
    for (; i < lines.length && lines[i].startsWith("|"); i += 1) {
      const cells = splitMarkdownRow(lines[i]);
      const rawFirst = (cells[0] ?? "").replace(/`/g, "").trim();
      if (rawFirst.startsWith("local/") && rawFirst.endsWith(".mjs")) documentedLocal.add(rawFirst);
      const role = cells[roleIndex] ?? "";
      if (!/保守担当|運用者|管理者/.test(role)) continue;
      const matches = rawFirst.match(/local\/[A-Za-z0-9._/-]+\.mjs/g);
      if (matches) {
        for (const match of matches) entries.push(match);
      } else if (firstHeader.includes("スクリプト")) {
        const pkgPath = join(root, "package.json");
        if (existsSync(pkgPath)) {
          const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
          const command = pkg.scripts?.[rawFirst] ?? "";
          const localMatches = command.match(/local\/[A-Za-z0-9._/-]+\.mjs/g) ?? [];
          for (const match of localMatches) entries.push(match);
        }
      }
    }
    i -= 1;
  }
  return { entries: [...new Set(entries)], documentedLocal, problems };
}

function globMatches(file, pattern) {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${source}$`).test(file);
}

function collectStop(project, config, model, allCodeFiles) {
  const problems = [];
  const excludedFiles = [];
  const codeFiles = allCodeFiles ?? project.files.filter(isCode);
  const stopNodes = collectStopFunctionNodes(model, codeFiles);
  const mayStopNodes = collectMayStopFunctionNodes(model, codeFiles, stopNodes);
  const validationName = /^(?:assert|check|validate|verify|require|ensure|parse|inspect|guard)|(?:options?|check|assert|validate|verify|guard)$/i;
  const stopContextFor = (file, node) => ({
    file,
    isStopCall: (call) => {
      if (isProcessExitCall(call)) return true;
      const c = unwrap(call?.callee);
      if (c?.type !== "Identifier") return false;
      const target = model.resolveFunction(file, call, c);
      return Boolean(target && stopNodes.has(target.fnNode));
    },
    isMayStopCall: (call) => {
      const c = unwrap(call?.callee);
      if (c?.type !== "Identifier") return false;
      const target = model.resolveFunction(file, call, c);
      return Boolean(target && mayStopNodes.has(target.fnNode)
        && validationName.test(target.name ?? c.name));
    },
  });
  const allLocal = project.files.filter((f) => f.startsWith("local/") && f.endsWith(".mjs"));
  const { entries: tableEntries, documentedLocal } = parseCommandTable(project.root);
  const explicit = ["local/delivery-runner.mjs", "src/scheduled.ts"].filter((f) => project.fileSet.has(f));
  const entryFiles = [...new Set([...tableEntries, ...explicit])].filter((f) => {
    if (!project.fileSet.has(f)) {
      problems.push(`入口のファイルがない: ${f}`);
      return false;
    }
    return true;
  });
  // Every directly executable local file must be documented in the command table.
  const importers = new Map();
  for (const file of allLocal) {
    const m = project.moduleOf(file);
    walkAst(m.program, (node) => {
      if (node.type !== "ImportDeclaration" || typeof node.source?.value !== "string") return;
      if (!node.source.value.startsWith(".")) return;
      const target = project.target(file, node.source.value);
      if (!target) return;
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(file);
    });
  }
  for (const file of allLocal) {
    const text = project.moduleOf(file).text;
    const guard = text.includes("import.meta.main") || /isMain\(import\.meta\.url\)/.test(text)
      || (text.includes("import.meta.url") && text.includes("process.argv[1]"));
    const exported = /^export\s/m.test(text);
    const imported = (importers.get(file)?.size ?? 0) > 0;
    const direct = guard || (!exported && !imported);
    if (direct && !documentedLocal.has(file)) problems.push(`表にない local/*.mjs: ${file}`);
  }

  const excludedRules = config.stop?.excluded ?? [];
  for (const file of project.files) {
    const rule = excludedRules.find((r) => r?.pattern && globMatches(file, r.pattern));
    if (rule) {
      if (!rule.reason) problems.push(`除外に理由がない: ${rule.pattern}`);
      else excludedFiles.push({ path: file, reason: rule.reason });
    }
  }
  const excludedSet = new Set(excludedFiles.map((e) => e.path));
  const entrySet = new Set(entryFiles);
  for (const file of documentedLocal) {
    if (!entrySet.has(file) && !excludedSet.has(file)) {
      problems.push(`表にあるが対象にも除外にもない local/*.mjs: ${file}`);
    }
  }

  const lost = new Set();
  const reachKeys = project.reach(entryFiles, (file, from) => lost.add(`${file} の「${from}」`), {
    skip: new Set([...excludedSet, ...(config.stop?.skipFiles ?? [])]),
  });
  for (const item of lost) problems.push(`たどれない import: ${item}`);

  const webKeys = project.reach(["src/index.ts"].filter((f) => project.fileSet.has(f)), () => {}, {
    skip: new Set(["src/scheduled.ts", ...excludedSet]),
    exportLists: false,
  });

  const own = new Set(entryFiles);
  const out = [];
  const seen = new Set();
  const collectFile = (file, allowedNames, isOwn) => {
    if (excludedSet.has(file)) return;
    const m = project.moduleOf(file);
    const text = m.text;
    const info = model.info(file);
    const addNodesByFn = new Map();
    const reachableNodes = new Set();
    if (!isOwn && allowedNames) {
      for (const name of allowedNames) {
        const node = m.local.get(name);
        if (!node) continue;
        reachableNodes.add(node);
        if (node.type === "VariableDeclarator"
          && ["ArrowFunctionExpression", "FunctionExpression"].includes(node.init?.type)) {
          reachableNodes.add(node.init);
        }
      }
    }
    const addCondition = (part, nextName, editTo, markerWhen) => {
      const key = `${file}\0${part.start}\0${part.end}`;
      if (seen.has(key)) return;
      seen.add(key);
      addLocation(out, {
        kind: "stop",
        subtype: "condition",
        file,
        fn: nextName,
        start: part.start,
        end: part.end,
        text: normalizeText(text.slice(part.start, part.end)),
        edits: [{ file, start: part.start, end: part.end, to: editTo }],
        marker: { file, start: part.start, end: part.end, wrap: "expr", when: markerWhen },
      });
    };
    const addSite = (node, nextName, edits) => {
      const key = `${file}\0${node.start}\0${node.end}`;
      if (seen.has(key)) return;
      seen.add(key);
      addLocation(out, {
        kind: "stop",
        subtype: "condition",
        file,
        fn: nextName,
        start: node.start,
        end: node.end,
        text: normalizeText(text.slice(node.start, node.end)),
        edits,
        marker: { file, start: node.start, end: node.end, wrap: "expr" },
      });
    };
    const truthyLengthName = (expr, names) => {
      const n = unwrap(expr);
      if (!n) return null;
      if (n.type === "MemberExpression" && !n.computed
        && propertyName(n.property) === "length"
        && n.object?.type === "Identifier" && names.has(n.object.name)) {
        return n.object.name;
      }
      if (n.type === "BinaryExpression") {
        const left = unwrap(n.left);
        const right = unwrap(n.right);
        const lengthName = (side) => (side?.type === "MemberExpression" && !side.computed
          && propertyName(side.property) === "length"
          && side.object?.type === "Identifier" && names.has(side.object.name)
          ? side.object.name : null);
        const literalNumber = (side) => (side?.type === "Literal" && typeof side.value === "number"
          ? side.value : null);
        const lName = lengthName(left);
        const rName = lengthName(right);
        const lNum = literalNumber(left);
        const rNum = literalNumber(right);
        if (["!==", "!="].includes(n.operator)) {
          if (lName && rNum === 0) return lName;
          if (rName && lNum === 0) return rName;
        }
        if (n.operator === ">") {
          if (lName && rNum === 0) return lName;
          if (rName && lNum === 0) return rName;
        }
        if (n.operator === ">=") {
          if (lName && rNum === 1) return lName;
          if (rName && lNum === 1) return rName;
        }
      }
      return null;
    };
    const callRemovalEdits = (call) => {
      const parent = info.parents.get(call);
      if (parent?.type === "ExpressionStatement" && parent.expression === call) {
        return [{ file, start: parent.start, end: parent.end, to: ";" }];
      }
      if (parent?.type === "AwaitExpression") {
        const grand = info.parents.get(parent);
        if (grand?.type === "ExpressionStatement" && grand.expression === parent) {
          return [{ file, start: grand.start, end: grand.end, to: ";" }];
        }
        return [{ file, start: call.start, end: call.end, to: "void 0" }];
      }
      return [{ file, start: call.start, end: call.end, to: "void 0" }];
    };
    const collectLogicalTerms = (node, out = []) => {
      const n = unwrap(node);
      if (n?.type === "LogicalExpression" && (n.operator === "&&" || n.operator === "||")) {
        collectLogicalTerms(n.left, out);
        collectLogicalTerms(n.right, out);
      } else if (n) {
        out.push(n);
      }
      return out;
    };
    const flatLogicalOperands = (node, operator) => {
      const n = unwrap(node);
      if (n?.type === "LogicalExpression" && n.operator === operator) {
        return [...flatLogicalOperands(n.left, operator), ...flatLogicalOperands(n.right, operator)];
      }
      return [node];
    };
    const referencesMember = (node, name) => {
      let found = false;
      const visit = (n) => {
        if (!n || typeof n !== "object" || found) return;
        if (Array.isArray(n)) { for (const item of n) visit(item); return; }
        if (typeof n.type !== "string") return;
        if (isFunctionNode(n)) return;
        if (n.type === "MemberExpression" && n.object?.type === "Identifier" && n.object.name === name) {
          found = true;
          return;
        }
        for (const key of Object.keys(n)) {
          if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
          const child = n[key];
          if (child && typeof child === "object") visit(child);
        }
      };
      visit(node);
      return found;
    };
    const guardPresence = (term) => {
      const n = unwrap(term);
      if (!n) return null;
      if (n.type === "UnaryExpression" && n.operator === "!" && unwrap(n.argument)?.type === "Identifier") {
        const id = unwrap(n.argument);
        return { ident: id.name, present: `(${text.slice(id.start, id.end)})` };
      }
      if (n.type === "BinaryExpression" && ["==", "==="].includes(n.operator)) {
        const left = unwrap(n.left);
        const right = unwrap(n.right);
        const isNullish = (node) => (node?.type === "Literal" && (node.value === null || node.value === undefined))
          || (node?.type === "Identifier" && node.name === "undefined");
        if (left?.type === "Identifier" && isNullish(right)) {
          return { ident: left.name, present: `(${text.slice(left.start, left.end)} != null)` };
        }
        if (right?.type === "Identifier" && isNullish(left)) {
          return { ident: right.name, present: `(${text.slice(right.start, right.end)} != null)` };
        }
      }
      if (n.type === "BinaryExpression" && ["!=", "!=="].includes(n.operator)) {
        const left = unwrap(n.left);
        const right = unwrap(n.right);
        const isUndefined = (node) => (node?.type === "Identifier" && node.name === "undefined");
        if (left?.type === "Identifier" && isUndefined(right)) {
          return { ident: left.name, present: `(${text.slice(left.start, left.end)} !== undefined)` };
        }
        if (right?.type === "Identifier" && isUndefined(left)) {
          return { ident: right.name, present: `(${text.slice(right.start, right.end)} !== undefined)` };
        }
      }
      return null;
    };
    const disableLogicalTerm = (node, target, replacement = "false") => {
      const u = unwrap(node);
      if (u === target) return replacement;
      if (node.type === "ParenthesizedExpression") {
        return `(${disableLogicalTerm(node.expression, target, replacement)})`;
      }
      if (u !== node && u?.type === "LogicalExpression") {
        return disableLogicalTerm(u, target, replacement);
      }
      if (!u || u.type !== "LogicalExpression") {
        return text.slice(node.start, node.end);
      }
      const operator = u.operator;
      const operands = flatLogicalOperands(u, operator);
      const index = operands.findIndex((operand) => (
        target.start >= operand.start && target.end <= operand.end
      ));
      if (index < 0) return text.slice(node.start, node.end);
      const core = unwrap(operands[index]);
      const operandText = (operand) => `(${text.slice(operand.start, operand.end)})`;
      if (core === target) {
        if (operator === "&&") {
          return `(${operands.map((operand, i) => (i === index ? replacement : operandText(operand))).join(" && ")})`;
        }
        if (replacement === "true") {
          return `(${operands.map((operand, i) => (i === index ? "true" : operandText(operand))).join(" || ")})`;
        }
        const guard = guardPresence(target);
        const suffix = operands.slice(index + 1);
        if (guard && suffix.length && suffix.some((operand) => referencesMember(operand, guard.ident))) {
          const prefix = operands.slice(0, index).map(operandText);
          const suffixText = suffix.map(operandText).join(" || ");
          const guarded = `(${guard.present} && (${suffixText}))`;
          return prefix.length ? `(${prefix.join(" || ")} || ${guarded})` : guarded;
        }
        const remaining = operands.filter((_, i) => i !== index);
        if (!remaining.length) return "false";
        return `(${remaining.map(operandText).join(" || ")})`;
      }
      const mutated = operands.map((operand, i) => (
        i === index ? disableLogicalTerm(operand, target, replacement) : operandText(operand)
      ));
      return `(${mutated.join(operator === "&&" ? " && " : " || ")})`;
    };
    const literalString = (node) => {
      const n = unwrap(node);
      if (n?.type === "Literal" && typeof n.value === "string") return n.value;
      if (n?.type === "TemplateLiteral" && !n.expressions?.length) {
        return n.quasis?.[0]?.value?.cooked ?? null;
      }
      return null;
    };
    const zeroLengthArrayNames = (expr, names, out = new Set()) => {
      const n = unwrap(expr);
      if (!n) return out;
      const lengthOf = (node) => {
        const s = unwrap(node);
        if (s?.type === "MemberExpression" && !s.computed && propertyName(s.property) === "length"
          && s.object?.type === "Identifier" && names.has(s.object.name)) return s.object.name;
        return null;
      };
      if (n.type === "LogicalExpression" && n.operator === "&&") {
        zeroLengthArrayNames(n.left, names, out);
        zeroLengthArrayNames(n.right, names, out);
      } else if (n.type === "BinaryExpression" && ["===", "=="].includes(n.operator)) {
        const left = unwrap(n.left);
        const right = unwrap(n.right);
        const leftName = lengthOf(left);
        const rightName = lengthOf(right);
        if (leftName && right?.type === "Literal" && right.value === 0) out.add(leftName);
        if (rightName && left?.type === "Literal" && left.value === 0) out.add(rightName);
      } else if (n.type === "BinaryExpression" && ["<", "<="].includes(n.operator)) {
        const leftName = lengthOf(n.left);
        const right = unwrap(n.right);
        if (leftName && right?.type === "Literal" && typeof right.value === "number"
          && (n.operator === "<" ? right.value === 1 : right.value === 0)) out.add(leftName);
      } else if (n.type === "UnaryExpression" && n.operator === "!") {
        const name = lengthOf(n.argument);
        if (name) out.add(name);
      }
      return out;
    };
    const nonFailureStatus = new Set(["pass", "ok", "verified", "match", "warning", "unverifiable"]);
    const statusValueOf = (info, branch) => {
      const b = unwrap(branch);
      const direct = literalString(b);
      if (direct !== null) return direct;
      if (b?.type === "Identifier") {
        const param = info.params.find((item) => item.name === b.name);
        if (!param) return "?unknown";
        const actual = info.call.arguments?.[param.index];
        if (actual !== undefined) return literalString(actual) ?? "?unknown";
        if (param.pattern?.type === "AssignmentPattern") {
          return literalString(param.pattern.right) ?? "?unknown";
        }
        return "?unknown";
      }
      return "?unknown";
    };
    const statusFails = (value) => value === "?unknown" || !nonFailureStatus.has(value);
    const checkCallInfo = (expr) => {
      const call = unwrap(expr);
      if (call?.type !== "CallExpression") return null;
      const callee = unwrap(call.callee);
      if (callee?.type !== "Identifier") return null;
      const target = model.resolveFunction(file, call, callee);
      if (!target) return null;
      const params = functionParamInfo(target.fnNode);
      let statusExpr = null;
      for (const ret of functionReturnExpressions(target.fnNode)) {
        const obj = unwrap(ret);
        if (obj?.type !== "ObjectExpression") continue;
        const prop = (obj.properties ?? []).find((item) => item.type === "Property"
          && propertyName(item.key) === "status");
        if (prop) { statusExpr = unwrap(prop.value); break; }
      }
      if (!statusExpr) return null;
      let conditionParam = null;
      let polarity = null;
      if (statusExpr.type === "ConditionalExpression") {
        let testNode = unwrap(statusExpr.test);
        let negated = false;
        if (testNode?.type === "UnaryExpression" && testNode.operator === "!"
          && unwrap(testNode.argument)?.type === "Identifier") {
          negated = true;
          testNode = unwrap(testNode.argument);
        }
        if (testNode?.type === "Identifier") {
          conditionParam = params.find((param) => param.name === testNode.name) ?? null;
        }
        if (conditionParam) {
          const info = { call, params };
          const consequentValue = statusValueOf(info, statusExpr.consequent);
          const alternateValue = statusValueOf(info, statusExpr.alternate);
          const truthyValue = negated ? alternateValue : consequentValue;
          const falsyValue = negated ? consequentValue : alternateValue;
          const truthyFails = statusFails(truthyValue);
          const falsyFails = statusFails(falsyValue);
          if (!truthyFails && falsyFails) polarity = "success";
          else if (truthyFails && !falsyFails) polarity = "failure";
        }
      }
      return { call, params, okParam: conditionParam, conditionParam, polarity, statusExpr };
    };
    const checkPushCanFail = (arg) => {
      const infoCheck = checkCallInfo(arg);
      if (!infoCheck) return true;
      const status = unwrap(infoCheck.statusExpr);
      if (status?.type === "Literal") return statusFails(String(status.value));
      if (status?.type === "ConditionalExpression") {
        return statusFails(statusValueOf(infoCheck, status.consequent))
          || statusFails(statusValueOf(infoCheck, status.alternate));
      }
      if (status?.type === "Identifier") {
        return statusFails(statusValueOf(infoCheck, status));
      }
      return true;
    };
    const filterPredicateInfo = (callback) => {
      let fn = unwrap(callback);
      if (!isFunctionNode(fn)) return null;
      const paramName = paramIdentifierName(fn.params?.[0]);
      if (!paramName) return null;
      let body = fn.body;
      if (body?.type === "BlockStatement") {
        const ret = body.body?.find((stmt) => stmt.type === "ReturnStatement");
        if (!ret) return null;
        body = ret.argument;
      }
      const b = unwrap(body);
      if (b?.type !== "BinaryExpression" || !["===", "=="].includes(b.operator)) return null;
      const sides = [unwrap(b.left), unwrap(b.right)];
      for (const [member, literal] of [[sides[0], sides[1]], [sides[1], sides[0]]]) {
        if (member?.type === "MemberExpression" && !member.computed
          && member.object?.type === "Identifier" && member.object.name === paramName
          && literal?.type === "Literal" && typeof literal.value === "string") {
          return { field: propertyName(member.property), value: literal.value };
        }
      }
      return null;
    };
    const collectAccumulatorSites = (fnNode, fnName) => {
      const addNodes = new Set();
      const arrayNames = new Set();
      const localInits = new Map();
      const walkInside = (root, visit) => {
        const go = (node) => {
          if (!node || typeof node !== "object") return;
          if (Array.isArray(node)) { for (const item of node) go(item); return; }
          if (typeof node.type !== "string") return;
          visit(node);
          if (isFunctionNode(node)) return;
          for (const key of Object.keys(node)) {
            if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
            const child = node[key];
            if (child && typeof child === "object") go(child);
          }
        };
        go(root);
      };
      walkInside(fnNode.body, (node) => {
        if (node.type === "VariableDeclarator" && node.id?.type === "Identifier") {
          if (node.init) localInits.set(node.id.name, node.init);
          if (node.init?.type === "ArrayExpression" && (node.init.elements?.length ?? 0) === 0) {
            arrayNames.add(node.id.name);
          }
        }
      });
      if (!arrayNames.size) return addNodes;
      const helperCandidates = [];
      walkInside(fnNode.body, (node) => {
        if (node.type === "VariableDeclarator" && node.id?.type === "Identifier"
          && ["ArrowFunctionExpression", "FunctionExpression"].includes(node.init?.type)) {
          helperCandidates.push({ name: node.id.name, node: node.init });
        }
        if (node.type === "FunctionDeclaration" && node.id?.name) {
          helperCandidates.push({ name: node.id.name, node });
        }
      });
      const failureArrays = new Set();
      const checkFailureArrays = new Map();
      walkInside(fnNode.body, (node) => {
        if (node.type !== "IfStatement") return;
        const name = truthyLengthName(node.test, arrayNames);
        if (!name) return;
        const context = stopContextFor(file, node);
        if (isStopBody(node.consequent, context)) failureArrays.add(name);
      });
      const resolveStatusExpr = (expr, depth = 0) => {
        if (depth > 6) return null;
        const n = unwrap(expr);
        if (!n) return null;
        if (n.type === "ConditionalExpression") return n;
        if (n.type === "MemberExpression" && !n.computed && n.object?.type === "Identifier") {
          const init = unwrap(localInits.get(n.object.name));
          if (init?.type === "ObjectExpression") {
            const property = propertyName(n.property);
            const prop = (init.properties ?? []).find((item) => item.type === "Property"
              && propertyName(item.key) === property);
            if (prop) return resolveStatusExpr(prop.value, depth + 1);
          }
        }
        if (n.type === "Identifier") {
          const init = unwrap(localInits.get(n.name));
          if (init?.type === "ObjectExpression") {
            const prop = (init.properties ?? []).find((item) => item.type === "Property"
              && propertyName(item.key) === "status");
            if (prop) return resolveStatusExpr(prop.value, depth + 1);
          }
        }
        return n;
      };
      // Arrays that decide a returned ok/status value used by callers to stop.
      walkInside(fnNode.body, (node) => {
        if (node.type !== "ReturnStatement") return;
        const arg = unwrap(node.argument);
        if (arg?.type !== "ObjectExpression") return;
        for (const prop of arg.properties ?? []) {
          if (prop.type !== "Property") continue;
          const key = propertyName(prop.key);
          if (key === "ok") {
            for (const name of zeroLengthArrayNames(prop.value, arrayNames)) failureArrays.add(name);
          } else if (key === "status") {
            const value = resolveStatusExpr(prop.value);
            if (value?.type !== "ConditionalExpression") continue;
            const test = unwrap(value.test);
            let derivedName = null;
            if (test?.type === "MemberExpression" && !test.computed
              && propertyName(test.property) === "length" && test.object?.type === "Identifier") {
              derivedName = test.object.name;
            } else if (test?.type === "Identifier") {
              derivedName = test.name;
            }
            if (!derivedName) continue;
            const init = unwrap(localInits.get(derivedName));
            const callee = unwrap(init?.callee);
            if (init?.type !== "CallExpression" || callee?.type !== "MemberExpression"
              || propertyName(callee.property) !== "filter") continue;
            const arrayObject = unwrap(callee.object);
            if (arrayObject?.type !== "Identifier" || !arrayNames.has(arrayObject.name)) continue;
            const consequent = literalString(value.consequent);
            const alternate = literalString(value.alternate);
            if (consequent === null || alternate === null || consequent === alternate) continue;
            if (["verified", "pass", "match", "ok"].includes(consequent.toLowerCase())) continue;
            failureArrays.add(arrayObject.name);
            const predicate = filterPredicateInfo(init.arguments?.[0]);
            if (predicate) checkFailureArrays.set(arrayObject.name, predicate);
          }
        }
      });
      const pushTargetName = (call) => {
        const callee = unwrap(call.callee);
        if (callee?.type === "MemberExpression" && !callee.computed
          && propertyName(callee.property) === "push"
          && callee.object?.type === "Identifier") return callee.object.name;
        return null;
      };
      // A check that verifies an array is empty makes that array part of the failure decision.
      let changed = true;
      while (changed) {
        changed = false;
        walkInside(fnNode.body, (node) => {
          if (node.type !== "CallExpression") return;
          const name = pushTargetName(node);
          if (!name || !failureArrays.has(name) || !checkFailureArrays.has(name)) return;
          const arg = node.arguments?.[0];
          if (!checkPushCanFail(arg)) return;
          const infoCheck = checkCallInfo(arg);
          if (infoCheck?.polarity === "failure") return;
          const okArg = infoCheck?.okParam
            ? infoCheck.call.arguments?.[infoCheck.okParam.index] : null;
          if (!okArg) return;
          for (const nested of zeroLengthArrayNames(okArg, arrayNames)) {
            if (!failureArrays.has(nested)) {
              failureArrays.add(nested);
              changed = true;
            }
          }
        });
      }
      if (!failureArrays.size) return addNodes;
      const helperByName = new Map();
      const helperNodes = new Set();
      for (const candidate of helperCandidates) {
        let mutates = false;
        walkInside(candidate.node.body, (node) => {
          if (mutates || node.type !== "CallExpression") return;
          const callee = unwrap(node.callee);
          if (callee?.type === "MemberExpression" && !callee.computed
            && propertyName(callee.property) === "push"
            && callee.object?.type === "Identifier" && failureArrays.has(callee.object.name)) {
            mutates = true;
          }
        });
        if (mutates) {
          helperByName.set(candidate.name, candidate.node);
          helperNodes.add(candidate.node);
        }
      }
      const sites = new Set();
      const visitSites = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { for (const item of node) visitSites(item); return; }
        if (typeof node.type !== "string") return;
        if (node !== fnNode && isFunctionNode(node) && helperNodes.has(node)) return;
        if (node.type === "CallExpression") {
          const callee = unwrap(node.callee);
          let mutates = false;
          if (callee?.type === "MemberExpression" && !callee.computed
            && propertyName(callee.property) === "push"
            && callee.object?.type === "Identifier" && failureArrays.has(callee.object.name)) {
            const name = callee.object.name;
            if (!checkFailureArrays.has(name) || checkPushCanFail(node.arguments?.[0])) mutates = true;
          } else if (callee?.type === "Identifier") {
            const target = model.resolveFunction(file, node, callee);
            if (target && helperNodes.has(target.fnNode)) mutates = true;
            else if (!target && helperByName.has(callee.name)) mutates = true;
          }
          if (mutates) sites.add(node);
        }
        for (const key of Object.keys(node)) {
          if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
          const child = node[key];
          if (child && typeof child === "object") visitSites(child);
        }
      };
      visitSites(fnNode.body);
      const enclosingIf = (call) => {
        let current = call;
        for (;;) {
          const parent = info.parents.get(current);
          if (!parent || isFunctionNode(parent)) return null;
          if (parent.type === "IfStatement") {
            if (current === parent.consequent) return { node: parent, alternate: false };
            if (current === parent.alternate) return { node: parent, alternate: true };
            return null;
          }
          current = parent;
        }
      };
      const addTermLocation = (term, testNode, testAlternate) => {
        const key = `${file}\0${term.start}\0${term.end}`;
        if (seen.has(key)) return;
        seen.add(key);
        const replacement = disableLogicalTerm(testNode, term);
        addLocation(out, {
          kind: "stop",
          subtype: "condition",
          file,
          fn: fnName,
          start: term.start,
          end: term.end,
          text: normalizeText(text.slice(term.start, term.end)),
          edits: [{ file, start: testNode.start, end: testNode.end, to: replacement }],
          marker: { file, start: term.start, end: term.end, wrap: "expr", when: testAlternate ? "false" : "true" },
        });
      };
      const addSuppressedBranchTerms = (ifNode, testNode, terms) => {
        const consequent = ifNode.consequent;
        const branchCalls = [...sites].filter((site) => {
          const withinSite = enclosingIf(site);
          return withinSite && withinSite.node === ifNode && !withinSite.alternate;
        });
        const statementByRange = new Map();
        for (const site of branchCalls) {
          let stmt = null;
          let cur = site;
          for (;;) {
            const parent = info.parents.get(cur);
            if (!parent || isFunctionNode(parent)) break;
            if (parent.type === "ExpressionStatement"
              && parent.start >= consequent.start && parent.end <= consequent.end) {
              stmt = parent;
              break;
            }
            if (cur === consequent) {
              stmt = consequent.type === "ExpressionStatement" ? consequent : null;
              break;
            }
            cur = parent;
            if (cur.start < consequent.start || cur.end > consequent.end) break;
          }
          if (!stmt || stmt.type !== "ExpressionStatement") continue;
          statementByRange.set(`${stmt.start}:${stmt.end}`, stmt);
        }
        const statements = [...statementByRange.values()];
        if (!statements.length) return false;
        for (const term of terms) {
          const key = `${file}\0${term.start}\0${term.end}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const allow = disableLogicalTerm(testNode, term);
          const edits = statements.map((stmt) => {
            let original = text.slice(stmt.start, stmt.end).trimEnd();
            if (!original.endsWith(";")) original += ";";
            return {
              file,
              start: stmt.start,
              end: stmt.end,
              to: stmt === consequent
                ? `{ if (${allow}) ${original} }`
                : `if (${allow}) ${original}`,
            };
          });
          addLocation(out, {
            kind: "stop",
            subtype: "condition",
            file,
            fn: fnName,
            start: term.start,
            end: term.end,
            text: normalizeText(text.slice(term.start, term.end)),
            edits,
            marker: { file, start: term.start, end: term.end, wrap: "expr", when: "true" },
          });
        }
        return true;
      };
      const addHelperConditionTerms = (call) => {
        const callee = unwrap(call.callee);
        if (callee?.type !== "MemberExpression" || callee.computed
          || propertyName(callee.property) !== "push") return false;
        const arg = call.arguments?.[0];
        if (!arg) return false;
        const infoCheck = checkCallInfo(arg);
        if (!infoCheck?.conditionParam || !infoCheck.polarity) return false;
        const conditionArg = infoCheck.call.arguments?.[infoCheck.conditionParam.index];
        if (!conditionArg) return false;
        const condition = unwrap(conditionArg);
        if (condition?.type !== "LogicalExpression") return false;
        const terms = collectLogicalTerms(condition);
        if (terms.length < 2) return false;
        const replacement = infoCheck.polarity === "success" ? "true" : "false";
        for (const term of terms) {
          const key = `${file}\0${term.start}\0${term.end}`;
          if (seen.has(key)) continue;
          seen.add(key);
          addLocation(out, {
            kind: "stop",
            subtype: "condition",
            file,
            fn: fnName,
            start: term.start,
            end: term.end,
            text: normalizeText(text.slice(term.start, term.end)),
            edits: [{ file, start: conditionArg.start, end: conditionArg.end,
              to: disableLogicalTerm(conditionArg, term, replacement) }],
            marker: {
              file, start: term.start, end: term.end, wrap: "expr",
              when: infoCheck.polarity === "success" ? "false" : "true",
            },
          });
        }
        return true;
      };
      for (const call of sites) {
        const ownerFn = (() => {
          let p = info.parents.get(call);
          while (p && !isFunctionNode(p)) p = info.parents.get(p);
          return p;
        })();
        if (ownerFn === fnNode) addNodes.add(call);
        if (addHelperConditionTerms(call)) continue;
        const within = enclosingIf(call);
        if (within && !within.alternate) {
          const test = within.node.test;
          const uTest = unwrap(test);
          if (uTest?.type === "LogicalExpression" && (uTest.operator === "&&" || uTest.operator === "||")) {
            const terms = collectLogicalTerms(uTest);
            if (within.node.alternate) {
              if (addSuppressedBranchTerms(within.node, test, terms)) continue;
            } else {
              for (const term of terms) addTermLocation(term, test, false);
              continue;
            }
          }
        }
        addSite(call, fnName, callRemovalEdits(call));
      }
      return addNodes;
    };
    const collectValidationCalls = (branch, context) => {
      const calls = [];
      const visit = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { for (const item of node) visit(item); return; }
        if (typeof node.type !== "string") return;
        if (isFunctionNode(node)) return;
        if (node.type === "CallExpression" && context?.isMayStopCall?.(node)) calls.push(node);
        for (const key of Object.keys(node)) {
          if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
          const child = node[key];
          if (child && typeof child === "object") visit(child);
        }
      };
      visit(branch);
      return calls;
    };
    const validationCallKey = (call) => {
      const callee = unwrap(call.callee);
      if (callee?.type !== "Identifier") return null;
      const target = model.resolveFunction(file, call, callee);
      return target ? `${target.info.file}\0${target.fnNode.start}` : callee.name;
    };
    const addStopCall = (call, nextName) => {
      addSite(call, nextName, callRemovalEdits(call));
    };
    const stopCallInBranch = (expr, context) => {
      let e = unwrap(expr);
      if (e?.type === "AwaitExpression") e = unwrap(e.argument);
      if (e?.type === "SequenceExpression" && e.expressions?.length) e = unwrap(e.expressions.at(-1));
      if (e?.type !== "CallExpression") return null;
      return context?.isStopCall?.(e) || context?.isMayStopCall?.(e) ? e : null;
    };
    const branchStrength = (expr) => {
      let e = unwrap(expr);
      if (e?.type === "AwaitExpression") e = unwrap(e.argument);
      if (e?.type !== "CallExpression") return -1;
      let score = e.arguments?.length ?? 0;
      for (const arg of e.arguments ?? []) {
        const n = unwrap(arg);
        if (!n) { score -= 2; continue; }
        if (n.type === "Identifier" && n.name === "undefined") score -= 2;
        if (n.type === "Literal" && (n.value === null || n.value === undefined)) score -= 2;
        if (n.type === "ObjectExpression") score += 1;
        if (n.type === "BinaryExpression" || n.type === "LogicalExpression") score += 1;
      }
      return score;
    };
    const walkCollect = (node, parent, fn, nearestFnNode, insideAllowed) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walkCollect(item, parent, fn, nearestFnNode, insideAllowed);
        return;
      }
      if (typeof node.type !== "string") return;
      let nextFn = nearestFnNode;
      let nextName = fn;
      let nextInside = insideAllowed;
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
        nextFn = node;
        const named = node.id?.name
          ?? (parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier" ? parent.id.name : null)
          ?? (parent?.type === "Property" && parent.key?.type === "Identifier" ? parent.key.name : null)
          ?? (parent?.type === "MethodDefinition" && parent.key?.type === "Identifier" ? parent.key.name : null);
        if (named) nextName = named;
        if (reachableNodes.has(node)) nextInside = true;
      }
      const inScope = isOwn || !nextFn || nextInside;
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)
        && inScope) {
        addNodesByFn.set(node, collectAccumulatorSites(node, nextName));
      }
      if (node.type === "IfStatement" && inScope) {
        const context = stopContextFor(file, node);
        let validationHandled = false;
        if (node.alternate) {
          const consequentCalls = collectValidationCalls(node.consequent, context);
          const alternateCalls = collectValidationCalls(node.alternate, context);
          const consequentKeys = new Set(consequentCalls.map((call) => validationCallKey(call)).filter(Boolean));
          const shared = new Set(alternateCalls.map((call) => validationCallKey(call))
            .filter((key) => key && consequentKeys.has(key)));
          if (shared.size) {
            for (const call of [...consequentCalls, ...alternateCalls]) {
              if (shared.has(validationCallKey(call))) addStopCall(call, nextName);
            }
            validationHandled = true;
          }
        }
        if (!validationHandled) {
          const branches = [];
          const addNodes = addNodesByFn.get(nearestFnNode) ?? new Set();
          const branchHasFailureAdd = (body) => {
            for (const call of addNodes) {
              if (call.start >= body.start && call.end <= body.end) return true;
            }
            return false;
          };
          const branchEndsWithJump = (body) => {
            let last = body;
            while (last?.type === "BlockStatement") {
              const list = (last.body ?? []).filter((stmt) => stmt.type !== "EmptyStatement");
              last = list.at(-1) ?? null;
            }
            return Boolean(last && ["ContinueStatement", "BreakStatement", "ReturnStatement"].includes(last.type));
          };
          if (isStopBody(node.consequent, context)
            && !(branchHasFailureAdd(node.consequent) && branchEndsWithJump(node.consequent))) {
            branches.push([node.consequent, false]);
          }
          if (node.alternate && isStopBody(node.alternate, context)
            && !(branchHasFailureAdd(node.alternate) && branchEndsWithJump(node.alternate))) {
            branches.push([node.alternate, true]);
          }
          for (const [body, toTrue] of branches) {
            for (const part of conditionParts(node.test)) {
              addCondition(part, nextName, toTrue ? "true" : "false", toTrue ? "false" : "true");
            }
          }
        }
      }
      if (node.type === "ConditionalExpression" && inScope) {
        const context = stopContextFor(file, node);
        const consequentCall = stopCallInBranch(node.consequent, context);
        const alternateCall = stopCallInBranch(node.alternate, context);
        if (consequentCall || alternateCall) {
          let editTo = "false";
          let markerWhen = "true";
          if (consequentCall && !alternateCall) {
            editTo = "false";
            markerWhen = "true";
          } else if (!consequentCall && alternateCall) {
            editTo = "true";
            markerWhen = "false";
          } else if (branchStrength(node.consequent) < branchStrength(node.alternate)) {
            editTo = "true";
            markerWhen = "false";
          }
          for (const part of conditionParts(node.test)) {
            addCondition(part, nextName, editTo, markerWhen);
          }
        }
      }
      if (node.type === "ExpressionStatement" && inScope) {
        const expression = unwrap(node.expression);
        if (expression?.type === "LogicalExpression"
          && (expression.operator === "||" || expression.operator === "&&")) {
          const right = unwrap(expression.right);
          if (right?.type === "CallExpression" && stopContextFor(file, right).isStopCall(right)) {
            const editTo = expression.operator === "||" ? "true" : "false";
            const markerWhen = editTo === "true" ? "false" : "true";
            for (const part of conditionParts(expression.left)) {
              addCondition(part, nextName, editTo, markerWhen);
            }
          }
        }
      }
      for (const key of Object.keys(node)) {
        if (key === "loc" || key === "range") continue;
        const child = node[key];
        if (child && typeof child === "object") walkCollect(child, node, nextName, nextFn, nextInside);
      }
    };
    walkCollect(m.program, null, "<top>", null, false);
  };

  for (const file of entryFiles) collectFile(file, null, true);
  const keysByFile = new Map();
  for (const key of reachKeys) {
    const at = key.lastIndexOf(" ");
    const file = key.slice(0, at);
    const name = key.slice(at + 1);
    if (own.has(file)) continue;
    if (!keysByFile.has(file)) keysByFile.set(file, new Set());
    keysByFile.get(file).add(name);
  }
  for (const [file, names] of keysByFile) {
    if (file.startsWith("src/")) {
      const allowed = new Set([...names].filter((name) => !webKeys.has(`${file} ${name}`)));
      if (!allowed.size) continue;
      collectFile(file, allowed, false);
    } else {
      collectFile(file, names, false);
    }
  }
  return { locations: out, excludedFiles, problems, entryFiles };
}

/** Assign IDs independent of line numbers and deduplicate equal locations. */
function assignIds(languages) {
  const all = [];
  for (const list of Object.values(languages)) for (const loc of list) all.push(loc);
  // Deterministic source order before assigning occurrences.
  all.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    return a.start - b.start || a.end - b.end;
  });
  const counts = new Map();
  for (const loc of all) {
    const full = normalizeText(loc.text);
    let shown;
    if (loc.kind === "audit" && loc.subtype === "commit") {
      shown = loc.action ?? `action-${shortHash(full)}`;
    } else if (full.length > 80) {
      shown = `${full.slice(0, 80)}…${shortHash(full)}`;
    } else {
      shown = full;
    }
    const base = `${loc.kind}:${loc.file}:${loc.fn}:${loc.subtype}:${shown}`;
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    loc.id = `${base}#${n}`;
  }
  // Deduplicate identical IDs (same kind counted once).
  const seen = new Set();
  const unique = [];
  for (const loc of all) {
    const key = `${loc.kind}\0${loc.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(loc);
  }
  return unique;
}

function validateConfig(project, config) {
  const problems = [];
  for (const key of ["except", "together"]) {
    if (!Array.isArray(config[key] ?? [])) problems.push(`設定: ${key} は配列にする`);
  }
  for (const e of config.except ?? []) {
    if (!e?.reason || !String(e.reason).trim()) problems.push("設定: except に理由がない");
    if (!e?.id && !e?.text) problems.push("設定: except に id か text がない");
  }
  for (const g of config.together ?? []) {
    if (!g?.reason || !String(g.reason).trim()) problems.push("設定: together に理由がない");
    if (!Array.isArray(g?.ids) || !g.ids.length) problems.push("設定: together に ids がない");
    if (!Array.isArray(g?.with) || (!g.with.length && (g.ids?.length ?? 0) < 2)) {
      problems.push("設定: together に一緒に外す相手（with）がない");
    }
    for (const file of g?.tests ?? []) {
      if (!/^test\/[^/]+\.test\.mjs$/.test(file) || !existsSync(join(project.root, file))) {
        problems.push(`設定: together の tests にある試験がない: ${file}`);
      }
    }
  }
  for (const rule of config.authz?.unresolved ?? []) {
    if (!rule?.reason || !String(rule.reason).trim()) problems.push("設定: authz.unresolved に理由がない");
    if (!rule?.file && !rule?.text) problems.push("設定: authz.unresolved に file か text がない");
  }
  return problems;
}

/**
 * Resolve double guards. `ids` are the places that nothing notices on their own;
 * `with` names the other guard as a place ID or as { file, from, to }.
 */
export function resolveTogether(project, locations, groups) {
  const problems = [];
  const byId = new Map(locations.map((loc) => [loc.id, loc]));
  const owned = new Set();
  for (const group of groups) {
    group._matched = [];
    group._extra = [];
    for (const id of group.ids ?? []) {
      if (!byId.has(id)) problems.push(`使われていない二重の守り: ${id}`);
      else if (byId.get(id).status === "exception") problems.push(`例外と二重の守りの両方にある: ${id}`);
      else if (owned.has(id)) problems.push(`二重の守りが重なっている: ${id}`);
      else { owned.add(id); group._matched.push(id); }
    }
    for (const other of group.with ?? []) {
      if (typeof other === "string") {
        const loc = byId.get(other);
        if (!loc?.edits?.length) problems.push(`二重の守りの相手がない: ${other}`);
        else group._extra.push(loc);
        continue;
      }
      const text = project.fileSet.has(other?.file) ? project.moduleOf(other.file).text : "";
      const at = other?.from ? text.indexOf(other.from) : -1;
      if (at < 0 || text.indexOf(other.from, at + 1) >= 0 || typeof other.to !== "string") {
        problems.push(`二重の守りの相手が1か所に決まらない: ${other?.file} ${other?.from}`);
        continue;
      }
      group._extra.push({
        id: `${other.file}:${other.from}`,
        edits: [{ file: other.file, start: at, end: at + other.from.length, to: other.to }],
      });
    }
  }
  return problems;
}

/** Collect every location and the auxiliary operation inventory. */
export function collectAll(root, config = {}) {
  const project = createProject(root);
  const srcFiles = project.files.filter((f) => f.startsWith("src/") && isCode(f));
  const localFiles = project.files.filter((f) => f.startsWith("local/") && isCode(f));
  const allCodeFiles = [...srcFiles, ...localFiles];
  const model = buildScopeModel(project, allCodeFiles);

  const authz = collectAuthz(project, model, srcFiles, config);
  const audit = collectAudit(project, model, allCodeFiles, srcFiles, localFiles);
  const stop = collectStop(project, config, model, allCodeFiles);
  const locations = assignIds({ authz: authz.locations, audit: audit.locations, stop: stop.locations });
  const problems = [
    ...validateConfig(project, config),
    ...authz.problems,
    ...audit.problems,
    ...stop.problems,
  ];

  // Validate exceptions and together groups against the collected list.
  const exceptInput = config.except ?? [];
  const usedExcept = new Set();
  for (const loc of locations) {
    const idx = exceptInput.findIndex((e) => {
      if (!e?.reason) return false;
      if (e.id) return loc.id === e.id;
      if (e.text && locFileMatches(loc, e) && loc.text.includes(e.text)) return true;
      return false;
    });
    if (idx >= 0) {
      usedExcept.add(idx);
      loc.status = "exception";
      loc.reason = exceptInput[idx].reason;
    }
  }
  exceptInput.forEach((e, i) => {
    if (!usedExcept.has(i)) problems.push(`使われていない例外: ${e.id ?? e.text}`);
  });
  problems.push(...resolveTogether(project, locations, config.together ?? []));

  for (const loc of locations) delete loc._key;
  return {
    project,
    locations,
    guardFunctions: authz.guardFunctions,
    refusalHelpers: authz.refusalHelpers,
    excludedFiles: stop.excludedFiles,
    entryFiles: stop.entryFiles,
    problems,
  };
}

function locFileMatches(loc, e) {
  return !e.file || e.file === loc.file;
}

export function sqlLocations(locations) {
  return locations.filter((l) => l.kind === "authz" && l.sql);
}

export function configProblemsForUnusedExcept(config, locations) {
  const problems = [];
  for (const e of config.except ?? []) {
    const hit = locations.some((loc) => (e.id && loc.id === e.id)
      || (e.text && locFileMatches(loc, e) && loc.text.includes(e.text)));
    if (!hit) problems.push(`使われていない例外: ${e.id ?? e.text}`);
  }
  return problems;
}

export function normalizeIdText(text) {
  return normalizeText(text);
}

/** Compare the current location keys with a results.json location list. */
export function diffLocationLists(currentKeys, oldLocations) {
  const oldSet = new Set((oldLocations ?? []).map((l) => `${l.kind}\0${l.id}`));
  const currentSet = new Set(currentKeys);
  const added = currentKeys.filter((k) => !oldSet.has(k)).map((k) => k.replace("\0", " "));
  const removed = [...oldSet].filter((k) => !currentSet.has(k)).map((k) => k.replace("\0", " "));
  return { added, removed };
}
