import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { AppDevicesSetting } = await import("./AppDevicesSetting.tsx");

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  delete window.__FOXNIO_APP__;
  globalThis.fetch = originalFetch;
});

test("AppDevicesSetting hides loopback URL in desktop local mode and invokes openServerManager", async () => {
  let openedManager = 0;
  window.__FOXNIO_APP__ = {
    platform: "linux",
    isDesktop: true,
    appVersion: "0.7.4",
    activeServer: {
      id: "local",
      name: "This Computer",
      url: "http://127.0.0.1:30177",
      isLocal: true,
      isEmbedded: false,
    },
    openServerManager: () => {
      openedManager += 1;
    },
  };

  globalThis.fetch = async (url) => {
    if (String(url) === "/api/app-auth/devices") {
      return Response.json({ devices: [] });
    }
    return Response.json({});
  };

  let view;
  await act(async () => {
    view = render(createElement(AppDevicesSetting));
  });

  const queries = within(view.container);
  await waitFor(() => assert.ok(queries.getByText("Built-in Local OMP Runtime")));
  assert.ok(queries.getByText("Runs directly on this computer with zero external server dependency."));
  assert.equal(view.container.textContent?.includes("127.0.0.1:30177"), false);

  const switchBtn = queries.getByRole("button", { name: "Connect Remote Server" });
  await act(async () => {
    fireEvent.click(switchBtn);
  });
  assert.equal(openedManager, 1);
});

test("AppDevicesSetting displays remote server name, URL, and switch-back button", async () => {
  let openedManager = 0;
  window.__FOXNIO_APP__ = {
    platform: "linux",
    isDesktop: true,
    appVersion: "0.7.4",
    activeServer: {
      id: "remote-1",
      name: "Studio Workstation",
      url: "https://fox.studio.internal",
      isLocal: false,
      isEmbedded: false,
    },
    openServerManager: () => {
      openedManager += 1;
    },
  };

  globalThis.fetch = async (url) => {
    if (String(url) === "/api/app-auth/devices") {
      return Response.json({ devices: [] });
    }
    return Response.json({});
  };

  let view;
  await act(async () => {
    view = render(createElement(AppDevicesSetting));
  });

  const queries = within(view.container);
  await waitFor(() => assert.ok(queries.getByText("Studio Workstation")));
  assert.ok(queries.getByText("https://fox.studio.internal"));
  assert.ok(queries.getByText("Remote"));

  const switchBackBtn = queries.getByRole("button", { name: "Switch / Return Local" });
  await act(async () => {
    fireEvent.click(switchBackBtn);
  });
  assert.equal(openedManager, 1);
});

test("AppDevicesSetting generates pairing offer and revokes paired devices", async () => {
  let devices = [
    {
      id: "dev-1",
      name: "iPhone 16",
      platform: "ios",
      createdAt: "2026-12-03T01:00:00Z",
      lastSeenAt: "2026-12-03T02:00:00Z",
    },
  ];
  const deletedIds = [];

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === "/api/app-auth/devices" && (!init.method || init.method === "GET")) {
      return Response.json({ devices });
    }
    if (u === "/api/app-auth/pair" && init.method === "POST") {
      return Response.json({
        code: "fox_pair_test_999",
        serverUrl: "https://fox.example.com",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        pairingUri: "foxnio://pair?url=https%3A%2F%2Ffox.example.com&code=fox_pair_test_999",
      });
    }
    if (u.startsWith("/api/app-auth/devices?id=") && init.method === "DELETE") {
      const id = decodeURIComponent(u.split("id=")[1]);
      deletedIds.push(id);
      devices = devices.filter((d) => d.id !== id);
      return Response.json({ ok: true });
    }
    return Response.json({});
  };

  let view;
  await act(async () => {
    view = render(createElement(AppDevicesSetting));
  });

  const queries = within(view.container);
  await waitFor(() => assert.ok(queries.getByText("iPhone 16")));
  assert.ok(queries.getByText("iOS"));

  const pairBtn = queries.getByRole("button", { name: "Generate Pairing Code" });
  await act(async () => {
    fireEvent.click(pairBtn);
  });
  await waitFor(() => assert.ok(queries.getByText("fox_pair_test_999")));
  assert.ok(queries.getByText("foxnio://pair?url=https%3A%2F%2Ffox.example.com&code=fox_pair_test_999"));

  const revokeBtn = queries.getByRole("button", { name: "Revoke" });
  await act(async () => {
    fireEvent.click(revokeBtn);
  });
  await waitFor(() => assert.equal(queries.queryByText("iPhone 16"), null));
  assert.deepEqual(deletedIds, ["dev-1"]);
});

test("AppDevicesSetting omits pairing card without error when server returns HTTP 404", async () => {
  globalThis.fetch = async (url) => {
    if (String(url) === "/api/app-auth/devices") {
      return new Response("Not Found", { status: 404 });
    }
    return Response.json({});
  };

  let view;
  await act(async () => {
    view = render(createElement(AppDevicesSetting));
  });

  const queries = within(view.container);
  await waitFor(() => assert.equal(queries.queryByText("Remote Client Pairing"), null));
  assert.equal(queries.queryByText(/HTTP 404/), null);
});
