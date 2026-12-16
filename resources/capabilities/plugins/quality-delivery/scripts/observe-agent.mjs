// The conversation CLI runs this bridge with the same permissions as its other project commands.
import { fork } from "node:child_process";
import { access, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

if (process.argv[2] === "--case" && process.send) {
  process.once("disconnect", () => process.exit(0));
  const history = [];
  let pendingResult, busy = false;
  let agent;
  process.on("message", async (event) => {
    if (event.kind === "result") {
      pendingResult?.(event.result);
      pendingResult = undefined;
      return;
    }
    if (busy || !["case", "turn"].includes(event.kind)) return;
    busy = true;
    let ready = false;
    try {
      agent ??= await import(pathToFileURL(path.resolve(process.argv[3])).href);
      if (typeof agent.respond !== "function") throw Error("The adapter must export respond(input, tools).");
      ready = true;
      let tail = Promise.resolve();
      const tools = { call(name, args) {
        const result = tail.then(() => new Promise(resolve => {
          pendingResult = resolve;
          process.send({kind:"tool",name,args});
        }));
        tail = result;
        return result;
      }};
      const { outcome, reply } = await agent.respond(event.input, tools, {history:structuredClone(history)});
      await tail;
      history.push({role:"user",content:event.input},{role:"assistant",content:reply});
      process.send({kind:"answer",outcome,reply});
    } catch (error) {
      process.send({kind:ready ? "error" : "unavailable",message:String(error?.message || error).slice(0,1900)});
    } finally {
      busy = false;
    }
  });
} else {
  const [, , job, adapter] = process.argv;
  if (!job || !adapter)
    throw Error("Usage: node observe-agent.mjs RUN_DIRECTORY ADAPTER.mjs");
  const directory = path.resolve(job),
    exchange = path.join(directory, "exchange");
  let worker;
  const stop = () => {
    if (worker) {
      worker.kill();
      worker = undefined;
    }
  };
  process.once("exit", stop);
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => {
      stop();
      process.exit(1);
    });
  try {
    await access(exchange);
    for (let seq = 1; ; seq++) {
      const stem = path.join(exchange, String(seq));
      let input;
      const until = Date.now() + 125_000;
      while (!input) {
        if (
          await access(path.join(directory, "report.json")).then(
            () => true,
            () => false,
          )
        )
          break;
        try {
          input = JSON.parse(await readFile(stem + ".in", "utf8"));
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (Date.now() > until)
          throw Error(
            "SelfMe did not send another case. Resume the commission to run it again.",
          );
        if (!input) await wait(55);
      }
      if (!input) break;
      if (input.kind === "case") {
        stop();
        worker = fork(fileURLToPath(import.meta.url), ["--case", adapter], {
          stdio: ["ignore", "ignore", "inherit", "ipc"],
          execArgv: [],
        });
      }
      if (!worker) throw Error("A case did not start.");
      const child = worker;
      const output = await new Promise((resolve) => {
        const finish = (value) => {
          clearTimeout(timer);
          child.off("message", finish);
          child.off("exit", exited);
          child.off("error", failed);
          resolve(value);
        };
        const failed = (error) =>
          finish({
            kind: "error",
            message: String(error?.message || error).slice(0, 1900),
          });
        const exited = () => failed("The adapter exited without an answer.");
        const timer = setTimeout(() => {
          failed("The adapter timed out.");
          child.kill();
        }, 75_000);
        child.once("message", finish);
        child.once("exit", exited);
        child.once("error", failed);
        child.send(input, (error) => {
          if (error) failed(error);
        });
      });
      await writeFile(stem + ".writing", JSON.stringify(output), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(stem + ".writing", stem + ".out");
      if (output.kind === "error" || output.kind === "unavailable") stop();
    }
    const report = JSON.parse(
      await readFile(path.join(directory, "report.json"), "utf8"),
    );
    console.log(
      JSON.stringify({
        evaluationId: report.evaluationId,
        passed: report.passed,
        failed: report.failed,
        unrun: report.unrun,
        findings: report.cases
          .filter((c) => c.state !== "passed")
          .map((c) => ({ id: c.id, state: c.state, reasons: c.reasons })),
        report: path.join(directory, "report.json"),
      }),
    );
  } finally {
    stop();
  }
}
