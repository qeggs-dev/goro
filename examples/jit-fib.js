// fib(30) makes millions of calls: after warm-up the numeric function is
// compiled to wasm by the self-hosted JIT. Try `--no-jit` to compare (see docs/jit.md).
function fib(n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}

print("fib(30) =", fib(30));
