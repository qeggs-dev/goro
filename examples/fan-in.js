// A tiny worker pool: jobs fan out, results fan in, close broadcasts exit.
const jobs = new Channel(4);
const results = new Channel(4);
const WORKERS = 3;
const JOB_COUNT = 9;

function worker(id) {
  while (true) {
    const job = jobs.recv();
    if (!job.ok) return;
    results.send(job.value * job.value);
  }
}

for (let id = 1; id <= WORKERS; id++) go(worker, id);

for (let i = 1; i <= JOB_COUNT; i++) jobs.send(i);
jobs.close();

let total = 0;
for (let i = 0; i < JOB_COUNT; i++) {
  const result = results.recv();
  total += result.value;
  print("square", result.value);
}
print("total", total);
