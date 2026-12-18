# 验证记录

运行环境：Node.js 24（`package.json` 要求 Node 22+），零第三方测试依赖。所有命令都在仓库根目录执行。

> 本项目仅用于可行性验证；下面的通过项只证明这条技术路线在当前范围内能工作，不代表完整 ECMAScript 一致性或生产质量。

## 命令

```sh
npm install
npm test                  # node --test --test-isolation=none
npm run verify            # node tools/verify.mjs
node bin/goro.js examples/hello.js
node bin/goro.js examples/ping-pong.js
node bin/goro.js examples/fan-in.js
node bin/goro.js examples/select.js
node bin/goro.js examples/timers.js
node bin/goro.js examples/jit-fib.js
node bin/goro.js examples/deadlock.js     # 预期退出码 1 + 死锁诊断
```

`--test-isolation=none` 是 Windows 的 DSH workspace-write 沙箱下运行 Node test runner 的已知要求（默认每文件子进程隔离会被沙箱挡下）；测试本身不依赖外部进程。

## 验收结果（0.1.0）

| 项目 | 结果 |
|---|---|
| 单元/集成测试 | `40 tests / 40 pass`，0 fail |
| `node tools/verify.mjs` | `ALL PASS 8/8` |
| 语言核心 | 闭包、解构、`try/catch`、`for-let` 每次迭代绑定、数组/对象方法与原型断言通过 |
| 并发核心 | goroutine、缓冲/无缓冲 channel、close、select、定时器、量子抢占、死锁检测全部通过 |
| JIT 差分 | `fib(20)` 解释器 350,263 VM 步 ↔ JIT 198 VM 步；两边输出均为 `6765`；`wasmEntries=21883`，`executions=9`（`jitThreshold=8`） |
| 示例 | 6 个成功示例退出码 0；`deadlock.js` 按文档预期以退出码 1 报 `all goroutines are asleep - deadlock!` |
| 公开基线扫描 | 未发现盘符/用户目录、内网地址、会话 id、访问令牌/私钥；`src/` 不使用 `node:vm`、`child_process`、`new Function` 或 `eval` |

### 示例输出摘要

- `hello.js`：`hello from GORO` / `fib(10) = 55` / `a JS engine with Go-style concurrency`。
- `ping-pong.js`：`worker 1` 与 `main 2` 交替，一直到 `main 6`。
- `fan-in.js`：9 条 `square` 与 `total 285`（各 worker 的先后次序可不同，总和固定）。
- `select.js`：`ready: 0 recv alpha`、`no case: 1 default`、`blocked: 1 recv beta`、`receiver: sent through select`、`send: 0 send`。
- `timers.js`：`A 1 / B 1 / A 2 / B 2 / A 3`，虚拟时钟在 30ms 处结束。
- `jit-fib.js`：`fib(30) = 832040`。
- `deadlock.js`：先打印 `waiting forever...`，随后 stderr 报死锁，退出码 1。

### 这些数字说明什么

- `steps` 是该次运行消耗的字节码指令数，不是墙上时间；`fib` 的步数差证明了热函数进入 wasm 后绕过了字节码解释，以及 wasm 内自递归由 `calls` global 计入 `wasmEntries`。
- 数字是确定性的版本行为，不是跨版本/跨机器的性能承诺；是否更快需用 `--no-jit` 做同输入 A/B。

## 已验证的 JIT 反例

- 参数不在数值子集：入口守卫拒绝并回退解释器（`guardMisses` 增加），之后数值参数仍命中 JIT。
- 带循环/字符串/对象/非简单参数的函数：资格编译失败只记一次，继续解释执行。
- `jit:false` 或高于当前调用次数的 `jitThreshold`：没有任何编译或 wasm 执行。
- `new Pair(...)`：构造器路径不走数值 JIT。

## 未覆盖与边界

- 未跑 Test262/其它全量 ECMAScript 一致性套件；只验证 [language.md](language.md) 中列出的子集，其余边界见 [boundaries.md](boundaries.md)。
- 目前在 Windows + Node 24 上实际运行；Node 22+ 通过语法/内置 API 兼容。
- 真实网络/文件 I/O 与墙上时间定时器不在 0.1 范围内。
- JIT 只做数值子集和入口守卫的差分测试；没有做性能排行榜或跨平台机器码测试。
