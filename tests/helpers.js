import assert from "node:assert/strict";
import { runSource } from "../src/index.js";

export function execute(source, options = {}) {
  return runSource(source, { maxSteps: 300000, jit: false, ...options });
}

export function output(source, options = {}) {
  const result = execute(source, options);
  assert.equal(result.error, null, result.error?.stack ?? result.error?.message ?? "unexpected execution error");
  return result.output.trimEnd();
}

export function executionError(source, options = {}) {
  const result = execute(source, options);
  assert.ok(result.error, "expected an execution error");
  return result.error;
}

export function compileError(source) {
  let caught = null;
  try {
    execute(source);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, "expected a syntax error");
  return caught;
}
