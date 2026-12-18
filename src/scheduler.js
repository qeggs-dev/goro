/**
 * GORO scheduler: a GOMAXPROCS=1 run-queue scheduler with fair time slices,
 * channel wait queues and a virtual-time timer queue.
 */
export class Scheduler {
  constructor(options = {}) {
    this.ready = [];
    this.goroutines = [];
    this.current = null;
    this.main = null;
    this.now = 0;
    this.timers = [];
    this.nextTimerSeq = 1;
    this.nextId = 1;
    this.steps = 0;
    this.maxSteps = options.maxSteps ?? 5_000_000;
    this.quantum = options.quantum ?? 256;
    this.fatal = null;
    this.timerWakes = 0;
    this.contextSwitches = 0;
  }

  createGoroutine(frames = [], name = "goroutine", options = {}) {
    const g = {
      id: this.nextId++,
      name,
      state: options.runnable === false ? "blocked" : "runnable",
      frames,
      pending: null,
      blockedReason: null,
      result: undefined,
      error: undefined,
      timer: null,
      isMain: Boolean(options.isMain),
    };
    this.goroutines.push(g);
    if (g.state === "runnable") this.ready.push(g);
    return g;
  }

  block(g, reason = "blocked") {
    if (g.state !== "running") return false;
    g.state = "blocked";
    g.blockedReason = reason;
    return true;
  }

  wake(g, value) {
    if (g.state !== "blocked") return false;
    g.state = "runnable";
    g.blockedReason = null;
    g.pending = { value };
    this.ready.push(g);
    return true;
  }

  wakeError(g, error) {
    if (g.state !== "blocked") return false;
    g.state = "runnable";
    g.blockedReason = null;
    g.pending = { throw: error };
    this.ready.push(g);
    return true;
  }

  yield(g) {
    if (g.state !== "running") return;
    g.state = "runnable";
    this.ready.push(g);
  }

  sleep(g, ms) {
    const duration = Number(ms);
    if (!Number.isFinite(duration)) throw new RangeError("sleep duration must be a finite number");
    const delay = Math.max(0, duration);
    const timer = { due: this.now + delay, seq: this.nextTimerSeq++, g, active: true };
    g.timer = timer;
    this.timers.push(timer);
    this.block(g, `sleep ${delay}ms`);
  }

  /** If nothing is runnable, advance virtual time to the next timer(s). */
  advanceToNextTimer() {
    this.timers = this.timers.filter((timer) => timer.active);
    if (this.timers.length === 0) return false;
    let min = Infinity;
    for (const timer of this.timers) if (timer.due < min) min = timer.due;
    if (!Number.isFinite(min)) return false;
    if (min > this.now) this.now = min;
    const due = [];
    const rest = [];
    for (const timer of this.timers) (timer.due <= this.now ? due : rest).push(timer);
    this.timers = rest;
    for (const timer of due) {
      timer.active = false;
      if (timer.g.timer === timer) timer.g.timer = null;
      if (timer.g.state === "blocked") {
        this.wake(timer.g, undefined);
        this.timerWakes++;
      }
    }
    return true;
  }

  activeBlocked() {
    return this.goroutines.filter((g) => g.state === "blocked");
  }
}
