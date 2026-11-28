import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test from "node:test";

const { renderActivityPieces } = await import("./ChatWindow-transcript-group-row.tsx");

const call = (id, name = "bash") => ({ type: "toolCall", toolCallId: id, toolName: name, input: { command: id } });
const assistant = (content) => ({ role: "assistant", provider: "p", model: "m", content });

test("folded activity keeps tool calls from separate messages as separate entries", () => {
  const thinking = { type: "thinking", thinking: "plan" };
  const messages = [
    { role: "user", content: "go" },
    assistant([call("a")]),
    assistant([thinking, call("b"), call("c")]),
    { role: "custom", customType: "developer", content: "notice", display: true },
    assistant([call("d")]),
  ];
  const pieces = [
    { index: 1, blocks: messages[1].content },
    { index: 2, blocks: messages[2].content },
    { index: 3 },
    { index: 4, blocks: messages[4].content },
  ];
  const calls = [];
  renderActivityPieces(messages, pieces, (idx, options) => { calls.push({ idx, options }); return null; });

  // One entry per piece, in order: nothing merged across messages, and the
  // parallel calls of message 2 stay together with their thinking block.
  assert.deepEqual(calls.map(({ idx }) => idx), [1, 2, 3, 4]);
  assert.deepEqual(
    calls.map(({ options }) => options.messageOverride?.content.map((b) => b.toolCallId ?? b.type)),
    [["a"], ["thinking", "b", "c"], undefined, ["d"]],
  );
  assert.deepEqual(calls[1].options.sourceBlockIndices, [0, 1, 2]);
  assert.equal(new Set(calls.map(({ idx, options }) => `${options.keyPrefix}-${idx}`)).size, calls.length);
});

test("a finished turn shows duration and token totals in the Process details summary", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { renderTranscriptGroupRow } = await import("./ChatWindow-transcript-group-row.tsx");
  const { planTranscriptRows } = await import("../lib/chat-transcript-plan.ts");
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const messages = [
    { role: "user", content: "go", timestamp: 1_000_000 },
    { ...assistant([call("a")]), timestamp: 1_005_000, usage: { input: 12_000, output: 3_000, cacheRead: 8_000, cacheWrite: 0, cost: zeroCost } },
    { ...assistant([{ type: "text", text: "done" }]), timestamp: 1_072_000, usage: { input: 500, output: 200, cacheRead: 100, cacheWrite: 0, cost: zeroCost } },
  ];
  const rows = planTranscriptRows(messages, {});
  const group = rows.find((row) => row.kind === "group");
  assert.ok(group, "a turn with tool activity must plan as a group row");
  const rendered = renderTranscriptGroupRow(group, {
    messages,
    renderMessage: (idx) => React.createElement("div", { key: `msg-${idx}` }, `msg-${idx}`),
    flat: false,
    messageRefs: { current: [] },
    visibleRefIndexByMessage: new Map(),
  });
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, ...rendered));
  // 72 s from the user message to the final reply, 13k in / 3.2k out /
  // 8.1k cached across both model requests in the turn.
  assert.match(html, /1m 12s/, `the folded row must show the turn duration, got: ${html.slice(0, 400)}`);
  assert.match(html, /13k in · 3\.2k out · 8\.1k cached|chatWindow\.turnTokens/, `the folded row must show the turn token totals, got: ${html.slice(0, 400)}`);
});

test("a finished turn without timestamps or usage shows no stats in the summary", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { renderTranscriptGroupRow } = await import("./ChatWindow-transcript-group-row.tsx");
  const { planTranscriptRows } = await import("../lib/chat-transcript-plan.ts");
  const messages = [
    { role: "user", content: "go" },
    assistant([call("a")]),
    assistant([{ type: "text", text: "done" }]),
  ];
  const rows = planTranscriptRows(messages, {});
  const group = rows.find((row) => row.kind === "group");
  assert.ok(group, "a turn with tool activity must plan as a group row");
  const rendered = renderTranscriptGroupRow(group, {
    messages,
    renderMessage: (idx) => React.createElement("div", { key: `msg-${idx}` }, `msg-${idx}`),
    flat: false,
    messageRefs: { current: [] },
    visibleRefIndexByMessage: new Map(),
  });
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, ...rendered));
  // Missing data renders as nothing, never as zero.
  assert.doesNotMatch(html, /chatWindow\.turnTokens/);
  assert.doesNotMatch(html, /\d+(\.\d+)?k in/);
  assert.match(html, /Completed \d+ steps?|chatWindow\.completedSteps/);
});

test("a finished turn folds its activity into one Completed N steps row", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { renderTranscriptGroupRow } = await import("./ChatWindow-transcript-group-row.tsx");
  const { planTranscriptRows } = await import("../lib/chat-transcript-plan.ts");
  const messages = [
    { role: "user", content: "go" },
    assistant([call("a")]),
    assistant([{ type: "text", text: "done" }]),
  ];
  const rows = planTranscriptRows(messages, {});
  const group = rows.find((row) => row.kind === "group");
  assert.ok(group, "a turn with tool activity must plan as a group row");
  const rendered = renderTranscriptGroupRow(group, {
    messages,
    renderMessage: (idx) => React.createElement("div", { key: `msg-${idx}` }, `msg-${idx}`),
    flat: false,
    messageRefs: { current: [] },
    visibleRefIndexByMessage: new Map(),
  });
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, ...rendered));
  // The final reply stays visible; the activity folds to one summary row.
  assert.match(html, /msg-2/, "the final reply must stay expanded");
  assert.match(html, /Completed \d+ steps?|chatWindow\.completedSteps/, `the folded row must read as completed steps, got: ${html.slice(0, 300)}`);
  assert.match(html, /tool calls?|chatWindow\.toolCallCount/, "the folded row must count tool calls");
});

test("counts thinking blocks in Process details and keeps error turns expanded by default", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { renderTranscriptGroupRow } = await import("./ChatWindow-transcript-group-row.tsx");
  const { planTranscriptRows } = await import("../lib/chat-transcript-plan.ts");

  const messages = [
    { role: "user", content: "diagnose" },
    { ...assistant([{ type: "thinking", thinking: "t1" }, call("a")]) },
    { ...assistant([{ type: "thinking", thinking: "t2" }, call("b")]), stopReason: "error", errorMessage: "upstream 500" },
  ];
  const rows = planTranscriptRows(messages, {});
  const group = rows.find((row) => row.kind === "group");
  assert.ok(group);
  const rendered = renderTranscriptGroupRow(group, {
    messages,
    renderMessage: (idx) => React.createElement("div", { key: `msg-${idx}` }, `msg-${idx}`),
    flat: false,
    messageRefs: { current: [] },
    visibleRefIndexByMessage: new Map(),
  });
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, ...rendered));
  assert.match(html, /2 thinking blocks|chatWindow\.thinkingBlockCount/);
  assert.match(html, /aria-expanded="true"/, "error turns must keep Process details expanded by default");
});

test("Process details renders crisp icon+value metric chips without verbose summary text", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { renderTranscriptGroupRow } = await import("./ChatWindow-transcript-group-row.tsx");
  const { planTranscriptRows } = await import("../lib/chat-transcript-plan.ts");
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const messages = [
    { role: "user", content: "go", timestamp: 1_000_000 },
    { ...assistant([{ type: "thinking", thinking: "plan" }, call("a"), call("b")]), timestamp: 1_005_000, usage: { input: 12_000, output: 3_000, cacheRead: 8_000, cacheWrite: 0, cost: zeroCost } },
    { ...assistant([{ type: "text", text: "done" }]), timestamp: 1_072_000, usage: { input: 500, output: 200, cacheRead: 100, cacheWrite: 0, cost: zeroCost } },
  ];
  const rows = planTranscriptRows(messages, {});
  const group = rows.find((row) => row.kind === "group");
  assert.ok(group);
  const rendered = renderTranscriptGroupRow(group, {
    messages,
    renderMessage: (idx) => React.createElement("div", { key: `msg-${idx}` }, `msg-${idx}`),
    flat: false,
    messageRefs: { current: [] },
    visibleRefIndexByMessage: new Map(),
  });
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, ...rendered));
  const metricsStart = html.indexOf('class="process-details-metrics"');
  assert.notEqual(metricsStart, -1, "expected .process-details-metrics element");
  const metricsHtml = html.slice(metricsStart);
  for (const metric of ["steps", "tools", "thinking", "duration", "input", "output", "cache"]) {
    assert.match(metricsHtml, new RegExp(`data-metric="${metric}"`), `expected icon metric chip for ${metric}`);
  }
  assert.match(metricsHtml, /<svg/);
  const visibleValues = metricsHtml.replace(/title="[^"]*"/g, "").replace(/<[^>]+>/g, " ").trim();
  assert.doesNotMatch(visibleValues, /Completed|tool call|thinking block|cached|已完成|工具调用|思考块/i);
  assert.match(visibleValues, /\b1m 12s\b/);
  assert.match(visibleValues, /\b13k\b/);
  assert.match(visibleValues, /\b3\.2k\b/);
  assert.match(visibleValues, /\b8\.1k\b/);
});

test("formatTokens promotes million/billion scales without emitting 4-digit k", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { formatTokens } = await import("../lib/subagent-format.ts");
  const { renderTranscriptGroupRow } = await import("./ChatWindow-transcript-group-row.tsx");
  const { planTranscriptRows } = await import("../lib/chat-transcript-plan.ts");

  assert.equal(formatTokens(500), "500");
  assert.equal(formatTokens(1_000), "1k");
  assert.equal(formatTokens(8_100), "8.1k");
  assert.equal(formatTokens(132_000), "132k");
  assert.equal(formatTokens(999_400), "999k");
  assert.equal(formatTokens(999_500), "1M");
  assert.equal(formatTokens(5_063_000), "5.1M");
  assert.equal(formatTokens(12_400_000), "12M");
  assert.equal(formatTokens(999_500_000), "1B");
  assert.equal(formatTokens(1_500_000_000), "1.5B");

  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const messages = [
    { role: "user", content: "go", timestamp: 1_000_000 },
    { ...assistant([call("a")]), timestamp: 1_010_000, usage: { input: 132_000, output: 13_000, cacheRead: 5_063_000, cacheWrite: 0, cost: zeroCost } },
    { ...assistant([{ type: "text", text: "done" }]), timestamp: 1_173_000, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: zeroCost } },
  ];
  const rows = planTranscriptRows(messages, {});
  const group = rows.find((row) => row.kind === "group");
  assert.ok(group);
  const rendered = renderTranscriptGroupRow(group, {
    messages,
    renderMessage: (idx) => React.createElement("div", { key: `msg-${idx}` }, `msg-${idx}`),
    flat: false,
    messageRefs: { current: [] },
    visibleRefIndexByMessage: new Map(),
  });
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, ...rendered));
  assert.match(html, /data-metric="cache"[^>]*><svg[^>]*>[\s\S]*?<\/svg><span>5\.1M<\/span>/);
  assert.doesNotMatch(html, /\b5063k\b/);
});
