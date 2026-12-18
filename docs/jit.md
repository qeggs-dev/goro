# 数值 JIT

0.1 的 JIT 是**自行实现**的一层：把已经热起来的纯数值 JS 函数在运行时编译成 WebAssembly 模块，由 Node 内置的 wasm 引擎生成并执行原生代码。它不复制任何参考实现的代码；研究笔记见 [references.md](references.md)。

## 为什么是 Wasm 后端

- 宿主是 Node/JS；手写 x86-64 机器码还需要可执行内存、ABI 与平台分支。Wasm 提供了可移植、经过引擎验证的机器码后端。
- 我们只编**数值**子集：参数是 number，局部变量是 number，返回 number。值直接映射为 wasm `f64`，不需要把 `GObject`、字符串、帧或 `Environment` 跨进线性内存。
- 不是 `new Function` 源码特化：字节码 VM 仍保留解释器；JIT 输出的是真正的 wasm 二进制（开发中手写了 type/function/global/export/code 段）。

## 资格：静态数值子集

函数需同时满足：

- 是函数声明或函数表达式（不是箭头函数），非 async/generator；参数全是简单标识符（无默认值/解构/rest）。
- 函数体所有路径都以返回**数字**的 `return` 结束（`if` 的两支都 return 也算）。
- 语句只使用：空语句、块、变量声明（标识符 + 数字表达式初始化）、表达式语句、`if/else`、`return`。
- 表达式只使用：数字字面量、局部标识符、`+ - * /`、比较（`< <= > >= == === != !==`）、一元 `-`/`+`、一元 `!`（条件中）、`&&`/`||`（条件中）、条件表达式、对局部变量的 `=` 与 `+= -= *= /=`、`++`/`--`、同参数个数的直接自递归调用。
- 没有循环、属性访问、数组/对象、字符串、全局变量、其它函数调用、`this`、`try/catch`、`throw` 或 channel 操作。

不满足就只记录一次编译失败（`jit.compileFailures`），以后继续解释执行。

## 编译与执行流程

1. 函数被解释调用累计到阈值（默认 32 次；`jitThreshold` / `--jit-threshold` 可调）。当前这次调用仍走解释器。
2. 从 unit 保留的原始 ESTree 做资格检查与数值类型证明，再生成一个 wasm 模块：参数与返回均为 `f64`，模块带一个自增的 mutable i32 global `calls`（每次进入函数都加一，包含 wasm 内部递归），导出 `main` 函数与 `calls`。
3. 后续进入该函数时做**入口守卫**：实参数至少达到函数 arity，且前 arity 个参数都是 JS number。全部通过就在 wasm 里执行并返回数字；否则（少参、字符串、对象等）本次调用回退解释器，`jit.guardMisses++`。
4. wasm 自递归是函数索引 0 的直接 `call`，不再经过 VM 与入口守卫；`calls` global 能看到这类内部入口数量（`jit.wasmEntries`）。
5. 如果 wasm 抛 trap（如递归过深导致栈溢出），仅因为该子集是纯函数，才关闭这个函数的 JIT 并让本次调用重新走解释器；`jit.traps++`。
6. 入口守卫失败只影响本次调用；下一次参数是数字仍可用 JIT。没有 OSR：刚触发编译的那次已解释的调用不会中途切到 wasm。

重点：**不编译循环**不是遗漏，而是安全边界。Wasm 调用在 JS 栈上不可被调度器中途打断，若 JIT 里有无限循环，goroutine 的量子调度、`yieldNow`、死锁检测与 maxSteps 都会失效；0.1 宁可只编无循环的递归/算术函数，也不让原生代码逃出调度器的可见范围。未来若加循环，需要先有显式 fuel/检查点与可中断的 wasm 入口。

## 统计与关闭

`runSource` / `VM.runUnit` 的结果包含 `jit`：

```json
{
  "enabled": true, "threshold": 8, "compilations": 1, "compileFailures": 0,
  "executions": 9, "wasmEntries": 21883, "guardMisses": 0, "traps": 0,
  "compiled": ["fib/1"]
}
```

这里的数字来自验收的 `fib(20)` 对照：同一输入下解释器约 350,263 条 VM 指令，JIT 只执行 198 条（前 8 次调用热身、后续在 wasm 内递归）；实例与步数都会由 `tests/jit.test.js` 检查。`jit.executions` 是 JS→wasm 入口次数；`jit.wasmEntries` 还包含 wasm 内的自递归入口。

- `runSource(src, { jit: false })` 或 CLI `--no-jit` 完全关闭 JIT。
- `jitThreshold` 可调（CLI：`--jit-threshold N`）。
- 用 `node bin/goro.js examples/jit-fib.js` 看 `fib(30)`；`--no-jit` 时它需要更大 `--max-steps` 并慢得多。

## 差分验证

`tests/jit.test.js` 对同一源分别 `jit:false` 与 `jit:true`，要求 stdout 完全一致，并覆盖：fib 数值结果、阶乘自递归、NaN/±0/Infinity 比较与真值、守卫拒绝（字符串参数回退）、资格失败（带循环的函数只计一次失败并继续解释）、阈值以下不编译、`new` 路径不 JIT、wasm 入口计数等。解释器是语义 oracle；JIT 不改变解释器的任何状态。
