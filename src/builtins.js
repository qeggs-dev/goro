import {
  GObject, GArray, NativeFunction, GFunction, makeRecord, makeError,
  getProperty, setProperty, toStringValue, toNumber, truthy, sameValueZero,
  strictEquals, displayValue, typeOf, toInteger,
} from "./values.js";
import { ChannelState, isChannelObject } from "./channel.js";

function requireArray(thisArg) {
  if (!(thisArg instanceof GArray)) throw new TypeError("Array method called on incompatible receiver");
  return thisArg;
}

function clampIndex(n, length) {
  n = Math.trunc(Number(n));
  if (Number.isNaN(n)) n = 0;
  if (n < 0) return Math.max(length + n, 0);
  return Math.min(n, length);
}

function intOr(vm, value, fallback) {
  if (value === undefined) return fallback;
  const n = toNumber(vm, value);
  if (Number.isNaN(n)) return 0;
  if (n === Infinity) return Infinity;
  if (n === -Infinity) return -Infinity;
  return Math.trunc(n);
}

function stringArg(vm, value, fallback = "") {
  return value === undefined ? fallback : toStringValue(vm, value);
}

function numberArg(vm, value, fallback = 0) {
  return value === undefined ? fallback : toNumber(vm, value);
}

/** Install every host-exposed global, native method and constructor. */
export function installBuiltins(vm) {
  const scheduler = vm.scheduler;
  const env = vm.globalEnv;
  vm.arrayMethods = new Map();
  vm.stringMethods = new Map();
  vm.numberMethods = new Map();
  vm.booleanMethods = new Map();
  vm.errorPrototypes = {};
  const addNative = (obj, name, fn, length = 0) => {
    const native = new NativeFunction(name, fn, { length });
    obj.props.set(name, native);
    return native;
  };
  const define = (name, value) => env.define(name, value, "const");

  define("undefined", undefined);
  define("NaN", NaN);
  define("Infinity", Infinity);

  // ---- output and process-level builtins ---------------------------------
  define("print", new NativeFunction("print", (vm, _this, args) => {
    vm.writeOutput(args.map((arg) => displayValue(vm, arg)).join(" ") + "\n");
    return undefined;
  }, { length: 0 }));

  define("go", new NativeFunction("go", (vm, _this, args) => {
    const fn = args[0];
    if (!(fn instanceof GFunction)) throw new TypeError("go expects a GORO function as its first argument");
    vm.spawnFunction(fn, undefined, args.slice(1));
    return undefined;
  }, { length: 1 }));

  define("yieldNow", new NativeFunction("yieldNow", (vm, _this, _args, g) => {
    vm.scheduler.yield(g);
    return undefined;
  }));

  define("sleep", new NativeFunction("sleep", (vm, _this, args, g) => {
    const ms = args.length > 0 ? toNumber(vm, args[0]) : 0;
    vm.scheduler.sleep(g, ms);
    return undefined;
  }, { length: 1 }));

  // ---- channels ----------------------------------------------------------
  const channelProto = new GObject(null);
  vm.channelProto = channelProto;
  const channelState = (thisArg) => {
    if (!isChannelObject(thisArg)) throw new TypeError("Channel method called on incompatible receiver");
    return thisArg.channelState;
  };
  addNative(channelProto, "send", (vm, thisArg, args, g) => channelState(thisArg).send(g, args[0]), 1);
  addNative(channelProto, "recv", (vm, thisArg, _args, g) => channelState(thisArg).recv(g), 0);
  addNative(channelProto, "trySend", (vm, thisArg, args) => channelState(thisArg).trySend(args[0]), 1);
  addNative(channelProto, "tryRecv", (vm, thisArg) => channelState(thisArg).tryRecv(), 0);
  addNative(channelProto, "close", (vm, thisArg) => { channelState(thisArg).close(); return undefined; }, 0);

  const channelCtor = new NativeFunction("Channel", null, {
    prototypeObj: channelProto,
    length: 1,
    construct: (vm, args) => {
      const cap = args.length === 0 || args[0] === undefined ? 0 : toNumber(vm, args[0]);
      if (!Number.isInteger(cap) || cap < 0) throw new RangeError("Channel capacity must be a non-negative integer");
      const channel = new GObject(vm.channelProto);
      channel.internalKind = "channel";
      channel.channelState = new ChannelState(vm.scheduler, cap);
      channel.props.set("capacity", cap);
      return channel;
    },
  });
  channelProto.props.set("constructor", channelCtor);
  define("Channel", channelCtor);

  // ---- select -------------------------------------------------------------
  define("select", new NativeFunction("select", (vm, _this, args, g) => selectBuiltin(vm, args, g), { length: 1 }));

  // ---- arrays ------------------------------------------------------------
  const arrayMethods = vm.arrayMethods;
  const arr = (name, fn, length = 0) => {
    const native = new NativeFunction(name, fn, { length });
    arrayMethods.set(name, native);
    return native;
  };
  arr("push", (vm, thisArg, args) => { const a = requireArray(thisArg); a.items.push(...args); return a.items.length; }, 1);
  arr("pop", (vm, thisArg) => { const a = requireArray(thisArg); return a.items.length ? a.items.pop() : undefined; });
  arr("shift", (vm, thisArg) => { const a = requireArray(thisArg); return a.items.length ? a.items.shift() : undefined; });
  arr("unshift", (vm, thisArg, args) => { const a = requireArray(thisArg); a.items.unshift(...args); return a.items.length; }, 1);
  arr("slice", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    const start = clampIndex(intOr(vm, args[0], 0), a.items.length);
    const end = args[1] === undefined ? a.items.length : clampIndex(intOr(vm, args[1], 0), a.items.length);
    return new GArray(a.items.slice(start, Math.max(start, end)));
  }, 2);
  arr("splice", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    if (args.length === 0) return new GArray([]);
    const start = clampIndex(intOr(vm, args[0], 0), a.items.length);
    let deleteCount = a.items.length - start;
    if (args.length >= 2) deleteCount = Math.max(0, Math.min(intOr(vm, args[1], 0), a.items.length - start));
    const removed = a.items.splice(start, deleteCount, ...args.slice(2));
    return new GArray(removed);
  }, 2);
  arr("join", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    const sep = args[0] === undefined ? "," : toStringValue(vm, args[0]);
    return a.items.map((item) => (item === null || item === undefined ? "" : toStringValue(vm, item))).join(sep);
  }, 1);
  arr("indexOf", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    let from = intOr(vm, args[1], 0); if (from < 0) from = Math.max(a.items.length + from, 0);
    for (let i = from; i < a.items.length; i++) if (strictEquals(a.items[i], args[0])) return i;
    return -1;
  }, 1);
  arr("lastIndexOf", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    let from = args[1] === undefined ? a.items.length - 1 : intOr(vm, args[1], 0);
    if (from < 0) from += a.items.length;
    for (let i = Math.min(from, a.items.length - 1); i >= 0; i--) if (strictEquals(a.items[i], args[0])) return i;
    return -1;
  }, 1);
  arr("includes", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    let from = intOr(vm, args[1], 0); if (from < 0) from = Math.max(a.items.length + from, 0);
    for (let i = from; i < a.items.length; i++) if (sameValueZero(a.items[i], args[0])) return true;
    return false;
  }, 1);
  arr("reverse", (vm, thisArg) => { const a = requireArray(thisArg); a.items.reverse(); return a; });
  arr("concat", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    const out = a.items.slice();
    for (const value of args) {
      if (value instanceof GArray) out.push(...value.items);
      else out.push(value);
    }
    return new GArray(out);
  }, 1);
  arr("fill", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    const start = clampIndex(intOr(vm, args[1], 0), a.items.length);
    const end = args[2] === undefined ? a.items.length : clampIndex(intOr(vm, args[2], 0), a.items.length);
    for (let i = start; i < end; i++) a.items[i] = args[0];
    return a;
  }, 1);
  arr("toString", (vm, thisArg) => toStringValue(vm, thisArg));
  arr("at", (vm, thisArg, args) => {
    const a = requireArray(thisArg);
    let idx = intOr(vm, args[0], 0);
    if (idx < 0) idx += a.items.length;
    return idx >= 0 && idx < a.items.length ? a.items[idx] : undefined;
  }, 1);

  // ---- strings -----------------------------------------------------------
  const str = (name, fn, length = 0) => {
    const native = new NativeFunction(name, fn, { length });
    vm.stringMethods.set(name, native);
    return native;
  };
  const stringThis = (thisArg) => { if (typeof thisArg !== "string") throw new TypeError("String method called on incompatible receiver"); return thisArg; };
  str("toString", (vm, thisArg) => stringThis(thisArg));
  str("valueOf", (vm, thisArg) => stringThis(thisArg));
  str("charAt", (vm, thisArg, args) => { const s = stringThis(thisArg); const i = intOr(vm, args[0], 0); return i >= 0 && i < s.length ? s[i] : ""; }, 1);
  str("charCodeAt", (vm, thisArg, args) => { const s = stringThis(thisArg); const i = intOr(vm, args[0], 0); return i >= 0 && i < s.length ? s.charCodeAt(i) : NaN; }, 1);
  str("slice", (vm, thisArg, args) => {
    const s = stringThis(thisArg);
    const start = clampIndex(intOr(vm, args[0], 0), s.length);
    const end = args[1] === undefined ? s.length : clampIndex(intOr(vm, args[1], 0), s.length);
    return s.slice(start, Math.max(start, end));
  }, 2);
  str("substring", (vm, thisArg, args) => {
    const s = stringThis(thisArg);
    const a = Math.max(0, Math.min(intOr(vm, args[0], 0), s.length));
    const b = args[1] === undefined ? s.length : Math.max(0, Math.min(intOr(vm, args[1], 0), s.length));
    return s.substring(Math.min(a, b), Math.max(a, b));
  }, 2);
  str("substr", (vm, thisArg, args) => {
    const s = stringThis(thisArg);
    let start = intOr(vm, args[0], 0); if (start < 0) start = Math.max(s.length + start, 0);
    const len = args[1] === undefined ? s.length - start : Math.max(0, intOr(vm, args[1], 0));
    return s.substr(start, len);
  }, 2);
  str("indexOf", (vm, thisArg, args) => { const s = stringThis(thisArg); return s.indexOf(stringArg(vm, args[0], "undefined"), intOr(vm, args[1], 0)); }, 1);
  str("lastIndexOf", (vm, thisArg, args) => { const s = stringThis(thisArg); return s.lastIndexOf(stringArg(vm, args[0], "undefined"), args[1] === undefined ? s.length : intOr(vm, args[1], s.length)); }, 1);
  str("includes", (vm, thisArg, args) => stringThis(thisArg).includes(stringArg(vm, args[0], "undefined"), intOr(vm, args[1], 0)), 1);
  str("startsWith", (vm, thisArg, args) => stringThis(thisArg).startsWith(stringArg(vm, args[0], "undefined"), intOr(vm, args[1], 0)), 1);
  str("endsWith", (vm, thisArg, args) => stringThis(thisArg).endsWith(stringArg(vm, args[0], "undefined"), args[1] === undefined ? undefined : intOr(vm, args[1], 0)), 1);
  str("toUpperCase", (vm, thisArg) => stringThis(thisArg).toUpperCase());
  str("toLowerCase", (vm, thisArg) => stringThis(thisArg).toLowerCase());
  str("trim", (vm, thisArg) => stringThis(thisArg).trim());
  str("trimStart", (vm, thisArg) => stringThis(thisArg).trimStart());
  str("trimEnd", (vm, thisArg) => stringThis(thisArg).trimEnd());
  str("repeat", (vm, thisArg, args) => stringThis(thisArg).repeat(Math.max(0, intOr(vm, args[0], 0))), 1);
  str("concat", (vm, thisArg, args) => stringThis(thisArg) + args.map((a) => toStringValue(vm, a)).join(""), 1);
  str("split", (vm, thisArg, args) => {
    const s = stringThis(thisArg);
    const limit = args[1] === undefined ? undefined : Math.max(0, intOr(vm, args[1], 0));
    let pieces;
    if (args[0] === undefined) pieces = [s];
    else {
      const sep = toStringValue(vm, args[0]);
      pieces = sep === "" ? Array.from(s) : s.split(sep);
    }
    return new GArray(limit === undefined ? pieces : pieces.slice(0, limit));
  }, 2);
  str("replace", (vm, thisArg, args) => stringThis(thisArg).replace(stringArg(vm, args[0], "undefined"), stringArg(vm, args[1], "undefined")), 2);
  str("replaceAll", (vm, thisArg, args) => stringThis(thisArg).replaceAll(stringArg(vm, args[0], "undefined"), stringArg(vm, args[1], "undefined")), 2);
  str("padStart", (vm, thisArg, args) => stringThis(thisArg).padStart(intOr(vm, args[0], 0), stringArg(vm, args[1], " ")), 1);
  str("padEnd", (vm, thisArg, args) => stringThis(thisArg).padEnd(intOr(vm, args[0], 0), stringArg(vm, args[1], " ")), 1);
  str("at", (vm, thisArg, args) => { const s = stringThis(thisArg); let i = intOr(vm, args[0], 0); if (i < 0) i += s.length; return i >= 0 && i < s.length ? s[i] : undefined; }, 1);

  // ---- numbers & booleans ------------------------------------------------
  const numMethod = (name, fn, length = 0) => vm.numberMethods.set(name, new NativeFunction(name, fn, { length }));
  numMethod("toString", (vm, thisArg, args) => { if (typeof thisArg !== "number") throw new TypeError("Number method called on incompatible receiver"); const radix = args[0] === undefined ? 10 : intOr(vm, args[0], 10); if (radix < 2 || radix > 36) throw new RangeError("toString() radix argument must be between 2 and 36"); return thisArg.toString(radix); }, 1);
  numMethod("toFixed", (vm, thisArg, args) => { if (typeof thisArg !== "number") throw new TypeError("Number method called on incompatible receiver"); const digits = intOr(vm, args[0], 0); if (digits < 0 || digits > 100) throw new RangeError("toFixed() digits argument must be between 0 and 100"); return thisArg.toFixed(digits); }, 1);
  vm.booleanMethods.set("toString", new NativeFunction("toString", (vm, thisArg) => String(thisArg)));

  // ---- constructors and global functions --------------------------------
  const StringCtor = new NativeFunction("String", (vm, _this, args) => args.length === 0 ? "" : toStringValue(vm, args[0]), { length: 1 });
  addNative(StringCtor, "fromCharCode", (vm, _this, args) => String.fromCharCode(...args.map((x) => intOr(vm, x, 0) & 0xffff)), 1);
  define("String", StringCtor);
  const NumberCtor = new NativeFunction("Number", (vm, _this, args) => args.length === 0 ? 0 : toNumber(vm, args[0]), { length: 1 });
  addNative(NumberCtor, "isNaN", (_vm, _this, args) => typeof args[0] === "number" && Number.isNaN(args[0]), 1);
  addNative(NumberCtor, "isFinite", (_vm, _this, args) => typeof args[0] === "number" && Number.isFinite(args[0]), 1);
  addNative(NumberCtor, "isInteger", (_vm, _this, args) => typeof args[0] === "number" && Number.isInteger(args[0]), 1);
  NumberCtor.props.set("MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER);
  NumberCtor.props.set("MIN_SAFE_INTEGER", Number.MIN_SAFE_INTEGER);
  define("Number", NumberCtor);
  define("Boolean", new NativeFunction("Boolean", (_vm, _this, args) => truthy(args[0]), { length: 1 }));
  define("parseInt", new NativeFunction("parseInt", (vm, _this, args) => parseInt(toStringValue(vm, args[0]), args[1] === undefined ? undefined : intOr(vm, args[1], 0)), { length: 2 }));
  define("parseFloat", new NativeFunction("parseFloat", (vm, _this, args) => parseFloat(toStringValue(vm, args[0])), { length: 1 }));
  define("isNaN", new NativeFunction("isNaN", (vm, _this, args) => Number.isNaN(toNumber(vm, args[0])), { length: 1 }));
  define("isFinite", new NativeFunction("isFinite", (vm, _this, args) => Number.isFinite(toNumber(vm, args[0])), { length: 1 }));

  // ---- Object / Array statics --------------------------------------------
  const ownKeys = (vm, value) => {
    if (value instanceof GArray) return [...value.items.keys()].map(String).concat([...value.props.keys()].filter((k) => !/^\d+$/.test(k) && k !== "length"));
    if (value instanceof GObject) return [...value.props.keys()];
    if (typeof value === "string") return [...value].map((_, i) => String(i));
    throw new TypeError("Cannot convert value to object");
  };

  const ObjectCtor = new NativeFunction("Object", (vm, _this, args) => args[0] instanceof GObject ? args[0] : new GObject(null), { length: 1 });
  addNative(ObjectCtor, "keys", (vm, _this, args) => new GArray(ownKeys(vm, args[0])), 1);
  addNative(ObjectCtor, "values", (vm, _this, args) => new GArray(ownKeys(vm, args[0]).map((key) => getProperty(vm, args[0], key))), 1);
  addNative(ObjectCtor, "entries", (vm, _this, args) => new GArray(ownKeys(vm, args[0]).map((key) => new GArray([key, getProperty(vm, args[0], key)]))), 1);
  addNative(ObjectCtor, "assign", (vm, _this, args) => {
    const target = args[0];
    if (!(target instanceof GObject)) throw new TypeError("Cannot convert undefined or null to object");
    for (let i = 1; i < args.length; i++) {
      const source = args[i];
      if (source === null || source === undefined) continue;
      for (const key of ownKeys(vm, source)) setProperty(vm, target, key, getProperty(vm, source, key));
    }
    return target;
  }, 2);
  addNative(ObjectCtor, "is", (_vm, _this, args) => Object.is(args[0], args[1]), 2);
  vm.objectCtor = ObjectCtor;
  define("Object", ObjectCtor);

  const ArrayCtor = new NativeFunction("Array", (_vm, _this, args) => new GArray(args.slice()), {
    length: 1,
    construct: (_vm, args) => {
      if (args.length === 1 && typeof args[0] === "number") {
        if (!Number.isInteger(args[0]) || args[0] < 0) throw new RangeError("Invalid array length");
        return new GArray(new Array(args[0]).fill(undefined));
      }
      return new GArray(args.slice());
    },
  });
  addNative(ArrayCtor, "isArray", (_vm, _this, args) => args[0] instanceof GArray, 1);
  addNative(ArrayCtor, "of", (_vm, _this, args) => new GArray(args.slice()));
  vm.arrayCtor = ArrayCtor;
  define("Array", ArrayCtor);

  // ---- Math --------------------------------------------------------------
  const math = new GObject(null);
  math.props.set("PI", Math.PI); math.props.set("E", Math.E); math.props.set("LN2", Math.LN2); math.props.set("LN10", Math.LN10); math.props.set("SQRT2", Math.SQRT2);
  for (const name of ["abs", "floor", "ceil", "round", "trunc", "sqrt", "sin", "cos", "tan", "exp", "log", "log2", "log10", "sign", "cbrt"]) {
    addNative(math, name, (vm, _this, args) => Math[name](toNumber(vm, args[0])), 1);
  }
  addNative(math, "pow", (vm, _this, args) => Math.pow(toNumber(vm, args[0]), toNumber(vm, args[1])), 2);
  addNative(math, "min", (vm, _this, args) => Math.min(...args.map((x) => toNumber(vm, x))), 0);
  addNative(math, "max", (vm, _this, args) => Math.max(...args.map((x) => toNumber(vm, x))), 0);
  addNative(math, "random", (vm) => vm.random(), 0);
  define("Math", math);

  // ---- Error hierarchy ---------------------------------------------------
  const errorProto = new GObject(null);
  errorProto.props.set("name", "Error");
  errorProto.props.set("message", "");
  addNative(errorProto, "toString", (_vm, thisArg) => {
    const name = thisArg instanceof GObject ? (thisArg.props.get("name") ?? "Error") : "Error";
    const message = thisArg instanceof GObject ? (thisArg.props.get("message") ?? "") : "";
    return message ? `${name}: ${message}` : String(name);
  });
  vm.errorProto = errorProto;
  const makeErrorCtor = (name, parentProto = errorProto) => {
    const proto = name === "Error" ? errorProto : new GObject(parentProto);
    if (name !== "Error") proto.props.set("name", name);
    vm.errorPrototypes[name] = proto;
    const call = (vm, _this, args) => makeError(proto, name, args.length === 0 || args[0] === undefined ? "" : toStringValue(vm, args[0]));
    const ctor = new NativeFunction(name, call, {
      construct: (vm, args) => call(vm, undefined, args),
      prototypeObj: proto,
      length: 1,
    });
    proto.props.set("constructor", ctor);
    env.define(name, ctor, "const");
    return ctor;
  };
  makeErrorCtor("Error");
  makeErrorCtor("TypeError");
  makeErrorCtor("RangeError");
  makeErrorCtor("ReferenceError");
  makeErrorCtor("SyntaxError");
  vm.errorProto = errorProto;

  // ---- globalThis --------------------------------------------------------
  const globalObj = new GObject(null);
  for (const [name, binding] of env.bindings) globalObj.props.set(name, binding.value);
  env.define("globalThis", globalObj, "const");
  globalObj.props.set("globalThis", globalObj);
  vm.globalObject = globalObj;
}

function selectBuiltin(vm, args, g) {
  const cases = args[0];
  if (!(cases instanceof GArray)) throw new TypeError("select expects an array of cases");
  const descriptors = [];
  let defaultIndex = -1;
  for (let i = 0; i < cases.items.length; i++) {
    const item = cases.items[i];
    if (!(item instanceof GObject)) throw new TypeError("select case must be an object");
    const recvValue = getProperty(vm, item, "recv");
    const sendValue = getProperty(vm, item, "send");
    const hasRecv = recvValue !== undefined;
    const hasSend = sendValue !== undefined;
    if (hasRecv && hasSend) throw new TypeError("select case cannot have both recv and send");
    if (hasRecv || hasSend) {
      const channel = hasRecv ? recvValue : sendValue;
      if (!isChannelObject(channel)) throw new TypeError("select case channel must be a Channel");
      descriptors.push({ index: i, kind: hasRecv ? "recv" : "send", channel, state: channel.channelState, value: hasSend ? getProperty(vm, item, "value") : undefined });
      continue;
    }
    if (truthy(getProperty(vm, item, "default"))) {
      if (defaultIndex >= 0) throw new TypeError("select cannot have more than one default case");
      defaultIndex = i;
      continue;
    }
    throw new TypeError("select case needs recv, send, or default");
  }

  const ready = [];
  for (const desc of descriptors) {
    if (desc.kind === "recv" ? desc.state.isRecvReady() : desc.state.isSendReady()) ready.push(desc);
  }
  if (ready.length > 0) {
    const chosen = ready[vm.randomInt(ready.length)];
    return performSelectImmediate(vm, chosen);
  }
  if (defaultIndex >= 0) {
    return makeRecord([["index", defaultIndex], ["kind", "default"]]);
  }

  const ticket = { done: false };
  for (const desc of descriptors) {
    if (desc.kind === "recv") desc.state.enqueueRecv(g, ticket, desc.index);
    else desc.state.enqueueSend(g, desc.value, ticket, desc.index);
  }
  vm.scheduler.block(g, descriptors.length === 0 ? "select (empty, blocks forever)" : "select");
  return undefined;
}

function performSelectImmediate(vm, desc) {
  if (desc.kind === "recv") {
    const result = desc.state._tryRecvCore();
    if (result === null) throw new Error("select internal error: receive case was not ready");
    return makeRecord([
      ["index", desc.index], ["kind", "recv"],
      ["value", result.props.get("value")], ["ok", result.props.get("ok")],
    ]);
  }
  desc.state._trySendCore(desc.value);
  return makeRecord([["index", desc.index], ["kind", "send"]]);
}
