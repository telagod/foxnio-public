import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCompletionGate, evaluateEvidenceStaleness } from "./evidence.ts";

function makeEvidence(overrides = {}) {
  return {
    id: "ev-1",
    missionId: "m-1",
    criterionId: "crit-1",
    criterionLabel: "Unit tests pass",
    kind: "check",
    summary: "5092 pass, 0 fail",
    command: "npm test",
    hostId: "local",
    cwd: "/srv/repo",
    boundGitSha: "aaaa1111bbbb2222",
    boundDirty: false,
    capturedAt: 1000,
    status: "passed",
    humanCheckedOff: true,
    checkedOffAt: 1200,
    ...overrides,
  };
}

test("evaluateEvidenceStaleness flags Git SHA drift and clean-to-dirty modifications while keeping unbound separate", () => {
  const evSha = makeEvidence({ id: "ev-sha", boundGitSha: "aaaa1111" });
  const evDirty = makeEvidence({ id: "ev-dirty", boundGitSha: "bbbb2222", boundDirty: false });
  const evFresh = makeEvidence({ id: "ev-fresh", cwd: "/srv/other", boundGitSha: "cccc3333", boundDirty: true });
  const evUnbound = makeEvidence({ id: "ev-unbound", boundGitSha: null, criterionLabel: "Manual note" });

  const evaluated = evaluateEvidenceStaleness(
    [evSha, evDirty, evFresh, evUnbound],
    [
      { hostId: "local", cwd: "/srv/repo", headSha: "bbbb2222", dirty: true },
      { hostId: "local", cwd: "/srv/other", headSha: "cccc3333", dirty: true },
    ],
  );

  assert.equal(evaluated[0].stale, true);
  assert.equal(evaluated[0].staleReason, "git_sha_drifted");
  assert.equal(evaluated[0].status, "stale");
  assert.equal(evaluated[0].humanCheckedOff, false);

  assert.equal(evaluated[1].stale, true);
  assert.equal(evaluated[1].staleReason, "working_tree_modified");
  assert.equal(evaluated[1].status, "stale");

  assert.equal(evaluated[2].stale, false);
  assert.equal(evaluated[2].status, "passed");

  assert.equal(evaluated[3].boundGitSha, null);
  assert.equal(evaluated[3].stale, false);
});

test("evaluateCompletionGate enforces all hard blockers until human sign-off on fresh green evidence", () => {
  const missing = evaluateCompletionGate({
    evidence: [],
    pendingApprovals: 0,
    pendingAsks: 0,
    activeWorkers: 0,
  });
  assert.equal(missing.canComplete, false);
  assert.ok(missing.blockers.some((b) => b.code === "no_evidence"));

  const multiBlocked = evaluateCompletionGate({
    evidence: [
      makeEvidence({ id: "e1", stale: true, status: "stale", humanCheckedOff: false }),
      makeEvidence({ id: "e2", status: "blocked", humanCheckedOff: false }),
      makeEvidence({ id: "e3", status: "passed", humanCheckedOff: false }),
    ],
    pendingApprovals: 1,
    pendingAsks: 2,
    activeWorkers: 1,
    uncertainDispatches: 1,
  });
  assert.equal(multiBlocked.canComplete, false);
  const codes = new Set(multiBlocked.blockers.map((b) => b.code));
  for (const expected of [
    "stale_evidence",
    "criterion_not_passed",
    "human_signoff_required",
    "pending_approvals",
    "pending_asks",
    "active_workers",
    "uncertain_dispatch",
  ]) {
    assert.ok(codes.has(expected), `missing blocker ${expected}`);
  }

  const green = evaluateCompletionGate({
    evidence: [makeEvidence({ stale: false, status: "passed", humanCheckedOff: true })],
    pendingApprovals: 0,
    pendingAsks: 0,
    activeWorkers: 0,
    uncertainDispatches: 0,
  });
  assert.equal(green.canComplete, true);
  assert.deepEqual(green.blockers, []);
  assert.equal(green.checkedOffCount, 1);
  assert.equal(green.totalCriteriaCount, 1);
});
