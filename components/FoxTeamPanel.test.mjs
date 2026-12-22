import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { FoxTeamPanel } = await import("./FoxTeamPanel.tsx");
const { FoxInboxStrip } = await import("./FoxInboxStrip.tsx");
const { FoxProjectsPanel, FoxLivePanel } = await import("./FoxRightWorkbench.tsx");

const originalResizeObserver = globalThis.ResizeObserver;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  globalThis.CSS ??= { escape: (value) => value };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else delete window.matchMedia;
  localStorage.clear();
});

const SAMPLE_TEMPLATES = [
  {
    templateId: "builder",
    name: "Builder",
    slug: "builder",
    role: "Feature implementation & refactoring specialist",
    category: "engineering",
    accentToken: "--accent",
    avatarVariant: "code",
    defaultReadOnly: false,
    instructions: "Implement cleanly and run tests.",
    boundSkills: ["verification-before-completion"],
  },
  {
    templateId: "reviewer",
    name: "Reviewer",
    slug: "reviewer",
    role: "Code review & security auditor",
    category: "review",
    accentToken: "--status-success",
    avatarVariant: "shield",
    defaultReadOnly: true,
    instructions: "Audit diffs carefully.",
    boundSkills: ["code-review"],
  },
];

function sampleEmployees() {
  return [
    {
      id: "fox-coordinator",
      name: "Primary FOX",
      role: "Global companion & multi-project coordinator",
      persona: {
        id: "fox-coordinator",
        name: "Primary FOX",
        slug: "fox",
        avatarVariant: "fox",
        accentToken: "--accent",
      },
      defaultReadOnly: false,
      enabled: true,
      builtIn: true,
      category: "custom",
      activeWorkersCount: 0,
      runningWorkersCount: 0,
      unreadInboxCount: 0,
      activeWorkers: [],
    },
    {
      id: "emp-builder",
      name: "Builder",
      role: "Feature implementation & refactoring specialist",
      persona: {
        id: "emp-builder",
        name: "Builder",
        slug: "builder",
        avatarVariant: "code",
        accentToken: "--accent",
      },
      defaultReadOnly: false,
      enabled: true,
      builtIn: false,
      hiredBy: "auto",
      category: "engineering",
      instructions: "Implement cleanly.",
      boundSkills: ["verification-before-completion"],
      activeWorkersCount: 1,
      runningWorkersCount: 1,
      unreadInboxCount: 1,
      activeWorkers: [
        {
          workerId: "pw-bld-1",
          sessionId: "sess-bld-1",
          projectName: "web-app",
          projectRoot: "/srv/web",
          status: "running",
          branch: "fox/web-app-builder",
          updatedAt: Date.now(),
        },
      ],
      memoryPreview: "Always verify typecheck.",
    },
  ];
}

test("FoxTeamPanel supports template 1-click hire, custom hire form, detail+MEMORY.md edit, @Assign, reset, pause, fire, and worker inspect", async () => {
  const hiredPayloads = [];
  const updateCalls = [];
  const firedIds = [];
  const resetIds = [];
  const mentioned = [];
  const inspected = [];

  const view = render(
    React.createElement(FoxTeamPanel, {
      employees: sampleEmployees(),
      templates: SAMPLE_TEMPLATES,
      availableProjects: [{ path: "/srv/web", name: "web-app" }],
      onHire: async (input) => {
        hiredPayloads.push(input);
        return { ok: true };
      },
      onUpdate: async (id, patch) => {
        updateCalls.push({ id, patch });
        return { ok: true };
      },
      onFire: async (id) => {
        firedIds.push(id);
        return { ok: true };
      },
      onResetContext: async (id) => {
        resetIds.push(id);
        return { ok: true, archivedCount: 1 };
      },
      onLoadDetail: async (id) => ({
        ok: true,
        memory: {
          path: "/tmp/employees/builder/MEMORY.md",
          content: "# Builder Role Memory\nUse clean helpers.\n",
          preview: "Use clean helpers.",
        },
        activeWorkers: [],
        employee: sampleEmployees().find((e) => e.id === id),
      }),
      onMentionEmployee: (emp) => mentioned.push(emp.persona.slug),
      onInspectWorker: (sid) => inspected.push(sid),
    }),
  );

  // Worker chip inspect & @Assign + Auto-hired badge
  assert.ok(view.getByTestId("fox-emp-card-fox-coordinator"));
  assert.ok(view.getByTestId("fox-emp-card-emp-builder"));
  assert.ok(view.getByTestId("fox-emp-autohired-emp-builder"));
  fireEvent.click(view.getByTestId("fox-emp-worker-pw-bld-1"));
  assert.deepEqual(inspected, ["sess-bld-1"]);
  fireEvent.click(view.getByTestId("fox-emp-assign-emp-builder"));
  assert.deepEqual(mentioned, ["builder"]);

  // Open Hire Drawer -> click Reviewer template Hire button
  fireEvent.click(view.getByTestId("fox-team-hire-toggle"));
  assert.ok(view.getByTestId("fox-hire-drawer"));
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-hire-template-btn-reviewer"));
  });
  assert.deepEqual(hiredPayloads[0], { templateId: "reviewer" });

  // Re-open Hire Drawer -> Custom Hire tab
  fireEvent.click(view.getByTestId("fox-team-hire-toggle"));
  fireEvent.click(view.getByTestId("fox-hire-tab-custom"));
  fireEvent.change(view.getByTestId("fox-hire-name"), { target: { value: "Perf Specialist" } });
  fireEvent.change(view.getByTestId("fox-hire-slug"), { target: { value: "perf" } });
  fireEvent.change(view.getByTestId("fox-hire-role"), { target: { value: "Benchmark & profiling" } });
  fireEvent.change(view.getByTestId("fox-hire-skills"), { target: { value: "profiling, vitest" } });
  fireEvent.change(view.getByTestId("fox-hire-instructions"), { target: { value: "Measure p95 latency." } });
  fireEvent.click(view.getByTestId("fox-hire-readonly")); // toggles false
  await act(async () => {
    fireEvent.submit(view.getByTestId("fox-hire-custom-form"));
  });
  assert.equal(hiredPayloads[1].name, "Perf Specialist");
  assert.equal(hiredPayloads[1].slug, "perf");
  assert.equal(hiredPayloads[1].defaultReadOnly, false);
  assert.deepEqual(hiredPayloads[1].boundSkills, ["profiling", "vitest"]);

  // Configure & Memory editor loads MEMORY.md and persists edits
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-emp-edit-emp-builder"));
  });
  await waitFor(() => {
    assert.match(view.getByTestId("fox-emp-edit-memory-emp-builder").value, /Use clean helpers/);
  });
  fireEvent.change(view.getByTestId("fox-emp-edit-role-emp-builder"), {
    target: { value: "Senior Full-stack Builder" },
  });
  fireEvent.change(view.getByTestId("fox-emp-edit-memory-emp-builder"), {
    target: { value: "# Builder Role Memory\nRun npm run typecheck.\n" },
  });
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-emp-save-emp-builder"));
  });
  assert.equal(updateCalls[0].id, "emp-builder");
  assert.equal(updateCalls[0].patch.role, "Senior Full-stack Builder");
  assert.match(updateCalls[0].patch.memoryContent, /Run npm run typecheck/);

  // Reset Context + Pause + 2-step Fire confirm
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-emp-reset-emp-builder"));
  });
  assert.deepEqual(resetIds, ["emp-builder"]);
  assert.ok(view.getByTestId("fox-team-feedback"));

  await act(async () => {
    fireEvent.click(view.getByTestId("fox-emp-toggle-emp-builder"));
  });
  assert.deepEqual(updateCalls[1], { id: "emp-builder", patch: { enabled: false } });

  fireEvent.click(view.getByTestId("fox-emp-fire-emp-builder"));
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-emp-fire-confirm-emp-builder"));
  });
  assert.deepEqual(firedIds, ["emp-builder"]);
});

test("FoxInboxStrip, FoxProjectsPanel, and FoxLivePanel render @employeeSlug identity badges", () => {
  const workers = [
    {
      sessionId: "sess-rev-1",
      workerId: "pw-rev-1",
      hostId: "local",
      hostLabel: "Local",
      name: "web-app (emp-reviewer)",
      cwd: "/srv/web",
      running: true,
      awaitingInput: false,
      modified: new Date().toISOString(),
      changedFiles: ["src/auth.ts"],
      projectRoot: "/srv/web",
      projectName: "web-app",
      lane: "emp-reviewer",
      employeeId: "fox-reviewer",
      employeeName: "Reviewer",
      employeeSlug: "reviewer",
    },
  ];
  const inbox = [
    {
      id: "ev-emp-1",
      kind: "completed",
      createdAt: Date.now(),
      read: false,
      workerId: "pw-rev-1",
      sessionId: "sess-rev-1",
      hostId: "local",
      hostLabel: "Local",
      projectRoot: "/srv/web",
      projectName: "web-app",
      title: "@reviewer · web-app finished",
      summary: "Review report ready.",
      employeeId: "fox-reviewer",
      employeeName: "Reviewer",
      employeeSlug: "reviewer",
    },
  ];

  const stripView = render(
    React.createElement(FoxInboxStrip, {
      items: inbox,
      onInspectSession() {},
      onAskFox() {},
      onDismiss() {},
      onMarkAllRead() {},
    }),
  );
  assert.ok(stripView.getByText("@reviewer"));
  cleanup();

  const projectsView = render(
    React.createElement(FoxProjectsPanel, {
      workers,
      inbox,
      onInspectWorker() {},
      onTakeOver() {},
    }),
  );
  assert.equal(projectsView.getAllByText("@reviewer").length, 2);
  cleanup();

  const liveView = render(
    React.createElement(FoxLivePanel, {
      workers,
      selectedWorkerId: "sess-rev-1",
      onSelectWorker() {},
      workerLive: {
        sessionId: "sess-rev-1",
        hostId: "local",
        hostLabel: "Local",
        name: "web-app (emp-reviewer)",
        cwd: "/srv/web",
        running: true,
        awaitingInput: false,
        recentMessages: [],
        changedFiles: [],
        employeeSlug: "reviewer",
      },
      loading: false,
      onRefresh() {},
      onTakeOver() {},
    }),
  );
  assert.equal(liveView.getAllByText("@reviewer").length, 2);
});
