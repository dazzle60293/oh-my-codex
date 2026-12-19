import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CodexRpc, type Params } from "../src/rpc";

const server = `
const assert = require("node:assert/strict");
const send = message => console.log(JSON.stringify(message));
assert.deepEqual(process.argv.slice(2), ["--listen", "stdio://"]);
let ready = false, first, second;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params, result, error } = JSON.parse(line);
  if (method === "initialize") {
    assert.equal(params.clientInfo.version, "1.2.3");
    return send({ id, result: {} });
  }
  if (method === "initialized") return ready = true;
  assert.ok(ready);
  switch (method) {
    case "first":
      first = id;
      break;
    case "second":
      second = id;
      send({ method: "delta", params });
      send({ id: 0, method: "approval", params: {} });
      send({ id: "x", method: "unsupported", params: {} });
      break;
    case undefined:
      if (id === 0) send({ id: second, result });
      else {
        assert.equal(id, "x");
        send({ id: first, error });
      }
      break;
    case "wait": break;
    case "malformed": console.log("invalid json"); break;
    case "exit": console.error("bad configuration"); process.exit(2);
    default: send({ id, result: params });
  }
});
`;

function fixture(t: TestContext, script: string) {
  const cwd = mkdtempSync(join(tmpdir(), "codex-rpc-"));
  writeFileSync(join(cwd, "app-server"), script);
  const notifications: Params[] = [];
  const closed: Error[] = [];
  const rpc = new CodexRpc(process.execPath, cwd, "1.2.3", {
    notify(method, params) { notifications.push({ method, params }); },
    request(id, method) {
      if (method === "approval") rpc.reply(id, { decision: "decline" });
      else rpc.reject(id, "Unsupported request");
    },
    closed(error) { closed.push(error); },
  });
  t.after(() => {
    rpc.dispose();
    rmSync(cwd, { recursive: true });
  });
  return { rpc, notifications, closed };
}

test("routes out-of-order replies, notifications and server requests on the same stream", async (t) => {
  const { rpc, notifications, closed } = fixture(t, server);
  await rpc.start();
  const text = { text: "a\nb ✓" };
  const first = assert.rejects(rpc.call("first", {}), /first.*-32601.*Unsupported request/);
  assert.deepEqual(await rpc.call("second", text), { decision: "decline" });
  await first;
  assert.deepEqual(notifications, [{ method: "delta", params: text }]);
  const pending = assert.rejects(rpc.call("wait", {}), /disposed/);
  rpc.dispose();
  await pending;
  assert.deepEqual(closed, []);
});

test("startup timeout releases the process and rejects later calls", async (t) => {
  const { rpc, closed } = fixture(t, "process.stdin.resume()");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const starting = assert.rejects(rpc.start(), /initialize timed out/);
  t.mock.timers.tick(60_000);
  await starting;
  await assert.rejects(rpc.call("wait", {}), /initialize timed out/);
  assert.equal(closed.length, 1);
});

test("a timed-out call leaves the connection ready for other tabs", async (t) => {
  const { rpc, closed } = fixture(t, server);
  await rpc.start();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = assert.rejects(rpc.call("wait", {}), /wait timed out/);
  t.mock.timers.tick(60_000);
  await pending;
  assert.deepEqual(await rpc.call("echo", { value: 123 }), { value: 123 });
  assert.deepEqual(closed, []);
});

test("reports synchronous and asynchronous launch failures", async () => {
  for (const path of [join(process.execPath, "missing-codex"), process.execPath + ".missing-codex"]) {
    const rpc = new CodexRpc(path, process.cwd(), "1", {
      notify: () => assert.fail(), request: () => assert.fail(), closed() {},
    });
    await assert.rejects(rpc.start(), /Cannot run .*missing-codex/);
  }
});

for (const [method, reason] of [["malformed", /Invalid Codex/], ["exit", /bad configuration/]] as const) {
  test(`${method} rejects all pending calls and reports one failure`, async (t) => {
    const { rpc, closed } = fixture(t, server);
    await rpc.start();
    await Promise.all([rpc.call("wait", {}), rpc.call(method, {})].map(call => assert.rejects(call, reason)));
    assert.equal(closed.length, 1);
  });
}
