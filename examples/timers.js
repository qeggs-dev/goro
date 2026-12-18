// sleep uses the scheduler's virtual clock: 10ms ticks interleave deterministically.
const done = new Channel(0);

function ticker(name, delay, count) {
  for (let i = 1; i <= count; i++) {
    sleep(delay);
    print(name, i);
  }
  done.send(true);
}

go(ticker, "A", 10, 3);
go(ticker, "B", 15, 2);
done.recv();
done.recv();
