import { GObject, makeRecord } from "./values.js";

/**
 * Channel state machine. All methods are synchronous and single-threaded:
 * blocking never waits here, it parks the calling goroutine on the scheduler.
 */
export class ChannelState {
  constructor(scheduler, capacity = 0) {
    if (!Number.isInteger(capacity) || capacity < 0) throw new RangeError("Channel capacity must be a non-negative integer");
    this.scheduler = scheduler;
    this.capacity = capacity;
    this.buffer = [];
    this.closed = false;
    this.recvq = [];
    this.sendq = [];
  }

  _prune(queue) {
    while (queue.length > 0 && queue[0].ticket && queue[0].ticket.done) queue.shift();
    while (queue.length > 0 && queue[0].g.state === "done") queue.shift();
  }

  _hasWaiter(queue) {
    this._prune(queue);
    return queue.length > 0;
  }

  _popSendWaiter() {
    this._prune(this.sendq);
    return this.sendq.length > 0 ? this.sendq.shift() : null;
  }

  _popRecvWaiter() {
    this._prune(this.recvq);
    return this.recvq.length > 0 ? this.recvq.shift() : null;
  }

  _isActive(w) {
    return !(w.ticket && w.ticket.done) && w.g.state !== "done";
  }

  _completeRecv(waiter, value, ok) {
    if (!this._isActive(waiter)) return false;
    if (waiter.ticket) {
      waiter.ticket.done = true;
      this.scheduler.wake(waiter.g, makeRecord([
        ["index", waiter.index], ["kind", "recv"], ["value", value], ["ok", ok],
      ]));
    } else {
      this.scheduler.wake(waiter.g, makeRecord([["value", value], ["ok", ok]]));
    }
    return true;
  }

  _completeSend(waiter) {
    if (!this._isActive(waiter)) return false;
    if (waiter.ticket) {
      waiter.ticket.done = true;
      this.scheduler.wake(waiter.g, makeRecord([["index", waiter.index], ["kind", "send"]]));
    } else {
      this.scheduler.wake(waiter.g, undefined);
    }
    return true;
  }

  _failWaiter(waiter, error) {
    if (!this._isActive(waiter)) return false;
    if (waiter.ticket) waiter.ticket.done = true;
    this.scheduler.wakeError(waiter.g, error);
    return true;
  }

  isRecvReady() {
    if (this.buffer.length > 0 || this.closed) return true;
    return this._hasWaiter(this.sendq);
  }

  isSendReady() {
    if (this.closed) return true; // selecting this case will panic
    if (this.buffer.length < this.capacity) return true;
    return this._hasWaiter(this.recvq);
  }

  _trySendCore(value) {
    if (this.closed) throw new Error("send on closed channel");
    const receiver = this._popRecvWaiter();
    if (receiver) {
      this._completeRecv(receiver, value, true);
      return true;
    }
    if (this.buffer.length < this.capacity) {
      this.buffer.push(value);
      return true;
    }
    return false;
  }

  _tryRecvCore() {
    if (this.buffer.length > 0) {
      const value = this.buffer.shift();
      const sender = this._popSendWaiter();
      if (sender) {
        this.buffer.push(sender.value);
        this._completeSend(sender);
      }
      return makeRecord([["value", value], ["ok", true]]);
    }
    const sender = this._popSendWaiter();
    if (sender) {
      const value = sender.value;
      this._completeSend(sender);
      return makeRecord([["value", value], ["ok", true]]);
    }
    if (this.closed) return makeRecord([["value", undefined], ["ok", false]]);
    return null;
  }

  /** Blocking send. Returns undefined; caller checks whether it was parked. */
  send(g, value) {
    if (this.closed) throw new Error("send on closed channel");
    if (this._trySendCore(value)) return undefined;
    const waiter = { kind: "send", g, value };
    this.sendq.push(waiter);
    this.scheduler.block(g, "channel send");
    return undefined;
  }

  /** Blocking receive. Returns {value, ok} immediately, or undefined when parked. */
  recv(g) {
    const result = this._tryRecvCore();
    if (result !== null) return result;
    const waiter = { kind: "recv", g };
    this.recvq.push(waiter);
    this.scheduler.block(g, "channel receive");
    return undefined;
  }

  trySend(value) {
    return this._trySendCore(value);
  }

  tryRecv() {
    return this._tryRecvCore();
  }

  close() {
    if (this.closed) throw new Error("close of closed channel");
    this.closed = true;
    const receivers = this.recvq.splice(0);
    const senders = this.sendq.splice(0);
    for (const waiter of receivers) {
      if (this._isActive(waiter)) this._completeRecv(waiter, undefined, false);
    }
    for (const waiter of senders) {
      if (this._isActive(waiter)) this._failWaiter(waiter, new Error("send on closed channel"));
    }
  }

  /** Used by select to register the same ticket on a channel queue. */
  enqueueRecv(g, ticket, index) {
    const waiter = { kind: "recv", g, ticket, index };
    this.recvq.push(waiter);
    return waiter;
  }

  enqueueSend(g, value, ticket, index) {
    const waiter = { kind: "send", g, value, ticket, index };
    this.sendq.push(waiter);
    return waiter;
  }
}

export function isChannelObject(value) {
  return value instanceof GObject && value.internalKind === "channel";
}

export const CHANNEL_READY_KEYS = ["recv", "send"];
