# 已知边界（0.1.0）

这是 GORO **可行性验证（proof of concept）**的已知边界：它是一次垂直切片，不是完整 ECMAScript 实现，也不以生产可用为目标。以下均为已知且有意保留的限制。

## 语言与运行时

- 没有模块（`import`/`export`）、`class`、`async`/`await`、Promise、事件循环、生成器、`try/finally`、标签语句、`for...in`、`with`、`eval`、`Function` 构造器。
- 没有对象/数组展开、计算对象键、getter/setter、正则字面量、BigInt、可选链 `?.`、逻辑赋值 `&&=`/`||=`/`??=`、`delete`。
- `++`/`--` 只支持标识符（`obj.x++` 会编译失败）；复合赋值支持标识符与属性/下标。
- `var` 当前按块级绑定处理，没有函数级提升；函数声明也不提升。
- `for...of` 只按 `.length` 与整数下标迭代，不是通用迭代器协议；赋值解构不支持。
- 高阶数组方法（`map/filter/reduce/forEach/sort` 等）与函数 `call/apply/bind` 未实现；`Object.create`、`Object.defineProperty`、`JSON`、`Date`、`Map`、`Set`、`RegExp`、`console` 等也不存在。
- 对象字符串化是固定的（数组 join、Error 的 `Name: message`、普通对象 `[object Object]`），不会调用用户自定义 `toString`；`toString` 里的模板调用宿主 `String(value)` 同理不支持自定义强制转换。
- 没有垃圾回收：一次运行的内存由 VM 存活到运行结束。
- `globalThis` 是启动时内建绑定的一份快照对象；后续脚本声明的顶层变量不会反向出现在 `globalThis` 上。
- 默认每次运行 5,000,000 条字节码指令；超过会得到 `GoroStepLimitError`，可用 `maxSteps` / `--max-steps` 调整。
- 错误对象没有标准 JS 的 `.stack` 字符串；未捕获的宿主运行错误在结果的 `GoroUncaughtError` 上带 `goroStack`。

## 并发

- 单 OS 线程、单 VM 调度器（GOMAXPROCS=1）。goroutine 并发但不并行，不能利用多核。
- `sleep` 是调度器虚拟时间（没有就绪 goroutine 时直接跳到最近到期点），不是墙上时间定时器。
- 没有真实 I/O（文件、网络、定时器回调）接入；没有 `context` 取消、WaitGroup、工作窃取、多调度器。
- `main` 返回即结束程序，其余 goroutine 被放弃（Go 语义），不是「等待所有任务完成」。
- goroutine 之间共享堆，无数据竞争检测；这版也没有共享可变状态的线程安全问题（因为只有一个 OS 线程）。
- 未捕获异常在任一 goroutine 中都会终止整个运行；没有 `recover`。
- channel 没有泛型/静态类型检查；select 返回结果对象而不是语法级的块。

## JIT

- 只编静态数值子集；参数为 number、局部变量为 number、返回 number。非数字参数在入口守卫处回退解释器。
- 只支持函数声明/函数表达式；不支持默认/解构/rest 参数、箭头函数、`this`、闭包捕获的变量作为 JIT 局部（未声明的外部标识符会让资格失败）、全局变量或除直接自递归外的调用。
- **不支持循环**（`while`/`for`/`do...while`），不支持 `%`、`**`、位运算、数组/对象/字符串操作。这是为了保护调度器量子与 maxSteps 的边界。
- 不做 OSR、不做多层 tier、不做反馈型去优化；触发编译的当前调用仍解释执行，后续调用才用 JIT。
- wasm 层自递归绕过 VM 的字节码步数计数（因此 `steps` 变少）；有 wasm 全局入口计数用来确认命中。
- wasm trap 只在纯函数上回退解释器并停用该函数的 JIT；若解释再次遇到步数上限，会按普通错误报告。
- 性能没有承诺；wasm 调用有边界成本，小函数可能不划算。用 `--no-jit` 可对照。

## 安全与公开

- 没有安全沙箱：脚本能执行的副作用仅限本 VM 的 print/调度，不能读写文件、联网或起子进程；但这不构成针对恶意输入的安全边界。
- 仓库按公开 GitHub 水准编写：不含本机绝对路径、用户名、内网地址、会话 id 或凭据。
