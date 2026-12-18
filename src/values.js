/** GORO value model, environments, conversions and property access. */

export class Environment {
  constructor(parent = null) {
    this.parent = parent;
    this.bindings = new Map();
  }

  define(name, value, kind = "let") {
    this.bindings.set(name, { value, kind });
  }

  find(name) {
    let env = this;
    while (env) {
      const binding = env.bindings.get(name);
      if (binding) return { env, binding };
      env = env.parent;
    }
    return null;
  }
}

export class GObject {
  constructor(proto = null) {
    this.props = new Map();
    this.proto = proto;
    this.internalKind = null;
  }
}

export class GArray extends GObject {
  constructor(items = []) {
    super(null);
    this.items = items;
  }
}

export class GFunction extends GObject {
  constructor(unit, closureEnv, name = null) {
    super(null);
    this.unit = unit;
    this.closureEnv = closureEnv;
    this.name = name ?? unit.name ?? "anonymous";
    this.prototypeObj = new GObject(null);
    this.prototypeObj.props.set("constructor", this);
    this.lexicalThis = undefined;
    this.props.set("name", this.name);
    this.props.set("length", unit.arity ?? 0);
  }
}

export class NativeFunction extends GObject {
  constructor(name, callFn, options = {}) {
    super(null);
    this.name = name;
    this.callFn = callFn;
    this.constructFn = options.construct ?? null;
    this.prototypeObj = options.prototypeObj ?? null;
    this.internalKind = "native";
    this.props.set("name", name);
    if (options.length !== undefined) this.props.set("length", options.length);
  }
}

export function isObject(value) {
  return value instanceof GObject;
}

export function isCallable(value) {
  return value instanceof GFunction || value instanceof NativeFunction;
}

export function makeRecord(entries) {
  const object = new GObject(null);
  for (const [key, value] of entries) object.props.set(key, value);
  return object;
}

export function makeError(proto, name, message) {
  const object = new GObject(proto || null);
  object.internalKind = "error";
  object.props.set("name", name);
  object.props.set("message", message);
  return object;
}

export function typeOf(value) {
  if (value === undefined) return "undefined";
  if (value === null) return "object";
  if (value instanceof GFunction || value instanceof NativeFunction) return "function";
  if (value instanceof GObject) return "object";
  return typeof value;
}

export function truthy(value) {
  if (value === undefined || value === null) return false;
  if (value instanceof GObject) return true;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.length > 0;
  if (typeof value === "boolean") return value;
  return Boolean(value);
}

export function toPropertyKey(vm, key) {
  if (typeof key === "string") return key;
  if (typeof key === "number") return String(key);
  if (typeof key === "boolean" || key === null || key === undefined) return String(key);
  if (key instanceof GObject) return toStringValue(vm, key);
  return String(key);
}

function isArrayIndexKey(key) {
  if (typeof key !== "string" || key.length === 0) return false;
  if (key === "0") return true;
  if (!/^[1-9][0-9]*$/.test(key)) return false;
  const n = Number(key);
  return Number.isSafeInteger(n) && n < 0xffffffff;
}

export function toStringValue(vm, value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "0";
    return String(value);
  }
  if (typeof value === "bigint") return String(value);
  if (value instanceof GArray) {
    return value.items.map((item) => (item === null || item === undefined ? "" : toStringValue(vm, item))).join(",");
  }
  if (value instanceof GFunction) return `function ${value.name}() { [GORO code] }`;
  if (value instanceof NativeFunction) return `function ${value.name}() { [native code] }`;
  if (value instanceof GObject) {
    if (value.internalKind === "channel") {
      const state = value.channelState;
      return `[Channel capacity=${state.capacity} buffered=${state.buffer.length} closed=${state.closed}]`;
    }
    if (value.internalKind === "error") {
      const name = value.props.get("name") ?? "Error";
      const message = value.props.get("message") ?? "";
      return message ? `${name}: ${message}` : String(name);
    }
    if (typeof value.props.get("toString") === "function") {
      // Host-native toString helpers are unusual; custom JS getters are not invoked here.
    }
    return "[object Object]";
  }
  return String(value);
}

export function toPrimitive(vm, value) {
  if (value instanceof GObject) return toStringValue(vm, value);
  return value;
}

export function toNumber(vm, value) {
  if (value === undefined) return NaN;
  if (value === null) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "") return 0;
    return Number(text);
  }
  if (value instanceof GObject) return Number(toStringValue(vm, value));
  return Number(value);
}

export function toInteger(value) {
  const number = Number(value);
  if (Number.isNaN(number)) return 0;
  if (!Number.isFinite(number) || number === 0) return number === Infinity ? Infinity : number === -Infinity ? -Infinity : 0;
  return Math.trunc(number);
}

export function toInt32(value) {
  return Number(value) | 0;
}

export function strictEquals(a, b) {
  if (a instanceof GObject || b instanceof GObject) return a === b;
  return a === b;
}

export function sameValueZero(a, b) {
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) return true;
  return strictEquals(a, b);
}

export function looseEquals(vm, a, b) {
  if (strictEquals(a, b)) return true;
  const aNullish = a === null || a === undefined;
  const bNullish = b === null || b === undefined;
  if (aNullish || bNullish) return aNullish && bNullish;
  if (typeof a === "boolean") return looseEquals(vm, a ? 1 : 0, b);
  if (typeof b === "boolean") return looseEquals(vm, a, b ? 1 : 0);
  if (typeof a === "number" && typeof b === "string") return a === toNumber(vm, b);
  if (typeof a === "string" && typeof b === "number") return toNumber(vm, a) === b;
  if (a instanceof GObject && !(b instanceof GObject)) return looseEquals(vm, toPrimitive(vm, a), b);
  if (!(a instanceof GObject) && b instanceof GObject) return looseEquals(vm, a, toPrimitive(vm, b));
  return false;
}

export function getProperty(vm, object, key) {
  if (object === null || object === undefined) {
    throw new TypeError(`Cannot read properties of ${object} (reading '${String(key)}')`);
  }
  const name = toPropertyKey(vm, key);
  if (typeof object === "string") {
    if (name === "length") return object.length;
    if (isArrayIndexKey(name)) {
      const index = Number(name);
      return index < object.length ? object[index] : undefined;
    }
    const method = vm.stringMethods?.get(name);
    return method;
  }
  if (typeof object === "number") return vm.numberMethods?.get(name);
  if (typeof object === "boolean") return vm.booleanMethods?.get(name);
  if (object instanceof GArray) {
    if (name === "length") return object.items.length;
    if (isArrayIndexKey(name)) {
      const index = Number(name);
      return index < object.items.length ? object.items[index] : undefined;
    }
    if (object.props.has(name)) return object.props.get(name);
    return vm.arrayMethods?.get(name);
  }
  if (object instanceof GFunction) {
    if (name === "prototype") return object.prototypeObj;
  }
  if (object instanceof GObject) {
    let current = object;
    while (current) {
      if (current.props.has(name)) return current.props.get(name);
      current = current.proto;
    }
    return undefined;
  }
  return undefined;
}

export function setProperty(vm, object, key, value) {
  if (object === null || object === undefined) {
    throw new TypeError(`Cannot set properties of ${object} (setting '${String(key)}')`);
  }
  if (!(object instanceof GObject)) {
    throw new TypeError("Cannot create property on primitive value");
  }
  const name = toPropertyKey(vm, key);
  if (object instanceof GArray) {
    if (name === "length") {
      const next = Number(value);
      if (!Number.isInteger(next) || next < 0 || next > 0xffffffff) throw new RangeError("Invalid array length");
      if (next < object.items.length) object.items.length = next;
      else while (object.items.length < next) object.items.push(undefined);
      return value;
    }
    if (isArrayIndexKey(name)) {
      const index = Number(name);
      while (object.items.length < index) object.items.push(undefined);
      object.items[index] = value;
      return value;
    }
  }
  object.props.set(name, value);
  return value;
}

export function hasProperty(vm, object, key) {
  if (object === null || object === undefined) {
    throw new TypeError("Cannot use 'in' operator to search in null or undefined");
  }
  if (!(object instanceof GObject) && typeof object !== "string") {
    throw new TypeError("Cannot use 'in' operator to search in a primitive");
  }
  const name = toPropertyKey(vm, key);
  if (typeof object === "string") {
    return name === "length" || (isArrayIndexKey(name) && Number(name) < object.length);
  }
  if (object instanceof GArray) {
    if (name === "length" || (isArrayIndexKey(name) && Number(name) < object.items.length)) return true;
    if (object.props.has(name)) return true;
    return Boolean(vm.arrayMethods?.has(name));
  }
  let current = object;
  while (current) {
    if (current.props.has(name)) return true;
    current = current.proto;
  }
  return false;
}

export function unaryOp(vm, operator, value) {
  switch (operator) {
    case "-": return -toNumber(vm, value);
    case "+": return toNumber(vm, value);
    case "!": return !truthy(value);
    case "~": return ~toInt32(toNumber(vm, value));
    case "typeof": return typeOf(value);
    case "void": return undefined;
    default: throw new Error(`Unsupported unary operator: ${operator}`);
  }
}

export function binaryOp(vm, operator, left, right) {
  switch (operator) {
    case "+": {
      const l = toPrimitive(vm, left);
      const r = toPrimitive(vm, right);
      if (typeof l === "string" || typeof r === "string") return toStringValue(vm, l) + toStringValue(vm, r);
      return toNumber(vm, l) + toNumber(vm, r);
    }
    case "-": return toNumber(vm, left) - toNumber(vm, right);
    case "*": return toNumber(vm, left) * toNumber(vm, right);
    case "/": return toNumber(vm, left) / toNumber(vm, right);
    case "%": return toNumber(vm, left) % toNumber(vm, right);
    case "**": return toNumber(vm, left) ** toNumber(vm, right);
    case "===": return strictEquals(left, right);
    case "!==": return !strictEquals(left, right);
    case "==": return looseEquals(vm, left, right);
    case "!=": return !looseEquals(vm, left, right);
    case "<": case "<=": case ">": case ">=": {
      const l = toPrimitive(vm, left);
      const r = toPrimitive(vm, right);
      if (typeof l === "string" && typeof r === "string") {
        if (operator === "<") return l < r;
        if (operator === "<=") return l <= r;
        if (operator === ">") return l > r;
        return l >= r;
      }
      const a = toNumber(vm, l);
      const b = toNumber(vm, r);
      if (operator === "<") return a < b;
      if (operator === "<=") return a <= b;
      if (operator === ">") return a > b;
      return a >= b;
    }
    case "&": return toInt32(toNumber(vm, left)) & toInt32(toNumber(vm, right));
    case "|": return toInt32(toNumber(vm, left)) | toInt32(toNumber(vm, right));
    case "^": return toInt32(toNumber(vm, left)) ^ toInt32(toNumber(vm, right));
    case "<<": return toInt32(toNumber(vm, left)) << (toInt32(toNumber(vm, right)) & 31);
    case ">>": return toInt32(toNumber(vm, left)) >> (toInt32(toNumber(vm, right)) & 31);
    case ">>>": return toInt32(toNumber(vm, left)) >>> (toInt32(toNumber(vm, right)) & 31);
    case "in":
      if (!(right instanceof GObject)) throw new TypeError("Cannot use 'in' operator to search for a key in a non-object");
      return hasProperty(vm, right, left);
    case "instanceof": {
      if (!isCallable(right)) throw new TypeError("Right-hand side of 'instanceof' is not callable");
      if (!(left instanceof GObject)) return false;
      if (vm && vm.arrayCtor === right) return left instanceof GArray;
      if (vm && vm.objectCtor === right) return true;
      const prototype = right.prototypeObj ?? null;
      if (!(prototype instanceof GObject)) return false;
      let current = left.proto;
      while (current) {
        if (current === prototype) return true;
        current = current.proto;
      }
      return false;
    }
    default: throw new Error(`Unsupported binary operator: ${operator}`);
  }
}

export function displayValue(vm, value) {
  if (typeof value === "string") return value;
  return toStringValue(vm, value);
}
