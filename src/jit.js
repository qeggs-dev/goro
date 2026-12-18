/** JIT tiering, numeric argument guards and wasm entry accounting. */
import { compileNumericUnit } from "./wasm-jit.js";

const MISS = Object.freeze({ hit: false });

export class JitEngine {
  constructor(vm, options = {}) {
    this.vm = vm;
    this.enabled = options.enabled !== false;
    this.threshold = Math.max(1, options.threshold ?? 32);
    this.stats = {
      enabled: this.enabled,
      threshold: this.threshold,
      compilations: 0,
      compileFailures: 0,
      executions: 0,
      wasmEntries: 0,
      guardMisses: 0,
      traps: 0,
      compiled: [],
    };
  }

  tryCall(fn, args) {
    if (!this.enabled) return MISS;
    if (fn.jit && !fn.jitFailed) {
      const descriptor = fn.jit;
      if (args.length < descriptor.arity) {
        this.stats.guardMisses++;
        return MISS;
      }
      for (let i = 0; i < descriptor.arity; i++) {
        if (typeof args[i] !== "number") {
          this.stats.guardMisses++;
          return MISS;
        }
      }
      const exports = descriptor.exports;
      const before = exports.calls.value;
      try {
        const value = exports.main(...args.slice(0, descriptor.arity));
        const delta = exports.calls.value - before;
        descriptor.entries += delta;
        this.stats.executions++;
        this.stats.wasmEntries += delta;
        return { hit: true, value };
      } catch {
        // Compiled functions are pure: on a wasm trap it is safe to re-run the
        // whole call in the interpreter and then permanently stop JITing it.
        this.stats.traps++;
        fn.jitFailed = true;
        return MISS;
      }
    }
    if (!fn.jitTried) {
      fn.jitCalls = (fn.jitCalls || 0) + 1;
      if (fn.jitCalls >= this.threshold) {
        fn.jitTried = true;
        const compiled = compileNumericUnit(fn.unit);
        if (compiled) {
          fn.jit = compiled;
          this.stats.compilations++;
          this.stats.compiled.push(`${compiled.name}/${compiled.arity}`);
        } else {
          this.stats.compileFailures++;
        }
      }
    }
    return MISS;
  }
}
