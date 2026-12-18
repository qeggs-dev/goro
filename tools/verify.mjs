import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runSource, runFile } from "../src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    const detail = await fn();
    passed++;
    process.stdout.write(`PASS ${String(passed).padStart(2, "0")} ${name}${detail ? ` — ${detail}` : ""}\n`);
  } catch (error) {
    failed++;
    process.stdout.write(`FAIL     ${name}\n`);
    console.error(error?.stack ?? error);
  }
}

function run(source, options = {}) {
  return runSource(source, { maxSteps: 2_000_000, ...options });
}

await check("project baseline: MIT, Qeggs, docs and only acorn as a dependency", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.author, "Qeggs");
  assert.deepEqual(Object.keys(pkg.dependencies), ["acorn"]);
  assert.match(pkg.description, /feasibility|proof of concept/i, "package description must state the feasibility-only scope");
  assert.match(readFileSync(path.join(ROOT, "README.md"), "utf8"), /可行性验证（proof of concept）/, "README must lead with the feasibility-only positioning");
  assert.match(readFileSync(path.join(ROOT, "LICENSE"), "utf8"), /Copyright \(c\) 2026 Qeggs/);
  for (const file of ["README.md", "docs/language.md", "docs/concurrency.md", "docs/architecture.md", "docs/jit.md", "docs/references.md", "docs/boundaries.md", "docs/verification.md"]) {
    assert.ok(existsSync(path.join(ROOT, file)), `missing ${file}`);
  }
  return `acorn ${pkg.dependencies.acorn}`;
});

await check("bytecode VM: closures, destructuring and exceptions", () => {
  const result = run(`
    function make(x) { return y => x + y; }
    const add5 = make(5);
    let fns = [];
    for (let i = 0; i < 3; i++) fns.push(() => i);
    const [a, , ...rest] = [10, 20, 30, 40];
    let caught = "none";
    try { throw new RangeError("bad"); } catch (e) { caught = e.name + ":" + (e instanceof Error); }
    print(add5(2), fns[0](), fns[1](), fns[2](), a, rest.join("-"), caught);
  `);
  assert.equal(result.error, null);
  assert.equal(result.output, "7 0 1 2 10 30-40 RangeError:true\n");
  return "output matches";
});

await check("Go-style concurrency: goroutines, buffered channel, close, select, sleep", () => {
  const result = run(`
    const jobs = new Channel(2);
    const done = new Channel(0);
    const log = [];
    go(function () {
      while (true) {
        const j = jobs.recv();
        if (!j.ok) break;
        log.push("job:" + j.value);
      }
      done.send(true);
    });
    go(function () {
      sleep(5);
      jobs.send(7);
      jobs.close();
    });
    done.recv();
    // Receiving from a closed channel is immediately ready in select.
    const closed = select([{ recv: jobs }]);
    const fallback = select([{ recv: new Channel(1) }, { default: true }]);
    print(log.join(","), closed.kind === "recv" && closed.ok === false, fallback.kind === "default");
  `);
  assert.equal(result.error, null);
  assert.equal(result.output, "job:7 true true\n");
  assert.equal(result.scheduler.now, 5);
  assert.ok(result.scheduler.goroutines.length >= 3);
  return "virtual time=5, 3 goroutines";
});

await check("deadlock is diagnosed instead of hanging", () => {
  const result = run(`const c = new Channel(0); c.recv();`);
  assert.ok(result.error);
  assert.equal(result.error.name, "GoroDeadlockError");
  assert.match(result.error.message, /all goroutines are asleep - deadlock!/);
  return result.error.message;
});

await check("numeric JIT: fib(20) output equals interpreter and wasm is actually used", () => {
  const source = "function fib(n) { if (n < 2) return n; return fib(n - 1) + fib(n - 2); } print(fib(20));";
  const interpreted = run(source, { jit: false, maxSteps: 3_000_000 });
  const jitted = run(source, { jit: true, jitThreshold: 8, maxSteps: 3_000_000 });
  assert.equal(interpreted.error, null);
  assert.equal(jitted.error, null);
  assert.equal(interpreted.output, "6765\n");
  assert.equal(jitted.output, interpreted.output);
  assert.equal(jitted.jit.compilations, 1);
  assert.ok(jitted.jit.compiled.includes("fib/1"));
  assert.ok(jitted.jit.executions > 0);
  assert.ok(jitted.jit.wasmEntries > 1000);
  assert.ok(jitted.jit.wasmEntries > jitted.jit.executions);
  assert.ok(jitted.steps < interpreted.steps / 50);
  assert.ok(jitted.steps < 1000);
  assert.ok(interpreted.steps > 300000);
  return `steps ${interpreted.steps} → ${jitted.steps}, wasmEntries=${jitted.jit.wasmEntries}, executions=${jitted.jit.executions}`;
});

await check("JIT guard falls back for non-number arguments", () => {
  const source = `
    function add(a, b) { return a + b; }
    print(add(1, 2)); print(add(3, 4));
    for (let i = 0; i < 4; i++) print(add(i, 10));
    print(add("z", 1));
    print(add(5, 6));
  `;
  const jitted = run(source, { jitThreshold: 2 });
  assert.equal(jitted.error, null);
  assert.equal(jitted.output, "3\n7\n10\n11\n12\n13\nz1\n11\n");
  assert.ok(jitted.jit.compilations >= 1);
  assert.ok(jitted.jit.guardMisses >= 1);
  assert.ok(jitted.jit.executions >= 5);
  return `guardMisses=${jitted.jit.guardMisses}`;
});

await check("all examples run (deadlock example fails as documented)", () => {
  const hello = runFile(path.join(ROOT, "examples", "hello.js"));
  assert.equal(hello.error, null);
  assert.match(hello.output, /fib\(10\) = 55/);
  assert.match(hello.output, /Go-style concurrency/);

  const ping = runFile(path.join(ROOT, "examples", "ping-pong.js"));
  assert.equal(ping.error, null);
  assert.equal(ping.output, "worker 1\nmain 2\nworker 3\nmain 4\nworker 5\nmain 6\n");

  const fan = runFile(path.join(ROOT, "examples", "fan-in.js"));
  assert.equal(fan.error, null);
  assert.match(fan.output, /total 285/);
  assert.equal(fan.output.split("\n").filter((line) => line.startsWith("square ")).length, 9);

  const select = runFile(path.join(ROOT, "examples", "select.js"));
  assert.equal(select.error, null);
  assert.equal(select.output, "ready: 0 recv alpha\nno case: 1 default\nblocked: 1 recv beta\nreceiver: sent through select\nsend: 0 send\n");

  const timers = runFile(path.join(ROOT, "examples", "timers.js"));
  assert.equal(timers.error, null);
  assert.equal(timers.output, "A 1\nB 1\nA 2\nB 2\nA 3\n");

  const jitFib = runFile(path.join(ROOT, "examples", "jit-fib.js"));
  assert.equal(jitFib.error, null);
  assert.equal(jitFib.output, "fib(30) = 832040\n");
  assert.ok(jitFib.jit.compilations >= 1);

  const deadlock = runFile(path.join(ROOT, "examples", "deadlock.js"));
  assert.equal(deadlock.output, "waiting forever...\n");
  assert.equal(deadlock.error?.name, "GoroDeadlockError");
  return "6 success + 1 expected deadlock";
});

await check("public-content scan: no local paths, credentials or VM evaluation shortcuts", () => {
  const forbidden = [
    new RegExp("[A-Za-z]:\\\\"),
    new RegExp("/Users/|/home/[A-Za-z0-9_-]+/"),
    new RegExp("\\\\Administrator"),
    new RegExp("192[.]168[.]"),
    new RegExp("gho_[A-Za-z0-9]{8,}"),
    new RegExp("github_pat_[A-Za-z0-9_]{8,}"),
    new RegExp("BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY"),
  ];
  const sourceForbidden = [new RegExp("\\bnode:vm\\b"), new RegExp("\\bchild_process\\b"), new RegExp("\\bnew Function\\b"), new RegExp("\\beval\\s*\\(")];
  const skipDirs = new Set([".git", "node_modules", ".tmp"]);
  const files = [];
  function walk(dir) {
    for (const name of readdirSync(dir)) {
      if (skipDirs.has(name)) continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(full);
    }
  }
  walk(ROOT);
  for (const file of files) {
    if (path.basename(file) === "verify.mjs" || path.basename(file) === "package-lock.json") continue;
    const text = readFileSync(file, "utf8");
    for (const pattern of forbidden) assert.ok(!pattern.test(text), `${path.relative(ROOT, file)} matched ${pattern}`);
    if (path.relative(ROOT, file).replaceAll("\\", "/").startsWith("src/")) {
      for (const pattern of sourceForbidden) assert.ok(!pattern.test(text), `${path.relative(ROOT, file)} matched ${pattern}`);
    }
  }
  return `${files.length} files scanned`;
});

if (failed > 0) {
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`\nALL PASS ${passed}/${passed}\n`);
}
