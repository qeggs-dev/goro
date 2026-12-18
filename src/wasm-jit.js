/**
 * GORO numeric Wasm JIT backend.
 *
 * It intentionally compiles only a small, statically proven numeric subset:
 * numbers, arithmetic, comparisons, locals, if/else, ternary and direct
 * self-recursion. There are no loops, objects, calls to other functions, or
 * channel operations in compiled code, so a JIT entry always returns without
 * needing the scheduler or a deoptimization frame. Any mismatch falls back to
 * the interpreter; the interpreter remains the semantic oracle.
 */

const F64 = 0x7c;
const I32 = 0x7f;

const OP = {
  block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b, br: 0x0c, br_if: 0x0d,
  return: 0x0f, call: 0x10, drop: 0x1a,
  local_get: 0x20, local_set: 0x21, local_tee: 0x22, global_get: 0x23, global_set: 0x24,
  i32_const: 0x41, f64_const: 0x44,
  i32_eqz: 0x45, i32_add: 0x6a, i32_and: 0x71,
  f64_eq: 0x61, f64_ne: 0x62, f64_lt: 0x63, f64_gt: 0x64, f64_le: 0x65, f64_ge: 0x66,
  f64_neg: 0x9a, f64_add: 0xa0, f64_sub: 0xa1, f64_mul: 0xa2, f64_div: 0xa3,
};

class JitUnsupported extends Error {}

function uleb(value) {
  let n = Number(value) >>> 0;
  const out = [];
  do {
    let byte = n & 0x7f;
    n >>>= 7;
    if (n !== 0) byte |= 0x80;
    out.push(byte);
  } while (n !== 0);
  return out;
}

function sleb(value) {
  let n = Number(value) | 0;
  const out = [];
  while (true) {
    const byte = n & 0x7f;
    n >>= 7;
    const done = (n === 0 && (byte & 0x40) === 0) || (n === -1 && (byte & 0x40) !== 0);
    out.push(done ? byte : byte | 0x80);
    if (done) break;
  }
  return out;
}

function f64Bytes(value) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Number(value), true);
  return [0x44, view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3), view.getUint8(4), view.getUint8(5), view.getUint8(6), view.getUint8(7)];
}

function vec(items) {
  return [...uleb(items.length), ...items.flat()];
}

function section(id, payload) {
  return [id, ...uleb(payload.length), ...payload];
}

function textBytes(text) {
  const bytes = [...new TextEncoder().encode(text)];
  return [...uleb(bytes.length), ...bytes];
}

function listAlwaysReturns(statements) {
  for (const statement of statements) if (statementAlwaysReturns(statement)) return true;
  return false;
}

function statementAlwaysReturns(statement) {
  if (!statement) return false;
  if (statement.type === "ReturnStatement") return true;
  if (statement.type === "BlockStatement") return listAlwaysReturns(statement.body);
  if (statement.type === "IfStatement") return Boolean(statement.alternate) && statementAlwaysReturns(statement.consequent) && statementAlwaysReturns(statement.alternate);
  return false;
}

function fail(message) {
  throw new JitUnsupported(message);
}

/** Last numeric-JIT rejection reason. Useful in tests and diagnostics. */
export const jitDiagnostics = { lastError: null };

const COMPARE_OPS = new Map([
  ["<", OP.f64_lt], ["<=", OP.f64_le], [">", OP.f64_gt], [">=", OP.f64_ge],
  ["==", OP.f64_eq], ["===", OP.f64_eq], ["!=", OP.f64_ne], ["!==", OP.f64_ne],
]);

const ARITH_OPS = new Map([
  ["+", OP.f64_add], ["-", OP.f64_sub], ["*", OP.f64_mul], ["/", OP.f64_div],
]);

class WasmNumericCompiler {
  constructor(unit) {
    this.unit = unit;
    this.ast = unit.ast;
    this.arity = this.ast.params.length;
    this.code = [];
    this.scopes = [];
    this.condTemp = this.arity;
    this.nextLocal = this.arity + 1;
    this.selfName = this.ast.id?.name ?? (this.ast.type === "FunctionDeclaration" ? unit.name : null);
  }

  emit(...bytes) { for (const byte of bytes) this.code.push(byte); }
  emitU(opcode, value) { this.emit(opcode, ...uleb(value)); }
  emitI32(value) { this.emit(OP.i32_const, ...sleb(value)); }
  emitF64(value) { this.emit(...f64Bytes(value)); }
  pushScope() { this.scopes.push(new Map()); }
  popScope() { this.scopes.pop(); }
  declare(name, index, kind = "let") {
    const scope = this.scopes[this.scopes.length - 1];
    if (scope.has(name)) fail(`duplicate local ${name}`);
    scope.set(name, { index, kind });
  }
  resolve(name) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (this.scopes[i].has(name)) return this.scopes[i].get(name);
    }
    return null;
  }
  allocLocal() { return this.nextLocal++; }

  emitTruthinessFromTop() {
    this.emit(OP.local_set, ...uleb(this.condTemp));
    this.emit(OP.local_get, ...uleb(this.condTemp), 0x44, 0, 0, 0, 0, 0, 0, 0, 0, OP.f64_ne);
    this.emit(OP.local_get, ...uleb(this.condTemp), OP.local_get, ...uleb(this.condTemp), OP.f64_eq, OP.i32_and);
  }

  compile() {
    // Wasm global 0 counts every entry, including wasm-internal recursion.
    this.emit(OP.global_get, 0, OP.i32_const, 1, OP.i32_add, OP.global_set, 0);

    this.pushScope();
    for (let i = 0; i < this.ast.params.length; i++) {
      const param = this.ast.params[i];
      this.declare(param.name, i, "let");
    }
    this.pushScope();
    this.compileStatements(this.ast.body.body);
    this.popScope();
    this.popScope();
  }

  compileStatements(statements) { for (const statement of statements) this.compileStatement(statement); }

  compileStatement(node) {
    switch (node.type) {
      case "EmptyStatement":
        return;
      case "BlockStatement":
        this.pushScope();
        this.compileStatements(node.body);
        this.popScope();
        return;
      case "ExpressionStatement":
        this.compileExpressionStatement(node.expression);
        return;
      case "VariableDeclaration":
        this.compileVariableDeclaration(node);
        return;
      case "ReturnStatement":
        if (!node.argument) fail("bare return is not numeric");
        this.emitValue(node.argument);
        this.emit(OP.return);
        return;
      case "IfStatement":
        this.emitCondition(node.test);
        this.emit(OP.if, 0x40);
        this.compileStatement(node.consequent);
        if (node.alternate) {
          this.emit(OP.else);
          this.compileStatement(node.alternate);
        }
        this.emit(OP.end);
        return;
      default:
        fail(`statement ${node.type} is outside the numeric JIT subset`);
    }
  }

  compileVariableDeclaration(node) {
    for (const declarator of node.declarations) {
      if (declarator.id.type !== "Identifier" || !declarator.init) fail("JIT declarations need identifier + initializer");
      this.emitValue(declarator.init);
      const local = this.allocLocal();
      this.declare(declarator.id.name, local, node.kind);
      this.emit(OP.local_set, ...uleb(local));
    }
  }

  compileExpressionStatement(expr) {
    if (expr.type === "SequenceExpression") {
      for (const item of expr.expressions) this.compileExpressionStatement(item);
      return;
    }
    if (expr.type === "UpdateExpression") {
      this.compileUpdateStatement(expr);
      return;
    }
    if (isBooleanExpression(expr)) {
      this.emitCondition(expr);
      this.emit(OP.drop);
      return;
    }
    this.emitValue(expr);
    this.emit(OP.drop);
  }

  compileUpdateStatement(node) {
    if (node.argument.type !== "Identifier") fail("JIT update targets must be identifiers");
    const binding = this.resolve(node.argument.name);
    if (!binding) fail("JIT update target is not a local");
    if (binding.kind === "const") fail("update of a const local must stay interpreted");
    const local = binding.index;
    const delta = node.operator === "++" ? 1 : -1;
    this.emit(OP.local_get, ...uleb(local));
    this.emitF64(delta);
    this.emit(OP.f64_add);
    this.emit(OP.local_set, ...uleb(local));
  }

  emitCondition(node) {
    if (node.type === "Literal" && typeof node.value === "boolean") {
      this.emitI32(node.value ? 1 : 0);
      return;
    }
    if (node.type === "UnaryExpression" && node.operator === "!") {
      this.emitCondition(node.argument);
      this.emit(OP.i32_eqz);
      return;
    }
    if (node.type === "BinaryExpression" && COMPARE_OPS.has(node.operator)) {
      this.emitValue(node.left);
      this.emitValue(node.right);
      this.emit(COMPARE_OPS.get(node.operator));
      return;
    }
    if (node.type === "LogicalExpression" && (node.operator === "&&" || node.operator === "||")) {
      this.emitCondition(node.left);
      this.emit(OP.if, 0x7f);
      if (node.operator === "&&") {
        this.emitCondition(node.right);
      } else {
        this.emitI32(1);
        this.emit(OP.else);
        this.emitCondition(node.right);
        this.emit(OP.end);
        return;
      }
      this.emit(OP.else);
      this.emitI32(0);
      this.emit(OP.end);
      return;
    }
    this.emitValue(node);
    this.emitTruthinessFromTop();
  }

  emitValue(node) {
    switch (node.type) {
      case "Literal":
        if (typeof node.value !== "number") fail("non-number literal in numeric JIT");
        this.emitF64(node.value);
        return;
      case "Identifier": {
        const binding = this.resolve(node.name);
        if (!binding) fail(`unresolved identifier ${node.name}`);
        this.emit(OP.local_get, ...uleb(binding.index));
        return;
      }
      case "UnaryExpression":
        if (node.operator === "-") {
          this.emitValue(node.argument);
          this.emit(OP.f64_neg);
          return;
        }
        if (node.operator === "+") {
          this.emitValue(node.argument);
          return;
        }
        fail(`unary ${node.operator} is not numeric`);
        return;
      case "BinaryExpression": {
        const opcode = ARITH_OPS.get(node.operator);
        if (!opcode) fail(`binary ${node.operator} is not in numeric JIT`);
        this.emitValue(node.left);
        this.emitValue(node.right);
        this.emit(opcode);
        return;
      }
      case "ConditionalExpression":
        this.emitCondition(node.test);
        this.emit(OP.if, F64);
        this.emitValue(node.consequent);
        this.emit(OP.else);
        this.emitValue(node.alternate);
        this.emit(OP.end);
        return;
      case "AssignmentExpression": {
        if (node.left.type !== "Identifier") fail("JIT assignment targets must be identifiers");
        const binding = this.resolve(node.left.name);
        if (!binding) fail("JIT assignment target is not local");
        if (binding.kind === "const") fail("assignment to a const local must stay interpreted");
        const local = binding.index;
        if (node.operator === "=") {
          this.emitValue(node.right);
          this.emit(OP.local_tee, ...uleb(local));
          return;
        }
        const compound = node.operator.slice(0, -1);
        const opcode = ARITH_OPS.get(compound);
        if (!node.operator.endsWith("=") || !opcode) fail(`assignment ${node.operator} is outside numeric JIT`);
        this.emit(OP.local_get, ...uleb(local));
        this.emitValue(node.right);
        this.emit(opcode);
        this.emit(OP.local_tee, ...uleb(local));
        return;
      }
      case "UpdateExpression": {
        if (node.argument.type !== "Identifier") fail("JIT update targets must be identifiers");
        const binding = this.resolve(node.argument.name);
        if (!binding) fail("JIT update target is not local");
        if (binding.kind === "const") fail("update of a const local must stay interpreted");
        const local = binding.index;
        if (node.prefix) {
          this.compileUpdateStatement(node);
          this.emit(OP.local_get, ...uleb(local));
          return;
        }
        const old = this.allocLocal();
        this.emit(OP.local_get, ...uleb(local), OP.local_set, ...uleb(old));
        this.compileUpdateStatement(node);
        this.emit(OP.local_get, ...uleb(old));
        return;
      }
      case "CallExpression": {
        if (node.callee.type !== "Identifier" || node.callee.name !== this.selfName) fail("only direct self-recursion is JIT-able");
        if (this.resolve(node.callee.name)) fail("self name is shadowed by a local");
        if (node.arguments.length !== this.arity) fail("recursive call arity mismatch");
        for (const argument of node.arguments) if (argument.type === "SpreadElement") fail("spread is not JIT-able");
        for (const argument of node.arguments) this.emitValue(argument);
        this.emit(OP.call, 0);
        return;
      }
      default:
        fail(`expression ${node.type} is outside the numeric JIT subset`);
    }
  }

  finish() {
    const extraFloat = this.nextLocal - this.arity - 1;
    const locals = extraFloat > 0
      ? [2, 1, I32, ...uleb(extraFloat), F64]
      : [1, 1, I32];
    const body = [...locals, ...this.code, OP.end];

    const typePayload = [1, 0x60, ...uleb(this.arity), ...new Array(this.arity).fill(F64), 1, F64];
    const functionPayload = [1, 0];
    const globalPayload = [1, I32, 1, OP.i32_const, 0, OP.end];
    const exportPayload = vec([
      [...textBytes("main"), 0, 0],
      [...textBytes("calls"), 3, 0],
    ]);
    const codePayload = vec([[...uleb(body.length), ...body]]);

    return new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ...section(1, typePayload),
      ...section(3, functionPayload),
      ...section(6, globalPayload),
      ...section(7, exportPayload),
      ...section(10, codePayload),
    ]);
  }
}

function isBooleanExpression(node) {
  if (node.type === "Literal") return typeof node.value === "boolean";
  if (node.type === "UnaryExpression" && node.operator === "!") return true;
  if (node.type === "BinaryExpression") return COMPARE_OPS.has(node.operator);
  if (node.type === "LogicalExpression") return node.operator === "&&" || node.operator === "||";
  return false;
}

/**
 * Compile a hot GORO function unit to a WebAssembly instance, or return null
 * when the function is outside the numeric subset. Never modifies the unit.
 */
export function compileNumericUnit(unit) {
  jitDiagnostics.lastError = null;
  try {
    const ast = unit?.ast;
    if (!ast || (ast.type !== "FunctionDeclaration" && ast.type !== "FunctionExpression")) return null;
    if (ast.async || ast.generator) return null;
    if (!ast.body || ast.body.type !== "BlockStatement") return null;
    if (ast.params.length > 0 && ast.params.some((p) => p.type !== "Identifier")) return null;
    const paramNames = ast.params.map((p) => p.name);
    if (new Set(paramNames).size !== paramNames.length) return null;
    if (!listAlwaysReturns(ast.body.body)) return null;
    if (typeof WebAssembly === "undefined") return null;

    const compiler = new WasmNumericCompiler(unit);
    compiler.compile();
    const bytes = compiler.finish();
    const module = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(module, {});
    const exported = instance.exports;
    if (typeof exported.main !== "function" || !exported.calls) return null;
    return {
      name: unit.name || "anonymous",
      arity: compiler.arity,
      exports: exported,
      bytes,
      entries: 0,
    };
  } catch (error) {
    jitDiagnostics.lastError = error?.message ?? String(error);
    if (error instanceof JitUnsupported) return null;
    if (error instanceof WebAssembly.CompileError || error instanceof WebAssembly.LinkError) return null;
    throw error;
  }
}
