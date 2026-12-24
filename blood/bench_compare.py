#!/usr/bin/env python3
"""Baseline (TS on Bun) vs Blood port: startup, throughput, git-bound latency, RSS."""
import http.client, json, os, signal, statistics, subprocess, sys, time

REPO = "/tmp/testrepo"
N_HEALTH = 2000
N_STATUS = 50
STARTS = 5

def wait_health(port, deadline=15.0):
    t0 = time.perf_counter()
    while time.perf_counter() - t0 < deadline:
        try:
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
            c.request("GET", "/api/health")
            r = c.getresponse()
            r.read()
            c.close()
            if r.status == 200:
                return time.perf_counter() - t0
        except Exception:
            pass
        time.sleep(0.01)
    return None

def seq_throughput(port, path, n, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    t0 = time.perf_counter()
    for _ in range(n):
        c.request("GET", path, headers=headers or {})
        r = c.getresponse()
        r.read()
    dt = time.perf_counter() - t0
    c.close()
    return n / dt, dt / n * 1000.0

def rss_kib(pid):
    try:
        with open(f"/proc/{pid}/statm") as f:
            return int(f.read().split()[1]) * 4
    except Exception:
        return 0

def run(label, cmd, port):
    starts = []
    for _ in range(STARTS):
        proc = subprocess.Popen(cmd, env={**os.environ, "GIT_CLIENT_DEV": "1", "GIT_CLIENT_PORT": str(port)},
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        dt = wait_health(port)
        if dt is None and proc.poll() is not None:
            print(f"  [warn] {label} exited early rc={proc.returncode}")
        starts.append(dt)
        proc.send_signal(signal.SIGTERM)
        proc.wait()
        time.sleep(0.2)
    startup_ms = statistics.median(starts) * 1000.0

    env = {**os.environ, "GIT_CLIENT_DEV": "1", "GIT_CLIENT_PORT": str(port)}
    proc = subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    wait_health(port)

    h_rps, h_ms = seq_throughput(port, "/api/health", N_HEALTH)
    # open the repo once, then measure git-bound status calls
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    c.request("POST", "/api/open", json.dumps({"path": REPO}), {"content-type": "application/json"})
    c.getresponse().read()
    c.close()
    s_rps, s_ms = seq_throughput(port, "/api/status", N_STATUS)
    mem = rss_kib(proc.pid)
    proc.send_signal(signal.SIGTERM)
    proc.wait()
    print(f"{label}")
    print(f"  startup (median of {STARTS}):        {startup_ms:8.1f} ms")
    print(f"  /api/health  {N_HEALTH} req:      {h_rps:8.0f} req/s   ({h_ms:.2f} ms/req)")
    print(f"  /api/status   {N_STATUS} req:      {s_rps:8.0f} req/s   ({s_ms:.2f} ms/req)")
    print(f"  RSS after run:                    {mem:8d} KiB")

if __name__ == "__main__":
    base_cmd = ["./release/git-client", "--no-open"]
    blood_cmd = ["./blood/gitclient", "--no-open"]
    run("baseline (TypeScript, ScriptC-compiled native release binary)", base_cmd, 47111)
    run("blood port (native, self-contained)", blood_cmd, 47112)
