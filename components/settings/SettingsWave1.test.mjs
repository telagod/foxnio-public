import "../../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, within } = await import("@testing-library/react/pure.js");
const { SafetySettingsPage } = await import("./SafetySettingsPage");
const { ModelDefaultsPage } = await import("./ModelDefaultsPage");
const { NotificationsSettingsPage } = await import("./NotificationsSettingsPage");
const { updateNotificationPrefs } = await import("../../lib/notification-client");

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 25)));

test("SafetySettingsPage renders 3 approval choice cards, tool overrides, and GitHub permissions", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === "/api/web-settings") {
      return Response.json({
        agentToolsEnabled: true,
        githubWritesUnasked: false,
        githubActionsPermissions: { dispatch: "ask", cancel: "ask", rerun: "ask" },
      });
    }
    return Response.json({});
  };
  const sectionPatches = [];
  const approvalPatches = [];

  let container;
  await act(async () => {
    ({ container } = render(
      createElement(SafetySettingsPage, {
        nativeSettings: {
          tools: {
            approvalMode: "yolo",
            approval: { bash: "prompt", extension: "prompt" },
          },
        },
        patchSection: (key, patch) => sectionPatches.push({ key, patch }),
        patchApproval: (patch) => approvalPatches.push(patch),
      }),
    ));
  });
  await settle();

  try {
    const view = within(container);
    const radiogroup = view.getByRole("radiogroup", { name: "Approval Mode" });
    const radios = within(radiogroup).getAllByRole("radio");
    assert.equal(radios.length, 3);
    assert.equal(within(radiogroup).getByRole("radio", { name: /Auto approve \(YOLO\)/ }).getAttribute("aria-checked"), "true");
    assert.equal(within(radiogroup).getByRole("radio", { name: /Allow writes/ }).getAttribute("aria-checked"), "false");

    fireEvent.click(within(radiogroup).getByRole("radio", { name: /Allow writes/ }));
    assert.deepEqual(sectionPatches, [{ key: "tools", patch: { approvalMode: "write" } }]);

    const bashGroup = view.getByRole("group", { name: "Bash Override" });
    fireEvent.click(within(bashGroup).getByRole("button", { name: "Allow" }));
    const extGroup = view.getByRole("group", { name: "Extension Tool Requests" });
    fireEvent.click(within(extGroup).getByRole("button", { name: "Auto approve" }));

    assert.deepEqual(approvalPatches, [
      { bash: "allow" },
      { extension: "allow" },
    ]);

    assert.ok(view.getByRole("heading", { name: "Agent Tools & GitHub" }));
    assert.ok(view.getByRole("switch", { name: "Agent tools (cross-session)" }));
    assert.ok(view.getByRole("combobox", { name: "Dispatch workflows" }));
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("ModelDefaultsPage renders thinking segmented bar, conditional auto-source row, and response style controls", () => {
  const settingsPatches = [];
  const sectionPatches = [];
  const hideCallbacks = [];

  const view = render(
    createElement(ModelDefaultsPage, {
      nativeSettings: {
        defaultThinkingLevel: "high",
        textVerbosity: "medium",
        personality: "default",
        hideThinkingBlock: false,
        externalThinking: false,
      },
      patchSettings: (patch) => settingsPatches.push(patch),
      patchSection: (key, patch) => sectionPatches.push({ key, patch }),
      onHideThinkingBlockChange: (hide) => hideCallbacks.push(hide),
    }),
  );

  try {
    const queries = within(view.container);
    const reasoningGroup = queries.getByRole("group", { name: "Reasoning" });
    assert.equal(within(reasoningGroup).getAllByRole("button").length, 7);
    assert.equal(queries.queryByRole("group", { name: "Auto Thinking Source" }), null, "hidden when reasoning !== auto");

    fireEvent.click(within(reasoningGroup).getByRole("button", { name: "auto" }));
    assert.deepEqual(settingsPatches[0], { defaultThinkingLevel: "auto" });

    view.rerender(
      createElement(ModelDefaultsPage, {
        nativeSettings: {
          defaultThinkingLevel: "auto",
          providers: { autoThinkingSource: "classifier" },
          textVerbosity: "medium",
          personality: "default",
          hideThinkingBlock: false,
          externalThinking: false,
        },
        patchSettings: (patch) => settingsPatches.push(patch),
        patchSection: (key, patch) => sectionPatches.push({ key, patch }),
        onHideThinkingBlockChange: (hide) => hideCallbacks.push(hide),
      }),
    );

    const autoSourceGroup = queries.getByRole("group", { name: "Auto Thinking Source" });
    fireEvent.click(within(autoSourceGroup).getByRole("button", { name: "Vendor default" }));
    assert.deepEqual(sectionPatches, [{ key: "providers", patch: { autoThinkingSource: "vendor" } }]);

    const hideThinkingSwitch = queries.getByRole("switch", { name: "Hide Thinking Blocks" });
    fireEvent.click(hideThinkingSwitch);
    assert.deepEqual(settingsPatches[1], { hideThinkingBlock: true });
    assert.deepEqual(hideCallbacks, [true]);

    const verbosityGroup = queries.getByRole("group", { name: "Verbosity" });
    fireEvent.click(within(verbosityGroup).getByRole("button", { name: "high" }));
    const personalityGroup = queries.getByRole("group", { name: "Personality" });
    fireEvent.click(within(personalityGroup).getByRole("button", { name: "pragmatic" }));
    assert.deepEqual(settingsPatches.slice(2), [
      { textVerbosity: "high" },
      { personality: "pragmatic" },
    ]);
  } finally {
    cleanup();
  }
});

test("NotificationsSettingsPage disables groups & header test action until enabled and saves foreground mode", async () => {
  const originalFetch = globalThis.fetch;
  const originalNotification = globalThis.Notification;
  const devicePutBodies = [];

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/api/notifications/devices")) {
      if (init?.method === "PUT" && typeof init.body === "string") {
        devicePutBodies.push(JSON.parse(init.body));
      }
      return Response.json({ subscribed: false });
    }
    return new Response("Not Found", { status: 404 });
  };
  globalThis.Notification = Object.assign(
    function MockNotification() {},
    { permission: "granted", requestPermission: async () => "granted" },
  );

  try {
    await act(async () => {
      await updateNotificationPrefs({ enabled: false, whenActive: "toast" });
    });
    let view;
    await act(async () => {
      view = render(createElement(NotificationsSettingsPage));
    });
    await settle();

    const queries = within(view.container);
    const headerTestBtn = queries.getByRole("button", { name: "Send test notification" });
    assert.equal(headerTestBtn.disabled, true);
    const enableSwitch = queries.getByRole("switch", { name: "Enable notifications" });
    const completedSwitch = queries.getByRole("switch", { name: "Task finished" });
    assert.equal(completedSwitch.disabled, true);

    await act(async () => {
      fireEvent.click(enableSwitch);
    });
    await settle();

    assert.equal(headerTestBtn.disabled, false);
    assert.equal(completedSwitch.disabled, false);

    const deliveryGroup = queries.getByRole("group", { name: "When I'm using FOXNIO in another tab" });
    await act(async () => {
      fireEvent.click(within(deliveryGroup).getByRole("button", { name: "Always send a system notification" }));
    });
    await settle();

    assert.ok(devicePutBodies.some((body) => body?.prefs?.whenActive === "system"));
  } finally {
    cleanup();
    await updateNotificationPrefs({ enabled: false, whenActive: "toast" }).catch(() => {});
    globalThis.fetch = originalFetch;
    globalThis.Notification = originalNotification;
  }
});
