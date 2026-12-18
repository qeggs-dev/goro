import test from "node:test";
import assert from "node:assert/strict";
import { output, execute, executionError } from "./helpers.js";

test("go() spawns a goroutine and channels wake a blocked receiver", () => {
  assert.equal(output(`
    const ch = new Channel(1);
    const done = new Channel(0);
    go(function () { print("worker", ch.recv().value); done.send(true); });
    ch.send(42);
    done.recv();
    print("main");
  `), "worker 42\nmain");
});

test("an unbuffered channel is a rendezvous and blocks only the sender", () => {
  assert.equal(output(`
    const ch = new Channel(0);
    const done = new Channel(0);
    const log = [];
    go(function () {
      log.push("receiver-before");
      const r = ch.recv();
      log.push("receiver-got:" + r.value);
      done.send(true);
    });
    log.push("main-before");
    ch.send("x");
    log.push("main-after");
    done.recv();
    print(log.join("|"));
  `), "main-before|receiver-before|receiver-got:x|main-after");
});

test("a full buffered channel parks the sender until a receive frees a slot", () => {
  assert.equal(output(`
    const ch = new Channel(2);
    ch.send(1); ch.send(2); print("filled");
    go(function () { print("recv", ch.recv().value); });
    ch.send(3); print("sent3");
    print("pop", ch.recv().value);
  `), "filled\nrecv 1\nsent3\npop 2");
});

test("trySend/tryRecv never block", () => {
  assert.equal(output(`
    const ch = new Channel(2);
    print(ch.trySend(1), ch.trySend(2), ch.trySend(3));
    let r = ch.tryRecv(); print(r.value, r.ok);
    r = ch.tryRecv(); print(r.value, r.ok);
    print(ch.tryRecv());
  `), "true true false\n1 true\n2 true\nnull");
});

test("close drains buffered values, returns ok=false, and rejects later sends", () => {
  assert.equal(output(`
    const ch = new Channel(2);
    ch.send("a"); ch.send("b"); ch.close();
    let r = ch.recv(); print(r.value, r.ok);
    r = ch.recv(); print(r.value, r.ok);
    r = ch.recv(); print(r.value, r.ok);
    try { ch.send("x"); } catch (e) { print(e.message); }
    try { ch.close(); } catch (e) { print(e.message); }
  `), "a true\nb true\nundefined false\nsend on closed channel\nclose of closed channel");
});

test("close wakes goroutines blocked in receive with ok=false", () => {
  assert.equal(output(`
    const ch = new Channel(0);
    const done = new Channel(0);
    go(function () { const r = ch.recv(); print("wake", r.value, r.ok); done.send(true); });
    sleep(5);
    ch.close();
    done.recv();
  `), "wake undefined false");
});

test("close wakes a goroutine blocked in send with an error", () => {
  assert.equal(output(`
    const ch = new Channel(0);
    const done = new Channel(1);
    let message = "";
    go(function () {
      try { ch.send(1); } catch (e) { message = e.message; }
      done.send(true);
    });
    sleep(1);
    ch.close();
    done.recv();
    print(message);
  `), "send on closed channel");
});

test("select picks a ready case, supports default, send cases and blocking", () => {
  assert.equal(output(`
    const a = new Channel(1), b = new Channel(1);
    a.send("A");
    let r = select([{ recv: a }, { recv: b }, { default: true }]);
    print(r.index, r.kind, r.value);
    r = select([{ recv: b }, { default: true }]);
    print(r.index, r.kind);
  `), "0 recv A\n1 default");
  assert.equal(output(`
    const a = new Channel(0), b = new Channel(0);
    go(function () { sleep(10); b.send("lateB"); });
    const r = select([{ recv: a }, { recv: b }]);
    print(r.index, r.kind, r.value);
  `), "1 recv lateB");
  assert.equal(output(`
    const ch = new Channel(0);
    go(function () { print("got", ch.recv().value); });
    const r = select([{ send: ch, value: 9 }]);
    print(r.index, r.kind);
  `), "got 9\n0 send");
});

test("select chooses roughly uniformly among simultaneously ready cases", () => {
  assert.equal(output(`
    const a = new Channel(1), b = new Channel(1);
    a.send(1); b.send(1);
    let ca = 0, cb = 0;
    for (let i = 0; i < 200; i++) {
      const r = select([{ recv: a }, { recv: b }]);
      if (r.index === 0) { ca++; a.send(1); } else { cb++; b.send(1); }
    }
    print(ca > 50 && cb > 50, ca + cb);
  `), "true 200");
});

test("sleep uses virtual time and wakes timers in deadline order", () => {
  const result = execute(`
    const done = new Channel(0);
    function ticker(name, delay, n) {
      for (let i = 1; i <= n; i++) { sleep(delay); print(name, i); }
      done.send(true);
    }
    go(ticker, "A", 10, 3);
    go(ticker, "B", 15, 2);
    done.recv(); done.recv();
  `);
  assert.equal(result.error, null);
  assert.equal(result.output, "A 1\nB 1\nA 2\nB 2\nA 3\n");
  assert.equal(result.scheduler.now, 30);
});

test("deadlock is reported when all goroutines are asleep", () => {
  const error = executionError(`const ch = new Channel(0); ch.recv();`);
  assert.equal(error.name, "GoroDeadlockError");
  assert.match(error.message, /deadlock/);
  assert.match(error.message, /channel receive/);
  const emptySelect = executionError(`select([]);`);
  assert.equal(emptySelect.name, "GoroDeadlockError");
  assert.match(emptySelect.message, /select/);
});

test("a CPU-bound goroutine is time-sliced, not allowed to starve another", () => {
  assert.equal(output(`
    const done = new Channel(0);
    const log = [];
    go(function () { log.push("worker"); done.send(true); });
    let i = 0;
    while (i < 20000) { i++; }
    log.push("main");
    done.recv();
    print(log.indexOf("worker") < log.indexOf("main"));
  `, { maxSteps: 1000000 }), "true");
});

test("yieldNow rotates runnable goroutines", () => {
  assert.equal(output(`
    const done = new Channel(0); const log = [];
    go(function () { log.push("A1"); yieldNow(); log.push("A2"); done.send(true); });
    go(function () { log.push("B1"); yieldNow(); log.push("B2"); done.send(true); });
    done.recv(); done.recv();
    print(log.join(" "));
  `), "A1 B1 A2 B2");
});

test("main returning ends the program even with runnable goroutines (Go semantics)", () => {
  assert.equal(output(`
    go(function () { print("child"); });
    print("main");
  `), "main");
});

test("an uncaught error in a goroutine stops the scheduler with its goroutine id", () => {
  const result = execute(`
    const ch = new Channel(0);
    go(function () { throw new Error("boom"); });
    ch.recv();
  `);
  assert.ok(result.error);
  assert.equal(result.error.name, "GoroUncaughtError");
  assert.match(result.error.message, /Uncaught Error: boom/);
  assert.match(result.error.message, /goroutine 2/);
  assert.equal(result.error.goroutineId, 2);
});

test("go(fn, ...args) builtin form works for anonymous functions", () => {
  assert.equal(output(`
    const ch = new Channel(1);
    go(function (x) { ch.send(x * 2); }, 21);
    print(ch.recv().value);
  `), "42");
});
