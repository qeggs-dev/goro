// Expected to fail with a deadlock diagnostic and exit code 1.
const only = new Channel(0);
print("waiting forever...");
only.recv();
