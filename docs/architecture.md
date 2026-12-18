# 引擎架构

```text
source.js ──Acorn──▶ ESTree ──compiler.js──▶ bytecode units
                                                   │
                              JIT (hot numeric) ◀──┤
                                                   ▼
                                 vm.js ── frames/goroutines ── scheduler.js
                                  │                                 │
                                  └─ values.js / builtins.js ◀── channel.js
```

## 模块分工

| 文件 | 责任 |
|---|---|
| `src/compiler.js` | `parseSource` 封装 Acorn；`Compiler` 把 ESTree 编为带作用域/跳转信息的栈式字节码。 |
| `src/values.js` | `Environment`、GORO 对象/数组/函数值模型、类型转换、属性访问、运算符语义。 |
| `src/vm.js` | 帧与操作数栈、指令分派、异常展开、宿主函数调用、调度主循环。 |
| `src/scheduler.js` | goroutine 就绪队列、状态迁移、虚拟时间定时器。 |
| `src/channel.js` | channel 缓冲、发送/接收等待队列、select 等待项、close 语义。 |
| `src/builtins.js` | `print/go/select/sleep/Channel/Math/Object/...` 以及数组/字符串/数字方法、Error 原型。 |
| `src/wasm-jit.js` | 把满足数值子集的函数 AST 降到手写 WebAssembly 二进制。 |
| `src/jit.js` | 热度阈值、已编译函数入口守卫、wasm trap 回退、统计。 |
| `src/index.js` | 公开 API：`runSource`、`runFile`、`compileSource`、`VM`。 |
| `src/cli.js` / `bin/goro.js` | 命令行入口与退出码。 |

## 编译单元与字节码

每个函数是一个 unit：`{ name, code, constants, children, isArrow, isProgram, arity, ast }`。`children` 保存嵌套函数，`CLOSURE idx` 在运行时捕获当前 `Environment`。

- 编译器维护词法作用域深度、`try` handler 深度和循环跳出点；`break`/`continue` 会发出 `POP_TRY`/`POP_SCOPE` 计数，避免把异常处理器留给跳转后的代码。
- `for (let ...)` 在测试点与 update 前各发一次 `CLONE_ENV`，使每次迭代和闭包得到独立绑定（与 JS 的 per-iteration environment 一致）。
- `try` 的 `PUSH_TRY catchIp` 记录当前操作数栈高度与当前环境；异常展开回到该帧时恢复栈/环境，并把抛出的值压栈交给 catch 绑定。
- `ast` 只供 JIT 做数值资格检查与降级；解释语义永远以字节码为准。

指令概览：常量/变量/作用域（`LOAD_CONST`, `LOAD`, `STORE`, `DEFINE`, `PUSH_SCOPE`, `POP_SCOPE`, `CLONE_ENV`, `TYPEOF_NAME`）、栈操作（`POP`, `DUP`, `DUP2`, `SWAP`）、算术与比较（`UNARY`, `BINARY`, `IS_NULLISH`）、跳转（`JUMP`, `JUMP_IF_FALSE`, `JUMP_IF_TRUE`）、对象/数组（`MAKE_ARRAY`, `MAKE_OBJECT`, `GET_PROP`, `SET_PROP`, `GET_INDEX`, `SET_INDEX`）、函数（`CLOSURE`, `CALL`, `NEW`, `ARG`, `ARG_REST`, `RETURN`）、异常（`PUSH_TRY`, `POP_TRY`, `THROW`）。

## 值模型

- 基本值沿用 JS：`undefined`、`null`、boolean、number、string。
- `GObject` 持有 `props: Map` 与 `proto`；`GArray` 是带 `items` 的 `GObject`；`GFunction` 持有字节码 unit 和闭包 `Environment`；`NativeFunction` 持有宿主回调与可选构造函数。
- 原始值的方法（字符串/数字/布尔）与数组方法存放在 VM 的方法表；普通对象通过 `proto` 链查找。属性键在 VM 内字符串化。
- 数组严格校验 `length` 设置；`try/catch` 中的宿主 `TypeError` 等会被转成 GORO 的 Error 对象。
- 0.1 没有垃圾回收：一次运行中的对象在运行结束后统一释放。

## 帧与异常

Goroutine `g` 保存 `frames: Frame[]`。每帧包含 `chunk`、`ip`、`env`、`thisValue`、`stack`、`handlers`、`args`、`isConstruct`。

- `CALL` 的栈布局是 `[thisArg, callee, ...args]`（方法调用会先 `DUP` 对象再取成员）；普通函数调用插入 `undefined` 作为 `thisArg`。
- 调用用户函数会压入新帧而不是递归调用宿主 JS；宿主原生方法直接在当前指令内执行并可能把 `g.state` 改成 `blocked`/`runnable`。
- 从帧 `RETURN` 后值写回调用者操作数栈；构造器调用若返回非对象，则使用 `this`。
- 未捕获异常会从当前帧开始逐帧展开；没有 handler 时记录 `GoroUncaughtError` 并终止调度。
- `g.pending` 保存被唤醒时要压回操作数栈的结果（或要重新抛出的错误）。这就是普通同步函数内部 `ch.recv()` 可阻塞、恢复后继续下一行的关键。

## 调度主循环（`VM.runUnit`）

```text
创建 main goroutine → ready 队列
loop:
  若 fatal 或 main 已 done → 结束
  若 ready 空且定时器可推进 → 拨虚拟时钟并唤醒到期 goroutine
  若 ready 仍空且有 blocked goroutine → 报 deadlock
  取 ready 队首 → 成为 current → 执行最多 quantum 条指令
  若仍然 running → 放回 ready 队尾；blocked/done 保持状态；yield 时已在队尾
```

Channel 只操作调度器的 `block`/`wake` 接口；所有状态迁移都发生在同一线程，所以不需要锁。goroutine 被唤醒时写入 `pending` 并进入 ready 队尾。

## JIT 接入点

`VM.callValue` 在压入用户函数帧之前询问 `jit.tryCall(fn, args)`；命中就拿到数值结果，否则压帧走解释器。`NEW` 路径不尝试 JIT。JIT 仅接受静态证明为数值子集的函数，入口守卫仅检查前 `arity` 个参数是否 `typeof === "number"`；没有泛型去优化帧或 OSR。详见 [jit.md](jit.md)。
