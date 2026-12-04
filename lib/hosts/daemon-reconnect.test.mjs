import assert from "node:assert/strict";
import test from "node:test";
import { encodeLine, LINK_PROTOCOL_VERSION } from "./link-protocol.ts";
import { DaemonLink } from "./daemon-link.ts";

const until = async (predicate, timeoutMs = 8_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
};

test("DaemonLink.nudge wakes a non-primary link sleeping in backoff and reconnects immediately", { timeout: 15_000 }, async (t) => {
  const probeServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      return new Response("", { status: 404 });
    },
  });
  const port = probeServer.port;
  await probeServer.stop(true);
  const url = `http://127.0.0.1:${port}`;

  let dialCount = 0;
  const link = new DaemonLink(
    { url, token: "reconnect-test-token" },
    "l-secondary",
    {
      allowHttp: false,
      primary: false,
      hello: (l) => {
        dialCount += 1;
        return encodeLine({
          type: "hello",
          v: l.version,
          ompVersion: null,
          platform: process.platform,
          home: "/tmp",
          autoApproveExtension: false,
          ack: l.ackedDown,
          channels: [],
          link: { id: l.id, notifier: false },
        });
      },
      handleDown() {},
      onEnd() {},
      log() {},
    },
  );
  t.after(() => link.stop());

  link.start();
  // Wait for 3 failed dial attempts so backoff is sleeping for ~4s (3.2s..4.8s).
  await until(() => dialCount >= 3);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(link.isUp(), false);

  const liveServer = Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch(req, server) {
      return server.upgrade(req) ? undefined : new Response("", { status: 426 });
    },
    websocket: {
      message(ws, data) {
        if (typeof data !== "string") return;
        for (const line of data.split("\n").filter(Boolean)) {
          const msg = JSON.parse(line);
          if (msg.type === "hello") {
            ws.send(encodeLine({ type: "welcome", v: LINK_PROTOCOL_VERSION, hostId: "local" }));
          }
        }
      },
    },
  });
  t.after(() => liveServer.stop(true));

  const startedAt = Date.now();
  link.nudge();
  await until(() => link.isUp(), 2_000);
  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 1_500, `Expected nudge() to wake redial immediately, took ${elapsedMs}ms`);
});
