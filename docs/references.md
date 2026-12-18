# 参考研究与许可说明

用户要求「JIT 可以参考已有实现，但由子代理去读，主代理不碰那些代码，实现要自己做」。实际执行如下：

- 子代理 `jit-scout` 只读公开设计文档（未查看或抄写参考源码），向主代理返回了原理性笔记。
- 主代理没有读取参考实现源码；`src/wasm-jit.js`、`src/jit.js` 的代码、wasm 二进制编码与测试都是本项目按自己的 VM 写的。
- 参考的是公开思想，不是代码：没有依赖 V8、LuaJIT、CPython 或任何 JIT 库。运行时依赖只有 Acorn（MIT，仅用于 JS 语法解析）。

## 查阅的公开资料

- V8 Sparkplug（非优化基线编译器，直接从 bytecode 线性生成机器码，保留解释器兼容帧）：<https://v8.dev/blog/sparkplug>
- V8 Maglev（类型反馈特化、守卫与 deopt 思路）：<https://v8.dev/blog/maglev>
- CPython 3.13 What's New（JIT 试验性与反馈）：<https://docs.python.org/3/whatsnew/3.13.html>
- PEP 744（CPython JIT 的边界与取舍）：<https://peps.python.org/pep-0744/>
- LuaJIT 扩展与运行参数（热度阈值、可关闭、内存预算）：<https://luajit.org/ext_jit.html> · <https://luajit.org/running.html>
- MDN exported wasm functions（JS→wasm 边界转换）：<https://developer.mozilla.org/en-US/docs/WebAssembly/Guides/Exported_functions>
- WebAssembly 数值语义（除法/trap 等）：<https://webassembly.github.io/spec/core/exec/numerics.html>

## 吸收到 GORO 的具体原则

1. **语义先行，解释器是唯一 oracle**：JIT 从静态数值子集做类型证明，不做反馈猜测；入口只做 number 标签守卫，不建通用 deopt 帧。
2. **首版只编纯数值函数与直接自递归**：不编属性访问、外部调用或 channel 操作；避免 trap 重跑会重复副作用。
3. **资格失败只禁用该函数**：`compileFailures` 记录一次，后续始终解释执行；入口守卫失败属正常回退。
4. **热度按函数入口计数**：当前调用继续解释，后续调用用 JIT；不做 OSR，不搬解释器栈。
5. **明确不编循环**：wasm 原生递归绕过显式帧栈，而不受量子调度的循环会破坏公平性与步数上限；0.1 不支持循环是边界。
6. **验证真实命中**：wasm 全局计数器计入内部递归；`executions` 与 `wasmEntries` 分开统计；测试做 JIT on/off 同输入差分，并用 VM 步数差确认确实在 wasm 执行。
7. **不照搬重型机制**：copy-and-patch 模板、SSA、寄存器分配、LuaJIT trace/side trace 一类方案与我们的收益不匹配；一个函数一个缓存 wasm module 已够用。

参考只是在设计层面；若后续引入其它项目的代码或文档片段，会在对应文件明确标注其来源与许可证。
