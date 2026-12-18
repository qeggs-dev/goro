import { readFileSync } from "node:fs";
import { parseSource, compileProgram, compileSource } from "./compiler.js";
import { VM } from "./vm.js";

export { parseSource, compileProgram, compileSource, VM };

/** Compile and execute source in a fresh VM. Synchronous: the scheduler owns the run. */
export function runSource(source, options = {}) {
  const ast = parseSource(source);
  const unit = compileProgram(ast);
  const vm = new VM(options);
  const result = vm.runUnit(unit);
  return { ...result, ast, unit, vm };
}

export function runFile(file, options = {}) {
  return runSource(readFileSync(file, "utf8"), options);
}
