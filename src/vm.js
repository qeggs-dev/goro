import {
  Environment, GObject, GArray, GFunction, NativeFunction, isObject,
  getProperty, setProperty, unaryOp, binaryOp, truthy, typeOf, toStringValue,
  displayValue, makeError, isCallable,
} from "./values.js";
import { Scheduler } from "./scheduler.js";
import { installBuiltins } from "./builtins.js";
import { GoroThrow, GoroUncaughtError, GoroDeadlockError, GoroStepLimitError } from "./errors.js";
import { JitEngine } from "./jit.js";

const NO_RETURN = Symbol("goro.noReturn");

export class VM {
  constructor(options = {}) {
    this.options = options;
    this.scheduler = new Scheduler({
      maxSteps: options.maxSteps ?? 5_000_000,
      quantum: options.quantum ?? 256,
    });
    this.scheduler.vm = this;
    this.globalEnv = new Environment(null);
    this.outputText = "";
    this.outputLines = [];
    this.errorProto = null;
    this.errorPrototypes = {};
    this.globalObject = null;
    this._rngState = (options.seed ?? 0x9e3779b9) >>> 0;
    if (this._rngState === 0) this._rngState = 1;
    this.jit = new JitEngine(this, {
      threshold: options.jitThreshold ?? 32,
      enabled: options.jit !== false,
    });
    installBuiltins(this);
  }

  writeOutput(text) {
    this.outputText += text;
    this.outputLines.push(text.endsWith("\n") ? text.slice(0, -1) : text);
    this.options.onOutput?.(text);
  }

  random() {
    let x = this._rngState;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this._rngState = x >>> 0;
    return this._rngState / 0x100000000;
  }

  randomInt(n) {
    return Math.floor(this.random() * n);
  }

  makeErrorObject(name, message) {
    const proto = this.errorPrototypes[name] ?? this.errorPrototypes.Error ?? this.errorProto ?? null;
    return makeError(proto, name, message);
  }

  /** Convert an arbitrary host-side thrown value into a GORO value. */
  errorValue(error) {
    if (error instanceof GoroThrow) return error.value;
    if (error instanceof GObject) return error;
    if (error instanceof Error) {
      const name = error.name === "Error" || error.name in this.errorPrototypes ? error.name : "Error";
      return this.makeErrorObject(name, error.message ?? String(error));
    }
    if (typeof error === "string") return this.makeErrorObject("Error", error);
    return this.makeErrorObject("Error", String(error));
  }

  describeThrown(value) {
    if (value instanceof GObject) {
      const name = value.props.get("name");
      const message = value.props.get("message");
      if (name !== undefined && message !== undefined) return message ? `${name}: ${message}` : String(name);
    }
    if (typeof value === "string") return value;
    return displayValue(this, value);
  }

  makeFrame(fn, thisArg, args, isConstruct = false) {
    const chunk = fn.unit;
    const env = new Environment(fn.closureEnv);
    if (!chunk.isArrow && !chunk.isProgram) {
      env.define("arguments", new GArray(args.slice()), "const");
    }
    return {
      chunk,
      ip: 0,
      env,
      thisValue: chunk.isArrow ? fn.lexicalThis : thisArg,
      stack: [],
      handlers: [],
      args,
      isConstruct,
    };
  }

  /** Create a new runnable goroutine whose entry is fn(...args). */
  spawnFunction(fn, thisArg, args = []) {
    if (!(fn instanceof GFunction)) throw new TypeError("go expects a GORO function");
    const frame = this.makeFrame(fn, thisArg, args, false);
    return this.scheduler.createGoroutine([frame], fn.name || "goroutine");
  }

  constructValue(fn, args, g) {
    if (fn instanceof NativeFunction) {
      if (typeof fn.constructFn !== "function") throw new TypeError(`${fn.name} is not a constructor`);
      return fn.constructFn(this, args, g);
    }
    if (fn instanceof GFunction) {
      if (fn.unit.isArrow) throw new TypeError("an arrow function is not a constructor");
      const instance = new GObject(fn.prototypeObj);
      g.frames.push(this.makeFrame(fn, instance, args, true));
      return NO_RETURN;
    }
    throw new TypeError("value is not a constructor");
  }

  callValue(fn, thisArg, args, g, isConstruct = false) {
    if (fn instanceof GFunction) {
      if (!isConstruct) {
        const jitResult = this.jit.tryCall(fn, args);
        if (jitResult.hit) return jitResult.value;
      }
      g.frames.push(this.makeFrame(fn, thisArg, args, isConstruct));
      return NO_RETURN;
    }
    if (fn instanceof NativeFunction) {
      if (typeof fn.callFn !== "function") throw new TypeError(`Class constructor ${fn.name} cannot be invoked without 'new'`);
      return fn.callFn(this, thisArg, args, g);
    }
    throw new TypeError(`${displayValue(this, fn)} is not a function`);
  }

  returnFromFrame(g, value) {
    const frame = g.frames.pop();
    if (frame.isConstruct && !isObject(value)) value = frame.thisValue;
    if (g.frames.length === 0) {
      g.state = "done";
      g.result = value;
      return;
    }
    g.frames[g.frames.length - 1].stack.push(value);
  }

  handleScriptThrow(g, value, trace = null) {
    while (g.frames.length > 0) {
      const frame = g.frames[g.frames.length - 1];
      if (frame.handlers.length > 0) {
        const handler = frame.handlers.pop();
        frame.stack.length = handler.stackLen;
        frame.env = handler.env;
        frame.stack.push(value);
        frame.ip = handler.catchIp;
        return;
      }
      g.frames.pop();
    }
    const frames = trace ?? [];
    const desc = this.describeThrown(value);
    const message = `Uncaught ${desc} (goroutine ${g.id}${g.name && g.name !== "<main>" ? ` "${g.name}"` : ""})`;
    const error = new GoroUncaughtError(message, { goroutineId: g.id, value });
    error.goroStack = frames;
    this.scheduler.fatal = error;
    g.state = "done";
    g.error = value;
  }

  executeInstruction(g, frame, ins) {
    const stack = frame.stack;
    switch (ins.op) {
      case "LOAD_CONST": stack.push(frame.chunk.constants[ins.a]); return;
      case "PUSH_UNDEFINED": stack.push(undefined); return;
      case "POP": stack.pop(); return;
      case "DUP": stack.push(stack[stack.length - 1]); return;
      case "DUP2": { const n = stack.length; stack.push(stack[n - 2], stack[n - 1]); return; }
      case "SWAP": { const n = stack.length; const temp = stack[n - 1]; stack[n - 1] = stack[n - 2]; stack[n - 2] = temp; return; }
      case "LOAD": {
        const found = frame.env.find(ins.a);
        if (!found) throw new ReferenceError(`${ins.a} is not defined`);
        stack.push(found.binding.value);
        return;
      }
      case "LOAD_THIS": stack.push(frame.thisValue); return;
      case "STORE": {
        const found = frame.env.find(ins.a);
        if (!found) throw new ReferenceError(`${ins.a} is not defined`);
        if (found.binding.kind === "const") throw new TypeError("Assignment to constant variable.");
        const value = stack.pop();
        found.binding.value = value;
        stack.push(value);
        return;
      }
      case "TYPEOF_NAME": {
        const found = frame.env.find(ins.a);
        stack.push(found ? typeOf(found.binding.value) : "undefined");
        return;
      }
      case "DEFINE": {
        const value = stack.pop();
        frame.env.define(ins.a.name, value, ins.a.kind);
        return;
      }
      case "PUSH_SCOPE": frame.env = new Environment(frame.env); return;
      case "CLONE_ENV": {
        const clone = new Environment(frame.env.parent);
        for (const [name, binding] of frame.env.bindings) clone.bindings.set(name, { value: binding.value, kind: binding.kind });
        frame.env = clone;
        return;
      }
      case "POP_SCOPE": {
        let count = ins.a ?? 1;
        while (count-- > 0) {
          if (!frame.env.parent) throw new Error("bytecode scope underflow");
          frame.env = frame.env.parent;
        }
        return;
      }
      case "PUSH_TRY": frame.handlers.push({ catchIp: ins.a, stackLen: stack.length, env: frame.env }); return;
      case "POP_TRY": {
        let count = ins.a ?? 1;
        while (count-- > 0) frame.handlers.pop();
        return;
      }
      case "JUMP": frame.ip = ins.a; return;
      case "JUMP_IF_FALSE": if (!truthy(stack.pop())) frame.ip = ins.a; return;
      case "JUMP_IF_TRUE": if (truthy(stack.pop())) frame.ip = ins.a; return;
      case "UNARY": { const value = stack.pop(); stack.push(unaryOp(this, ins.a, value)); return; }
      case "IS_NULLISH": { const value = stack.pop(); stack.push(value === null || value === undefined); return; }
      case "BINARY": { const right = stack.pop(); const left = stack.pop(); stack.push(binaryOp(this, ins.a, left, right)); return; }
      case "MAKE_ARRAY": {
        const items = stack.splice(stack.length - ins.a, ins.a);
        stack.push(new GArray(items));
        return;
      }
      case "MAKE_OBJECT": {
        const keys = ins.a;
        const values = stack.splice(stack.length - keys.length, keys.length);
        const object = new GObject(null);
        for (let i = 0; i < keys.length; i++) object.props.set(keys[i], values[i]);
        stack.push(object);
        return;
      }
      case "GET_PROP": { const object = stack.pop(); stack.push(getProperty(this, object, ins.a)); return; }
      case "SET_PROP": { const value = stack.pop(); const object = stack.pop(); setProperty(this, object, ins.a, value); stack.push(value); return; }
      case "GET_INDEX": { const key = stack.pop(); const object = stack.pop(); stack.push(getProperty(this, object, key)); return; }
      case "SET_INDEX": { const value = stack.pop(); const key = stack.pop(); const object = stack.pop(); setProperty(this, object, key, value); stack.push(value); return; }
      case "ARRAY_SLICE_FROM": {
        const value = stack.pop();
        if (value instanceof GArray) stack.push(new GArray(value.items.slice(ins.a)));
        else if (typeof value === "string") stack.push(new GArray(Array.from(value).slice(ins.a)));
        else throw new TypeError("value is not iterable");
        return;
      }
      case "ARG": stack.push(frame.args[ins.a]); return;
      case "ARG_REST": stack.push(new GArray(frame.args.slice(ins.a))); return;
      case "CLOSURE": {
        const unit = frame.chunk.children[ins.a];
        const fn = new GFunction(unit, frame.env);
        if (unit.isArrow) fn.lexicalThis = frame.thisValue;
        stack.push(fn);
        return;
      }
      case "CALL": {
        const argc = ins.a;
        const args = stack.splice(stack.length - argc, argc);
        const callee = stack.pop();
        const thisArg = stack.pop();
        const result = this.callValue(callee, thisArg, args, g, false);
        if (result !== NO_RETURN && g.state === "running") stack.push(result);
        return;
      }
      case "NEW": {
        const argc = ins.a;
        const args = stack.splice(stack.length - argc, argc);
        const callee = stack.pop();
        const result = this.constructValue(callee, args, g);
        if (result !== NO_RETURN && g.state === "running") stack.push(result);
        return;
      }
      case "RETURN": return this.returnFromFrame(g, stack.pop());
      case "THROW": {
        const value = stack.pop();
        const trace = g.frames.slice().reverse().map((f) => f.chunk.name || "anonymous");
        this.handleScriptThrow(g, value, trace);
        return;
      }
      default:
        throw new Error(`Unknown bytecode instruction: ${ins.op}`);
    }
  }

  runGoroutine(g, budget) {
    g.state = "running";
    for (let i = 0; i < budget; i++) {
      if (g.state !== "running") return;
      if (this.scheduler.steps >= this.scheduler.maxSteps) {
        const error = new GoroStepLimitError(this.scheduler.maxSteps);
        this.scheduler.fatal = error;
        g.state = "done";
        g.error = error;
        return;
      }
      if (g.pending) {
        const pending = g.pending;
        g.pending = null;
        if (Object.prototype.hasOwnProperty.call(pending, "throw")) {
          const error = pending.throw;
          const value = error instanceof GoroThrow ? error.value : this.errorValue(error);
          const trace = g.frames.slice().reverse().map((f) => f.chunk.name || "anonymous");
          this.handleScriptThrow(g, value, trace);
          if (g.state !== "running") return;
          continue;
        }
        g.frames[g.frames.length - 1].stack.push(pending.value);
      }
      if (g.frames.length === 0) { g.state = "done"; return; }
      const frame = g.frames[g.frames.length - 1];
      const ins = frame.chunk.code[frame.ip++];
      if (!ins) {
        const error = new Error(`bytecode underflow in ${frame.chunk.name}`);
        this.scheduler.fatal = error;
        g.state = "done";
        g.error = error;
        return;
      }
      this.scheduler.steps++;
      try {
        this.executeInstruction(g, frame, ins);
      } catch (error) {
        const value = error instanceof GoroThrow ? error.value : this.errorValue(error);
        const trace = g.frames.slice().reverse().map((f) => f.chunk.name || "anonymous");
        this.handleScriptThrow(g, value, trace);
      }
    }
  }

  runUnit(unit) {
    const mainFrame = {
      chunk: unit,
      ip: 0,
      env: new Environment(this.globalEnv),
      thisValue: this.globalObject,
      stack: [],
      handlers: [],
      args: [],
      isConstruct: false,
    };
    const main = this.scheduler.createGoroutine([mainFrame], "main", { isMain: true });
    this.scheduler.main = main;

    while (true) {
      if (this.scheduler.fatal) break;
      if (main.state === "done") break;
      if (this.scheduler.ready.length === 0) {
        if (this.scheduler.advanceToNextTimer()) continue;
        const blocked = this.scheduler.activeBlocked();
        if (blocked.length > 0) {
          const detail = blocked.map((g) => `goroutine ${g.id} (${g.blockedReason ?? "blocked"})`).join(", ");
          this.scheduler.fatal = new GoroDeadlockError(`all goroutines are asleep - deadlock! ${detail}`);
        }
        break;
      }
      const g = this.scheduler.ready.shift();
      this.scheduler.current = g;
      this.runGoroutine(g, this.scheduler.quantum);
      this.scheduler.current = null;
      if (g.state === "running") {
        g.state = "runnable";
        this.scheduler.ready.push(g);
      }
    }
    this.scheduler.current = null;

    return {
      value: main.result,
      error: this.scheduler.fatal,
      output: this.outputText,
      outputLines: this.outputLines,
      scheduler: this.scheduler,
      jit: this.jit.stats,
      steps: this.scheduler.steps,
    };
  }
}
