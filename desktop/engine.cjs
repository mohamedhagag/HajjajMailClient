const { spawn } = require("node:child_process");

const responseLimit = 80 * 1024 * 1024;

/** Explains a missing engine file, which happens when a portable build is cleaned up. */
function startError(error) {
  if (error.code === "ENOENT" && process.platform === "win32" && process.env.PORTABLE_EXECUTABLE_FILE)
    return new Error(
      "The portable mail engine is missing. Quit Hajjaj Mail from the tray, then reopen the portable EXE.",
      { cause: error },
    );
  return error;
}

// Keeps one mail engine running for each account so its server connection can be reused.
// Separate processes stop a crash or a stalled server from affecting other accounts.
function createEngines({ executable, database }) {
  const engines = new Map();

  function start(id) {
    const child = spawn(executable(), ["--serve"], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const engine = { child, active: null, waiting: [], stale: false };
    let chunks = [];
    let bytes = 0;
    child.stdout.on("data", (data) => {
      let from = 0;
      let end;
      while ((end = data.indexOf(10, from)) >= 0) {
        chunks.push(data.subarray(from, end));
        const line = Buffer.concat(chunks).toString("utf8");
        chunks = [];
        bytes = 0;
        from = end + 1;
        finish(id, engine, line);
      }
      if (from < data.length) {
        chunks.push(data.subarray(from));
        bytes += data.length - from;
        if (bytes > responseLimit)
          fail(id, engine, new Error("The server response exceeded the download limit."));
      }
    });
    child.on("error", (error) => fail(id, engine, startError(error)));
    child.on("close", () =>
      fail(id, engine, new Error("The mail engine closed before completing the operation.")),
    );
    child.stdin.on("error", () => {});
    engines.set(id, engine);
    return engine;
  }

  // Closing the pipe lets the engine finish its current request before it exits.
  function release(id, engine) {
    if (engines.get(id) === engine) engines.delete(id);
    engine.stale = true;
    engine.child.stdin.end();
  }

  function finish(id, engine, line) {
    const job = engine.active;
    if (!job) return;
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      fail(id, engine, new Error("The mail engine sent an invalid response."));
      return;
    }
    clearTimeout(job.timeout);
    engine.active = null;
    if (response.ok) job.resolve(response.data);
    else job.reject(Object.assign(new Error(response.error), { code: response.code }));
    if (engine.stale) replace(id, engine);
    else next(id, engine);
  }

  // Requests that have not started move to a fresh engine. A started one may have
  // reached the server, so it is reported instead of being repeated.
  function replace(id, engine) {
    const { waiting } = engine;
    engine.waiting = [];
    release(id, engine);
    if (!waiting.length) return;
    const target = engines.get(id) ?? start(id);
    target.waiting.push(...waiting);
    next(id, target);
  }

  function fail(id, engine, error) {
    if (engine.failed) return;
    engine.failed = true;
    const job = engine.active;
    engine.active = null;
    engine.child.kill();
    if (job) {
      clearTimeout(job.timeout);
      job.reject(error);
    } else if (engine.waiting.length) {
      // The engine could not start, so trying again at once would loop.
      for (const waiting of engine.waiting.splice(0)) waiting.reject(error);
    }
    replace(id, engine);
  }

  function next(id, engine) {
    if (engine.active || !engine.waiting.length) return;
    const job = engine.waiting.shift();
    engine.active = job;
    job.timeout = setTimeout(
      () => fail(id, engine, new Error("The server took too long to respond.")),
      job.timeoutMs,
    );
    engine.child.stdin.write(JSON.stringify({ ...job.input, db: database() }) + "\n");
  }

  return {
    run(input, timeoutMs = 90_000) {
      const { id } = input.account;
      return new Promise((resolve, reject) => {
        const engine = engines.get(id) ?? start(id);
        engine.waiting.push({ input, timeoutMs, resolve, reject });
        next(id, engine);
      });
    },
    // Used after sleep, when open connections are usually dead.
    refresh() {
      for (const [id, engine] of [...engines]) {
        if (engine.active) engine.stale = true;
        else replace(id, engine);
      }
    },
    stop(id) {
      for (const [key, engine] of [...engines])
        if (id === undefined || key === id) release(key, engine);
    },
  };
}

module.exports = { createEngines, startError };
