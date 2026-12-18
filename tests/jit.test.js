import test from "node:test";
import assert from "node:assert/strict";
import { execute } from "./helpers.js";
import { jitDiagnostics } from "../src/wasm-jit.js";

function both(source, options = {}) {
  const interpreted = execute(source, { ...options, jit: false });
  const jitted = execute(source, { ...options, jit: true, jitThreshold: options.jitThreshold ?? 8 });
  assert.equal(interpreted.error, null, interpreted.error?.message);
  assert.equal(jitted.error, null, jitted.error?.message);
  assert.equal(jitted.output, interpreted.output);
  return { interpreted, jitted };
}

test("a hot numeric function is compiled to wasm and returns the same result", () => {
  const { interpreted, jitted } = both(`
    function fib(n) { if (n < 2) return n; return fib(n - 1) + fib(n - 2); }
    print(fib(20));
  `, { maxSteps: 3000000 });
  assert.equal(jitted.output, "6765\n");
  assert.ok(jitted.jit.compilations >= 1);
  assert.ok(jitted.jit.compiled.includes("fib/1"));
  assert.ok(jitted.jit.executions > 0);
  assert.ok(jitted.jit.wasmEntries > jitted.jit.executions);
  assert.ok(jitted.jit.wasmEntries > 1000);
  assert.ok(jitted.steps < interpreted.steps / 50, `expected fewer VM steps, got ${jitted.steps} vs ${interpreted.steps}`);
});

test("jit:false and a high hotness threshold both leave everything interpreted", () => {
  const src = `function twice(n) { return n * 2; } print(twice(21));`;
  const disabled = execute(src, { jit: false });
  assert.equal(disabled.output, "42\n");
  assert.equal(disabled.jit.enabled, false);
  assert.equal(disabled.jit.compilations, 0);
  assert.equal(disabled.jit.executions, 0);

  const cold = execute(src, { jit: true, jitThreshold: 1000 });
  assert.equal(cold.output, "42\n");
  assert.equal(cold.jit.compilations, 0);
  assert.equal(cold.jit.executions, 0);
});

test("a non-number argument misses the JIT guard and falls back to the interpreter", () => {
  const src = `
    function add(a, b) { return a + b; }
    print(add(1, 2));
    print(add(3, 4));
    for (let i = 0; i < 4; i++) print(add(i, 10));
    print(add("z", 1));
    print(add(5, 6));
  `;
  const { interpreted, jitted } = both(src, { jitThreshold: 2 });
  assert.equal(jitted.output, interpreted.output);
  assert.equal(jitted.output, "3\n7\n10\n11\n12\n13\nz1\n11\n");
  assert.ok(jitted.jit.compilations >= 1);
  assert.ok(jitted.jit.guardMisses >= 1);
  assert.ok(jitted.jit.executions >= 5);
});

test("functions outside the numeric subset fail compilation once and stay interpreted", () => {
  const src = `
    function total(n) { let s = 0; for (let i = 1; i <= n; i++) s += i; return s; }
    print(total(10)); print(total(20));
  `;
  const { interpreted, jitted } = both(src, { jitThreshold: 1 });
  assert.equal(jitted.output, "55\n210\n");
  assert.equal(jitted.jit.compilations, 0);
  assert.equal(jitted.jit.compileFailures, 1);
  assert.equal(jitted.jit.executions, 0);
  assert.ok(jitDiagnostics.lastError, "the diagnostic reason should be recorded");
  assert.equal(interpreted.jit.compileFailures, 0);
});

test("arithmetic, locals, if/else, ternary, comparisons and truthiness match the interpreter", () => {
  const src = `
    function clamp(n) { if (n < 0) return -n; return n > 10 ? 10 : n; }
    for (let i = 0; i < 8; i++) print(clamp([-5, -1, 0, 1, 9, 10, 11, 42][i]));
    function calc(n) { let a = n * 2; const b = a + 1; a -= 3; return a * b; }
    for (let i = 0; i < 6; i++) print(calc(i));
    function truthyNumber(x) { if (x) return 1; return 0; }
    print(truthyNumber(0), truthyNumber(-0), truthyNumber(1), truthyNumber(0 / 0), truthyNumber(1 / 0));
    function same(a, b) { return a === b ? 1 : 0; }
    print(same(0, -0), same(0 / 0, 0 / 0), same(1, 1));
  `;
  const { interpreted, jitted } = both(src, { jitThreshold: 3, maxSteps: 1000000 });
  const lines = jitted.output.trimEnd().split("\n");
  assert.deepEqual(lines.slice(0, 8), ["5", "1", "0", "1", "9", "10", "10", "10"]);
  assert.deepEqual(lines.slice(8, 14), ["-3", "-3", "5", "21", "45", "77"]);
  assert.equal(lines[14], "0 0 1 0 1");
  assert.equal(lines[15], "1 0 1");
  assert.ok(jitted.jit.compilations >= 3);
  assert.ok(jitted.jit.executions > 0);
});

test("factorial via direct self-recursion is compiled after warm-up", () => {
  const { jitted } = both(`
    function fact(n) { if (n <= 1) return 1; return n * fact(n - 1); }
    print(fact(10));
  `, { jitThreshold: 2 });
  assert.equal(jitted.output, "3628800\n");
  assert.equal(jitted.jit.compilations, 1);
  assert.ok(jitted.jit.wasmEntries >= 8);
});

test("logical and negated conditions in the numeric subset match the interpreter", () => {
  const { jitted } = both(`
    function band(n) {
      if (n === 5) return 4;
      if (n > 0 && n < 10) return 1;
      if (n < 0 || n > 100) return 2;
      if (!(n === 50)) return 3;
      return 9;
    }
    for (let i = 0; i < 10; i++) print(band([-5, 0, 1, 5, 9, 10, 50, 101, 5, -1][i]));
  `, { jitThreshold: 2 });
  assert.equal(jitted.output, "2\n3\n1\n4\n1\n3\n9\n2\n4\n2\n");
  assert.ok(jitted.jit.compilations >= 1);
  assert.ok(jitted.jit.executions > 0);
});

test("writing a const local is rejected by JIT eligibility so the interpreter still throws", () => {
  const { interpreted, jitted } = both(`
    function bad(n) { const c = n + 1; c = c + 1; return c; }
    let seen = "none";
    for (let i = 0; i < 5; i++) { try { bad(i); } catch (e) { seen = e.name; } }
    print(seen);
  `, { jitThreshold: 1 });
  assert.equal(interpreted.output, "TypeError\n");
  assert.equal(jitted.jit.compilations, 0);
  assert.equal(jitted.jit.compileFailures, 1);
  assert.equal(jitted.jit.executions, 0);
});

test("constructing a numeric function with new does not use the numeric JIT path", () => {
  const { interpreted, jitted } = both(`
    function Pair(a, b) { this.a = a; this.b = b; return a + b; }
    for (let i = 0; i < 5; i++) { const p = new Pair(i, 1); print(p.a, p.b); }
  `, { jitThreshold: 1 });
  assert.equal(jitted.output, interpreted.output);
  assert.equal(jitted.jit.executions, 0);
});
