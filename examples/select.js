// select returns the chosen case's index/kind instead of using special syntax.
const a = new Channel(1);
const b = new Channel(1);

a.send("alpha");
let r = select([{ recv: a }, { recv: b }, { default: true }]);
print("ready:", r.index, r.kind, r.value);

r = select([{ recv: b }, { default: true }]);
print("no case:", r.index, r.kind);

go(function () {
  sleep(10);
  b.send("beta");
});
r = select([{ recv: a }, { recv: b }]);
print("blocked:", r.index, r.kind, r.value);

const out = new Channel(0);
go(function () { print("receiver:", out.recv().value); });
r = select([{ send: out, value: "sent through select" }]);
print("send:", r.index, r.kind);
