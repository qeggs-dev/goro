import test from "node:test";
import assert from "node:assert/strict";
import { output, executionError, compileError, execute } from "./helpers.js";

test("arithmetic, precedence and coercion", () => {
  assert.equal(output(`print(1 + 2 * 3, (1 + 2) * 3, 2 ** 3 ** 2, 7 % 3, 10 / 4);`), "7 9 512 1 2.5");
  assert.equal(output(`print("a" + 1, "3" * 2, 1 == "1", 1 === "1", null == undefined);`), "a1 6 true false true");
  assert.equal(output(`print(0 || 5, 0 ?? 5, null ?? 5, false && 3, "a" && "b");`), "5 0 5 false b");
  assert.equal(output(`print(1 < 2 === true, 3 >= 4, 2 != "2", 2 !== "2");`), "true false false true");
});

test("typeof handles missing names and calls unlike unbound reads", () => {
  assert.equal(output(`print(typeof missingName, typeof null, typeof print, typeof 1, typeof "x");`), "undefined object function number string");
  const error = executionError(`print(missingName);`);
  assert.equal(error.name, "GoroUncaughtError");
  assert.match(error.message, /ReferenceError: missingName is not defined/);
});

test("let/const block scope, assignment and closure capture", () => {
  assert.equal(output(`
    let x = 1;
    { let x = 2; print(x); }
    print(x);
    const c = 5;
    try { c = 6; } catch (e) { print(e.name); }
    print(c);
  `), "2\n1\nTypeError\n5");
  assert.equal(output(`
    function make(x) { let n = 0; return () => { n += x; return n; }; }
    const a = make(3); const b = make(10);
    print(a(), a(), b(), a());
  `), "3 6 10 9");
});

test("for-let has a fresh per-iteration binding", () => {
  assert.equal(output(`
    const fns = [];
    for (let i = 0; i < 3; i++) fns.push(() => i);
    print(fns[0](), fns[1](), fns[2]());
    const boxed = [];
    for (let j = 0; j < 3; j++) { let copy = j * 10; boxed.push(() => copy); }
    print(boxed[0](), boxed[1](), boxed[2]());
  `), "0 1 2\n0 10 20");
});

test("functions: defaults, rest params, destructuring and recursion", () => {
  assert.equal(output(`
    function f(a, { b = 2, c = 3 } = {}, ...rest) { print(a, b, c, rest.join("-")); }
    f(1);
    f(1, { b: 5 }, 7, 8);
    function g(x = 4, y = x * 2) { return x + y; }
    print(g(), g(3));
    function fib(n) { if (n < 2) return n; return fib(n - 1) + fib(n - 2); }
    print(fib(10));
  `), "1 2 3 \n1 5 3 7-8\n12 9\n55");
});

test("arrow functions capture lexical this and arguments", () => {
  assert.equal(output(`
    const obj = { x: 10, make() { return () => this.x; } };
    const f = obj.make();
    print(f());
    function outer(a) { const inner = () => arguments[0] + 1; return inner(); }
    print(outer(41));
    function add(a) { return b => a + b; }
    print(add(2)(5));
  `), "10\n42\n7");
});

test("arrays and object literals plus common methods", () => {
  assert.equal(output(`
    const arr = [3, 1, 2];
    arr.push(4);
    print(arr.includes(2), arr.indexOf(3), arr.slice(1).join(","), arr.pop());
    const obj = { a: 1, b: 2, f(x) { return this.a + x; } };
    print(obj.f(4), Object.keys(obj).join(","));
    print(Object.values(obj).slice(0, 2).join("/"), Object.entries({ q: 9 })[0].join(":"));
    print([1, 2].concat([3, 4]).join("-"), "  a,b,c  ".trim().split(",").join("|"));
  `), "true 0 1,2,4 4\n5 a,b,f\n1/2 q:9\n1-2-3-4 a|b|c");
});

test("destructuring declarations and assignment expressions", () => {
  assert.equal(output(`
    const { a, b: renamed = 7 } = { a: 10 };
    const [x, , ...rest] = [1, 2, 3, 4];
    print(a, renamed, x, rest.join(","));
    let n = 1; n += 2; n *= 4; print(n);
    const o = { v: 1 }; o.v += 5; o["w"] = 9; print(o.v, o.w);
    let i = 0; print(i++, i, ++i, i--, i);
  `), "10 7 1 3,4\n12\n6 9\n0 1 2 2 1");
});

test("control flow: while, do-while, for, for-of, switch, break and continue", () => {
  assert.equal(output(`
    let sum = 0;
    for (let i = 0; i < 6; i++) { if (i === 2) continue; if (i === 5) break; sum += i; }
    print(sum);
    let j = 0; do { j++; } while (j < 3); print(j);
    let k = 0; while (k < 2) k++; print(k);
    let doubled = []; for (const v of [1, 2, 3]) doubled.push(v * 2); print(doubled.join("-"));
    switch (2) { case 1: print("one"); break; case 2: print("two"); case 3: print("three"); break; default: print("x"); }
    switch (99) { case 1: print("bad"); break; default: print("fallback"); }
  `), "8\n3\n2\n2-4-6\ntwo\nthree\nfallback");
});

test("break/continue leave try handlers and block scopes cleanly", () => {
  assert.equal(output(`
    const kept = [];
    for (let i = 0; i < 4; i++) {
      try {
        if (i === 1) continue;
        if (i === 3) break;
        let scoped = i * 10;
        kept.push(scoped);
      } catch (e) { kept.push("wrong"); }
    }
    print(kept.join(","));
    try { throw new Error("after-loop"); } catch (e) { print(e.message); }
  `), "0,20\nafter-loop");
});

test("try/catch, throw, error objects and propagation across calls", () => {
  assert.equal(output(`
    function inner() { throw new RangeError("bad"); }
    function outer() { try { inner(); } catch (e) { print("caught", e.name, e.message, e instanceof RangeError, e instanceof Error); return "ok"; } }
    print(outer());
    try { throw "plain"; } catch (e) { print(e); }
    const notFn = 5;
    try { notFn(); } catch (e) { print(e.name); }
  `), "caught RangeError bad true true\nok\nplain\nTypeError");
  const error = executionError(`function outer() { inner(); } function inner() { throw new Error("boom"); } outer();`);
  assert.equal(error.name, "GoroUncaughtError");
  assert.match(error.message, /Uncaught Error: boom/);
  assert.deepEqual(error.goroStack, ["inner", "outer", "<main>"]);
});

test("constructors, prototypes and instanceof", () => {
  assert.equal(output(`
    function Point(x, y) { this.x = x; this.y = y; }
    Point.prototype.sum = function () { return this.x + this.y; };
    const p = new Point(2, 3);
    print(p.x, p.y, p.sum(), p instanceof Point);
    function Box(v) { this.v = v; return { v: 99 }; }
    print(new Box(1).v);
    print([] instanceof Array, new Error("x") instanceof Error);
  `), "2 3 5 true\n99\ntrue true");
});

test("strings, numbers and Math helpers", () => {
  assert.equal(output(`
    let s = "  Hello World  ";
    print(s.trim().toUpperCase(), s.includes("World"), "a,b,c".split(",").join("-"));
    print("abc".slice(1), "abc".charCodeAt(1), "x".repeat(3), "abc".padStart(5, "0"));
    print((255).toString(16), (2).toFixed(2), Number.isInteger(2), Number.isNaN("x"));
    print(Math.max(1, 5, 3), Math.floor(2.9), Math.abs(-2), parseInt("12px"), parseFloat("1.5x"));
    print(0 / 0, 1 / 0, -1 / 0, 1 / 0 === Infinity);
  `), "HELLO WORLD true a-b-c\nbc 98 xxx 00abc\nff 2.00 true false\n5 2 2 12 1.5\nNaN Infinity -Infinity true");
});

test("syntax errors are reported as GoroSyntaxError with a location", () => {
  const error = compileError(`let a = ;`);
  assert.equal(error.name, "GoroSyntaxError");
  assert.match(error.message, /at 1:\d+/);
  assert.match(compileError(`try { print(1); } finally { print(2); }`).message, /try\/finally is not supported yet/);
});

test("default run returns the main value, output lines and step count", () => {
  const result = execute(`print("x"); 40 + 2;`);
  assert.equal(result.error, null);
  assert.equal(result.value, undefined);
  assert.equal(result.output, "x\n");
  assert.ok(result.steps > 0);
});
