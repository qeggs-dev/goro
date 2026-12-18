# GORO

一个从零写的小型 JavaScript 引擎：自研词法、语法、字节码 VM 与运行时，并把 **Go 式并发**（goroutine、channel、select、公平调度与死锁检测）做成一等能力。

> 0.1.0 · 仍在快速成形。完整语言范围、并发语义和边界见下方文档。

## 快速开始

需要 Node.js 22 或更新版本，零第三方依赖。

```sh
node bin/goro.js examples/hello.js
node bin/goro.js examples/fan-in.js
node --test --test-isolation=none
```

```js
const ch = new Channel(1);
go worker(ch);
ch.send("hello");
print(ch.recv().value);

function worker(ch) {
  print("worker got", ch.recv().value);
}
```

## 文档

- [语言范围](docs/language.md)
- [并发与调度](docs/concurrency.md)
- [引擎架构](docs/architecture.md)
- [已知边界](docs/boundaries.md)
- [验证方式](docs/verification.md)

## 许可证

[MIT](LICENSE)
