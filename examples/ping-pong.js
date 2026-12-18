// main and one worker exchange an unbuffered ball three times.
const ball = new Channel(0);

function echoPlayer() {
  for (let i = 0; i < 3; i++) {
    const value = ball.recv().value;
    print("worker", value);
    ball.send(value + 1);
  }
}

go(echoPlayer);

for (let i = 0; i < 3; i++) {
  ball.send(i * 2 + 1);
  print("main", ball.recv().value);
}
