import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { runSource } from "./index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  return [
    "GORO 0.1.0 — a JS engine with Go-style concurrency",
    "",
    "Usage:",
    "  goro <file.js>                 run a GORO script",
    "  goro -e \"print(1 + 2)\"       evaluate source text",
    "  goro --version",
    "  goro --help",
    "",
    "Options:",
    "  --no-jit              disable the numeric wasm JIT",
    "  --jit-threshold <n>   calls before a hot function is JIT-compiled (default 32)",
    "  --max-steps <n>       bytecode instruction budget (default 5000000)",
  ].join("\n") + "\n";
}

export async function main(argv) {
  let source = null;
  let name = "<eval>";
  let maxSteps = undefined;
  let jit = true;
  let jitThreshold = undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(usage());
      return 0;
    }
    if (arg === "--version" || arg === "-v") {
      const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
      process.stdout.write(pkg.version + "\n");
      return 0;
    }
    if (arg === "-e" || arg === "--eval") {
      source = argv[++i];
      if (source === undefined) {
        process.stderr.write("goro: -e needs source text\n");
        return 2;
      }
      continue;
    }
    if (arg === "--max-steps") {
      maxSteps = Number(argv[++i]);
      if (!Number.isFinite(maxSteps) || maxSteps <= 0) {
        process.stderr.write("goro: --max-steps needs a positive number\n");
        return 2;
      }
      continue;
    }
    if (arg === "--no-jit") {
      jit = false;
      continue;
    }
    if (arg === "--jit-threshold") {
      jitThreshold = Number(argv[++i]);
      if (!Number.isInteger(jitThreshold) || jitThreshold < 1) {
        process.stderr.write("goro: --jit-threshold needs a positive integer\n");
        return 2;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      process.stderr.write(`goro: unknown option ${arg}\n`);
      return 2;
    }
    if (source !== null) {
      process.stderr.write("goro: only one script file is supported\n");
      return 2;
    }
    name = arg;
    try {
      source = readFileSync(arg, "utf8");
    } catch (error) {
      process.stderr.write(`goro: cannot read ${arg}: ${error.message}\n`);
      return 2;
    }
  }
  if (source === null) {
    process.stdout.write(usage());
    return 0;
  }
  try {
    const result = runSource(source, {
      maxSteps,
      jit,
      jitThreshold,
      onOutput: (text) => process.stdout.write(text),
    });
    if (result.error) {
      process.stderr.write((result.error.message ?? String(result.error)) + "\n");
      if (Array.isArray(result.error.goroStack) && result.error.goroStack.length > 0) {
        process.stderr.write(result.error.goroStack.map((frame) => `    at ${frame}`).join("\n") + "\n");
      }
      return 1;
    }
    return 0;
  } catch (error) {
    const prefix = error && error.name === "GoroSyntaxError" ? "SyntaxError" : (error?.name || "Error");
    process.stderr.write(`${prefix}: ${error.message ?? String(error)}\n`);
    return 1;
  }
}
