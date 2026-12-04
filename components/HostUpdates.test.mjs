import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { act, createElement } from "react";

const { cleanup, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { HostUpdates } = await import("./HostUpdates.tsx");

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

const baseHost = {
  id: "local",
  label: "",
  status: "online",
  ompVersion: "omp/19.2.1",
  platform: "linux",
  hostVersion: 12,
  serverVersion: 12,
  lastSeenAt: null,
  workspaceOps: [],
};

test("HostUpdates renders bundled runtime note calmly for unsupported_install and soft check_failed blockers", async () => {
  globalThis.fetch = async () =>
    Response.json({
      ompweb: {
        currentVersion: "0.7.4",
        availableVersion: null,
        updateAvailable: false,
        canUpdate: false,
        blockedReason: "Update check unavailable",
        blockers: [{ code: "check_failed", message: "Could not reach GitHub", forceable: false }],
        updateCommand: "",
        installMethod: "npm",
        protocolVersion: 12,
      },
      omp: {
        currentVersion: "19.2.1",
        availableVersion: null,
        updateAvailable: false,
        canUpdate: false,
        blockedReason: "This host runs omp from OMP_WEB_OMP_BIN; update that build instead",
        blockers: [
          {
            code: "unsupported_install",
            message: "This host runs omp from OMP_WEB_OMP_BIN; update that build instead",
            forceable: false,
          },
        ],
        updateCommand: "",
        runnerChannel: true,
      },
      operation: null,
    });

  let view;
  await act(async () => {
    view = render(createElement(HostUpdates, { host: baseHost }));
  });

  const queries = within(view.container);
  await waitFor(() => assert.ok(queries.getByText("Managed with FOXNIO (bundled runtime)")));
  assert.ok(queries.getByText("Update check unavailable right now"));
  assert.equal(view.container.querySelector(".host-updates-warn"), null);
  assert.equal(queries.queryByText(/Blocked:/), null);
});
