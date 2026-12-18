# GORO

> **定位：可行性验证（proof of concept）。** 本项目只用于验证一条技术路线能否走通，**不是生产级、完整或兼容全部 ECMAScript 的 JS 引擎**，也不承诺稳定性、安全性、性能或长期维护。

验证内容：**Acorn 负责语法解析**；字节码编译器、栈式 VM、值模型、Go 式并发调度与数值 JIT 都由本仓库自行实现。

## 这个验证覆盖了什么

- 字节码 VM：闭包、箭头函数、解构、默认/剩余参数、模板字符串、`try/catch`、数组/对象常用方法。
- Go 式并发：`go(fn, ...args)`、缓冲/无缓冲 `Channel`、`send/recv/close`、`select`、`sleep`，自带公平轮转调度与死锁检测。
- 数值 Wasm JIT：热函数按静态数值子集编译为 WebAssembly，入口参数守卫失败时退回解释器；可用 `--no-jit` 关闭。
- 只有一个第三方解析依赖：Acorn。测试用 Node 内置 test runner，无其他依赖。

需要 Node.js 22+。

## 快速开始

```sh
npm install
node bin/goro.js examples/hello.js
node bin/goro.js examples/ping-pong.js
node bin/goro.js examples/jit-fib.js
```

```js
const ch = new Channel(0);
go(function () {
  print("worker got", ch.recv().value);
});
ch.send("hello");
```

> 和 Go 一样，main 返回即结束程序；要等待别的 goroutine，就让它结束时往 done channel 发一个值，main 再 `recv()`。

## 文档索引

- [语言范围与运行规则](docs/language.md)
- [并发与调度语义](docs/concurrency.md)
- [引擎架构](docs/architecture.md)
- [数值 JIT](docs/jit.md)
- [JIT 参考与研究记录](docs/references.md)
- [已知边界](docs/boundaries.md)
- [验证方式](docs/verification.md)

## 开发

```sh
npm test
npm run verify
```

## 许可证

[MIT](LICENSE)
