# GORO 语言范围

GORO 用 Acorn 解析标准 JavaScript 脚本（`sourceType: "script"`、`ecmaVersion: "latest"`），再把 ESTree 编译成自有字节码。**解析覆盖的语法多于 VM 当前实现的语义**：不支持的节点会在编译期报 `GoroSyntaxError`，不会悄悄按别的方式执行。

## 支持的语法

- 声明：`let`、`const`、`var`（三者均为块级绑定；`var` 不做函数级提升，函数声明也不提升）。
- 函数：声明、函数表达式、箭头函数（词法 `this` 与词法 `arguments`）、默认参数、剩余参数、数组/对象解构参数。
- 表达式：数字/字符串/布尔/`null`、数组与对象字面量、模板字符串、一元/二元/逻辑/空值合并（`??`）、条件、逗号、赋值与复合赋值、`++`/`--`、调用、成员/下标访问、`new`、`typeof`。
- 语句：块、`if/else`、`while`、`do/while`、`for`、`for...of`、`switch`、`break`/`continue`（循环内、无标签）、`return`、`throw`、`try/catch`。
- 异常：`Error`、`TypeError`、`RangeError`、`ReferenceError`、`SyntaxError` 构造器与 `instanceof`；跨函数抛出的异常可按调用栈展开到 `catch`。
- 原型的基础部分：用户构造函数的 `prototype`、方法调用 `this`、`new` 返回对象覆盖 `this` 的规则、`instanceof`（另支持 `[] instanceof Array` 与对象 `instanceof Object`）。

`for (let i = 0; ...)` 每次迭代有独立的绑定，闭包捕获的是当次迭代的值（与标准 JS 行为一致）；注意这与 GORO 的 `var` 没有函数级提升并不矛盾：这里的 `var` 也按块级处理。

## 全局对象与内建

顶层 `this` 是 `globalThis`；普通函数直接调用时 `this` 为 `undefined`（近似 strict mode）。

- 运行时：`print`、`go(fn, ...args)`、`Channel`、`select`、`sleep`、`yieldNow`。
- 异常：`Error`、`TypeError`、`RangeError`、`ReferenceError`、`SyntaxError`。
- 工具：`Math`（常量及 `abs/floor/ceil/round/trunc/sqrt/sin/cos/tan/exp/log/log2/log10/sign/cbrt/pow/min/max/random`）、`Number`（含 `isNaN`/`isFinite`/`isInteger` 等）、`String`（含 `fromCharCode`）、`Boolean`、`parseInt`、`parseFloat`、`isNaN`、`isFinite`。
- 容器：`Array(...)` / `new Array(n)`、`Array.isArray`、`Array.of`；`Object.keys`、`Object.values`、`Object.entries`、`Object.assign`、`Object.is`。
- 数组方法：`push`、`pop`、`shift`、`unshift`、`slice`、`splice`、`join`、`indexOf`、`lastIndexOf`、`includes`、`reverse`、`concat`、`fill`、`at`、`toString`。
- 字符串方法：`charAt`、`charCodeAt`、`slice`、`substring`、`substr`、`indexOf`、`lastIndexOf`、`includes`、`startsWith`、`endsWith`、`toUpperCase`、`toLowerCase`、`trim`、`trimStart`、`trimEnd`、`repeat`、`concat`、`split`、`replace`、`replaceAll`、`padStart`、`padEnd`、`at`、`toString`。
- 数字/布尔方法：`toString(radix)`、`toFixed`、布尔 `toString`。
- 常量：`undefined`、`NaN`、`Infinity`、`globalThis`。

## 关键规则

- `print(...args)` 用空格连接并换行；`undefined`、`null`、数组、普通对象的打印使用各自的字符串化规则。
- 未声明变量读取抛 `ReferenceError`；给未声明变量赋值也抛 `ReferenceError`（没有隐式全局）。
- `const` 重新赋值抛 `TypeError`。
- 数字是 JS `number`（双精度），`NaN`/`±Infinity`/`-0` 按 JS 规则参与比较与运算。
- 对象字面量只支持静态非计算属性和方法简写；数组/对象解构可用，但赋值解构（`[a, b] = ...`）尚未实现。
- `for...of` 目前按 `.length` 与整数下标迭代（数组、字符串、类数组），不是通用迭代器协议。
- 内置方法中的高阶回调（`map`、`filter`、`reduce`、`forEach`、`sort` 等）尚未实现；请用循环。

## 尚不支持的常见 JS 特性

模块（`import`/`export`）、`class`、`async`/`await`、Promise / 事件循环、生成器、`try/finally`、`switch` 之外的标签语句、`for...in`、对象/数组展开、对象计算属性、getter/setter、正则字面量、BigInt、可选链 `?.`、逻辑赋值 `&&=`/`||=`/`??=`、`delete`、`eval`、`Function`、`with`。完整的边界与原因见 [boundaries.md](boundaries.md)。
