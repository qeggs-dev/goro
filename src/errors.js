/** Error types shared by the GORO frontend and runtime. */

export class GoroSyntaxError extends SyntaxError {
  constructor(message, line = null, column = null) {
    const where = line == null ? "" : ` at ${line}:${column}`;
    super(`${message}${where}`);
    this.name = "GoroSyntaxError";
    this.reason = message;
    this.line = line;
    this.column = column;
  }
}

/** Internal wrapper that lets arbitrary JS values travel through host exceptions. */
export class GoroThrow {
  constructor(value) {
    this.value = value;
  }
}

export class GoroUncaughtError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = "GoroUncaughtError";
    this.goroutineId = options.goroutineId ?? null;
    this.value = options.value;
  }
}

export class GoroDeadlockError extends Error {
  constructor(message, blocked = []) {
    super(message);
    this.name = "GoroDeadlockError";
    this.blocked = blocked;
  }
}

export class GoroStepLimitError extends Error {
  constructor(limit) {
    super(`execution step limit exceeded (${limit} steps)`);
    this.name = "GoroStepLimitError";
    this.limit = limit;
  }
}
