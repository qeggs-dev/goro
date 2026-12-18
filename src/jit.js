/** JIT integration layer (numeric Wasm backend is filled in separately). */
export class JitEngine {
  constructor(vm, options = {}) {
    this.vm = vm;
    this.threshold = options.threshold ?? 32;
    this.stats = { threshold: this.threshold, compilations: 0, executions: 0, guardMisses: 0, traps: 0, compiled: [] };
  }

  tryCall(fn, args) {
    return { hit: false };
  }
}
