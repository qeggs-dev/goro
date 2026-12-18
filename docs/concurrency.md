# 并发与调度

GORO 的并发不是 Promise 或 Node 事件循环的包装：**每个 goroutine 在 VM 里有自己的显式调用栈**。channel 阻塞时，VM 保存该 goroutine 的帧、指令指针和操作数栈，把它挂到 channel 的等待队列；调度器继续运行其他就绪 goroutine。

## Goroutine

```js
go(function (name) { print("hello", name); }, "gopher");
```

- `go(fn, ...args)` 是普通 JS 函数（没有额外的 `go` 语句语法）：创建一个新 goroutine 并立刻返回。
- 参数在调用 `go` 时求值；函数体稍后由调度器执行。
- goroutine 状态：`runnable` → `running` → 阻塞（channel / select / sleep）或 `done`。
- 调度器是 `GOMAXPROCS=1` 的公平轮转：就绪队列 FIFO，每次运行 256 条字节码指令后放回队尾。CPU 密集循环不会饿死其他 goroutine。
- `yieldNow()` 主动把当前 goroutine 放到就绪队尾（类似 `runtime.Gosched`）。
- goroutine 之间共享同一个堆；没有数据竞争的自动检测，也没有并行执行。

## Channel

`new Channel()` 或 `new Channel(capacity)` 创建无缓冲/有缓冲 channel。`capacity` 属性可读。

| 操作 | 行为 |
|---|---|
| `ch.send(v)` | 无缓冲：等到接收者直接交接；有缓冲：有空位立即写入，否则挂起当前 goroutine。关闭后发送抛错。 |
| `ch.recv()` | 返回 `{ value, ok }`；空时挂起当前 goroutine；缓冲耗尽且已关闭时返回 `{ value: undefined, ok: false }`。 |
| `ch.trySend(v)` | 非阻塞；成功 `true`，否则 `false`（关闭时抛错）。 |
| `ch.tryRecv()` | 非阻塞；成功返回 `{ value, ok }`，否则返回 `null`。 |
| `ch.close()` | 关闭 channel；重复关闭抛错。 |

语义要点：

- **无缓冲 channel 是 rendezvous**：发送方要等接收方；接收方可以直接接收已在等待的发送方的值。
- **有缓冲 channel 在槽位空出时唤醒等待的发送方**：接收者取走一个值后，队首发送方的值移入缓冲区、发送方恢复就绪。
- **关闭**：先让接收者读完缓冲区，之后 `recv` 得 `ok:false`；阻塞中的接收者会被唤醒并得到 `ok:false`；关闭后再 `send` 抛 `Error: send on closed channel`；阻塞中的发送者也会收到错误。
- 等待队列中的 select 候选项有 `ticket.done` 标记，被同一 select 的其他分支唤醒后，陈旧等待项会被惰性清理。

## select

`select(cases)` 接收 case 对象数组：

```js
const r = select([
  { recv: inbox },              // index 0
  { recv: quit },               // index 1
  { send: outbox, value: 42 },  // index 2
  { default: true },             // index 3
]);
```

- 有就绪通信分支时，在所有就绪分支中**均匀随机**选择一个，立即执行并返回：
  - recv：`{ index, kind: "recv", value, ok }`
  - send：`{ index, kind: "send" }`
- 没有就绪分支且有 default 时：返回 `{ index, kind: "default" }`。
- 没有就绪分支且没有 default 时：当前 goroutine 挂起，并在每个通信分支上登记；某个 channel 完成交接或关闭时，对应分支被唤醒并返回结果。
- 每个 case 只能有 `recv` 或 `send` 之一；default 至多一个；未知形状抛 `TypeError`。`select([])` 会永久阻塞，从而触发死锁诊断。
- 选择随机数来自 VM 的可播种 PRNG（`new VM({ seed })`），同一 seed 可复现。

## 定时器与 `sleep(ms)`

`sleep(ms)` 挂起当前 goroutine，加入调度器的定时器队列。GORO 0.1 使用**虚拟时钟**：当没有就绪 goroutine 时，调度器把时间直接拨到最近的到期时间并唤醒相应定时器；有就绪 goroutine 时时间不前进。这使并发示例与测试确定、快速，不会真的等待墙上时间，也没有 host I/O 接入。

## 结束、错误与诊断

- **main 返回即程序结束**（与 Go 相同）：还处于就绪/阻塞状态的 goroutine 被放弃。要等待它们，就使用 `done` channel。
- **非 main goroutine 的未捕获异常**会终止整次运行，错误消息带有 goroutine id（例如 `Uncaught Error: boom (goroutine 2)`），并附 `goroStack`。
- **死锁检测**：就绪队列为空、没有未来定时器、仍有被阻塞的 goroutine 时，报 `GoroDeadlockError`，消息形如 `all goroutines are asleep - deadlock! goroutine 1 (channel receive)`。
- 每次运行的字节码指令数有上限（默认 5,000,000，可用 `maxSteps` / `--max-steps` 调整）；`tests` 里也用更小的预算。JIT 调用不增加这个计数（见 JIT 边界）。
- 单线程调度没有并行、抢占式内核线程或线程间内存模型；它只保证合作式让出或 256 条指令量子的公平轮转。

## 例子

```js
const jobs = new Channel(2);
const done = new Channel(0);

go(function () {
  while (true) {
    const job = jobs.recv();
    if (!job.ok) break;
    print("job", job.value);
  }
  done.send(true);
});

jobs.send(1);
jobs.close();
done.recv();
```

更多可运行示例在 [examples](../examples)：`ping-pong.js`、`fan-in.js`、`select.js`、`timers.js`、`deadlock.js`。
