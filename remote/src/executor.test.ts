import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@a2a-js/sdk";
import { approvalAsk, parseApproval, parseReply, textOf, workItemFrom } from "./executor.js";
import { attemptStep, describe, modelName, specFor, stepFor, stepsMarkdown, target } from "./runs.js";
import { contextFrom, lastRun, plain } from "./jira.js";

const msg = (parts: unknown[]) => ({ parts } as unknown as Message);

test("reads the work item from the data part", () => {
  const item = workItemFrom(msg([
    { content: { $case: "text", value: "Please work on KAN-7" } },
    { content: { $case: "data", value: { invocationType: "ISSUE_ASSIGNMENT", workItem: { id: "10007", key: "KAN-7", summary: "Fix total", description: "Repo: https://github.com/o/r" } } } },
  ]));
  assert.deepEqual(item, { key: "KAN-7", summary: "Fix total", description: "Repo: https://github.com/o/r" });
});

test("no work item, no run", () => {
  assert.equal(workItemFrom(msg([{ content: { $case: "text", value: "hi" } }])), undefined);
});

test("says why an attempt failed", () => {
  assert.deepEqual(describe({ id: 1, kind: "attempt_checked", iteration: 2, failing: ["test_total"], broken: [] }),
    ["Attempt 2 didn't pass.", "Still failing: test_total", ""]);
  assert.deepEqual(describe({ id: 2, kind: "cascade", step: "reviewed", accept: false, why: "edits the test" }),
    ["The reviewer turned the fix down:", "edits the test"]);
  assert.equal(describe({ id: 3, kind: "usage" }), null);
});

test("finds the repo inside a Jira smart link", () => {
  const d = "Fix it\n\nRepo: [GitHub - o/r: a shop|https://github.com/o/r|smart-link]\nCheck: node --test test/coupon.test.js";
  assert.deepEqual(target(d), { repoUrl: "https://github.com/o/r", verifyCommand: "node --test test/coupon.test.js" });
});

test("Start work sends only the browsing context", () => {
  const item = workItemFrom(msg([{ content: { $case: "data", value: { browsingContext: { url: "https://x.atlassian.net/browse/CLSD-6", product: "jsm" } } } }]));
  assert.equal(item?.key, "CLSD-6");
});

test("says why a run stopped before any attempt", () => {
  assert.deepEqual(describe({ id: 4, kind: "failed", reason: "No package-lock.json found." }), ["Stopped: No package-lock.json found."]);
});

test("gathers comments, links, parent and pages, leaving out the app's own comments", () => {
  const issue = { key: "SHOP-2", fields: {
    parent: { key: "SHOP-1", fields: { summary: "Checkout" } },
    comment: { comments: [
      { body: "Happens only with coupons over 5%", author: { displayName: "Ana", accountType: "atlassian" } },
      { body: "Loop Runner started on ...", author: { displayName: "Loop Runner for Jira", accountType: "app" } },
    ] },
    issuelinks: [{ type: { outward: "blocks", inward: "is blocked by" }, outwardIssue: { key: "SHOP-3", fields: { summary: "Launch sale" } } }],
  } };
  const linked = [{ key: "SHOP-3", fields: { summary: "Launch sale", status: { name: "To Do" }, description: "Sale starts Friday" } }];
  const { context, history, sources } = contextFrom(issue, linked, [{ object: { title: "Checkout rules", url: "https://x/wiki/1" } }]);
  assert.deepEqual(sources, ["parent SHOP-1", "1 comment", "SHOP-3 (blocks)", 'page "Checkout rules"', "the last Loop Runner run"]);
  assert.match(context, /Ana: Happens only with coupons over 5%/);
  assert.equal(history, "- Loop Runner started on ...");
  assert.match(context, /blocks SHOP-3 \(To Do\): Launch sale\nSale starts Friday/);
  assert.doesNotMatch(context, /Loop Runner started/);  // people's context only
});

test("the task carries the context under its own heading", () => {
  assert.equal(specFor({ key: "A-1", summary: "S", description: "D", context: "C" }), "S\n\nD\n\n## Context from Jira\nC");
  assert.equal(specFor({ key: "A-1", summary: "S", description: "D" }), "S\n\nD");
  assert.match(specFor({ key: "A-1", summary: "S", description: "D", context: "C", history: "- H" }),
    /## Context from Jira\nC\n\n## The last Loop Runner run on this work item\n.*lead to check.*\n- H$/s);
});

test("the last run is the app's comments from its latest start", () => {
  const comments = ["Loop Runner started on r.", "Gave up after 4 attempts.", "Loop Runner started on r.\nDone means x.", "The reviewer turned the fix down:\nedits the test"];
  assert.equal(lastRun(comments), "- Loop Runner started on r. Done means x.\n- The reviewer turned the fix down: edits the test");
  assert.equal(lastRun(["Unrelated app note"]), undefined);
});

test("smart links become plain URLs, and linked items' Repo/Check lines are dropped", () => {
  assert.equal(plain("Repo: [https://github.com/o/r|https://github.com/o/r|smart-link] and [docs|https://x.io/d]"),
    "Repo: https://github.com/o/r and https://x.io/d");
  const issue = { key: "A-2", fields: { issuelinks: [{ type: { outward: "relates to" }, outwardIssue: { key: "A-3", fields: {} } }] } };
  const linked = [{ key: "A-3", fields: { summary: "Other", status: { name: "Open" }, description: "Broken shipping\n\nRepo: https://github.com/o/r\nCheck: npm test" } }];
  const { context } = contextFrom(issue, linked, []);
  assert.match(context, /Broken shipping/);
  assert.doesNotMatch(context, /Check: npm test|Repo:/);
});

test("the timeline: attempts, verdicts, handovers and pull requests as steps", () => {
  assert.equal(modelName("claude-haiku-5-5"), "Haiku 5.5");
  assert.equal(modelName("gpt-5"), "gpt-5");
  assert.deepEqual(attemptStep(1, "claude-haiku-5-5", false, { id: 1, kind: "attempt_checked", failing: ["coupon takes 10%"], broken: [] }),
    { kind: "attempt", ok: false, title: "Attempt 1 (Haiku 5.5) didn't pass", detail: "Still failing: coupon takes 10%" });
  assert.equal(attemptStep(2, "claude-sonnet-4-6", true).title, "Attempt 2 (Sonnet 4.6) passed the check");
  assert.deepEqual(stepFor({ id: 2, kind: "cascade", step: "reviewed", accept: false, why: "shipping still uses >" }),
    { kind: "review", ok: false, title: "Reviewer turned the fix down", detail: "shipping still uses >" });
  assert.equal(stepFor({ id: 3, kind: "cascade", step: "fix", model: "claude-sonnet-4-6", reason: "the reviewer rejected its fix: x" })?.title,
    "Handed to Sonnet 4.6");
  assert.equal(stepFor({ id: 4, kind: "usage" }), null);
  assert.equal(stepsMarkdown([{ kind: "pr", ok: true, title: "Opened a pull request", url: "https://g/p/1" }]),
    "✅ Opened a pull request\n   https://g/p/1");
});

test("runs and agent tasks come back after a restart", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { writeJson } = await import("./store.js");
  const { FileTaskStore } = await import("./store.js");
  const { Runs } = await import("./runs.js");
  const dir = mkdtempSync(`${tmpdir()}/lr-`);
  const invocation = { apiBaseUrl: "", installationId: "site-1", claims: {} };
  const run = { issueKey: "A-1", repoUrl: "r", verifyCommand: "c", status: "passed", lines: ["Fixed"], steps: [], sources: [], latest: "Fixed", startedAt: "" };
  const lost = { ...run, issueKey: "A-2", status: "running" };  // the server died before Loop Runner started it
  writeJson(`${dir}/runs.json`, { runs: [["site-1:A-1", { run, invocation, item: { key: "A-1" } }], ["site-1:A-2", { run: lost, invocation, item: { key: "A-2" } }]], starts: [] });
  const runs = new Runs(`${dir}/runs.json`);
  assert.equal(runs.get(invocation as never, "A-1")?.latest, "Fixed");
  assert.equal(runs.get(invocation as never, "A-2")?.status, "failed");

  const tasks = new FileTaskStore(`${dir}/tasks.json`);
  await tasks.save({ id: "t1", contextId: "c", metadata: { runKey: "site-1:A-1" } } as never);
  const again = new FileTaskStore(`${dir}/tasks.json`);
  assert.equal((await again.load("t1"))?.contextId, "c");
  assert.equal(again.forRun("site-1:A-1").length, 1);
});

test("a demo run is the chosen bug on the demo repo, keeping the work item's context", async () => {
  const { demoItem, namesRepo } = await import("./demo.js");
  const item = demoItem({ key: "J-1", summary: "Try it", description: "", context: "### Comments\n- Ana: hi", sources: ["1 comment"] }, "coupon");
  assert.equal(item?.summary, "A 10% coupon makes the order free");
  assert.deepEqual(target(item!.description), { repoUrl: "https://github.com/NileetSavale/looprunner-demo-shop", verifyCommand: "node --test test/coupon.test.js" });
  assert.equal(item?.context, "### Comments\n- Ana: hi");
  assert.equal(demoItem({ key: "J-1", summary: "", description: "" }, "nope"), undefined);
  assert.equal(namesRepo("Fix it\nRepo: https://github.com/o/r"), true);
  assert.equal(namesRepo("Fix it"), false);
});

test("a reply to 'which repo?' picks a demo bug or names a repo", () => {
  assert.deepEqual(parseReply("demo coupon please"), { kind: "demo", bug: "coupon" });
  assert.deepEqual(parseReply("demo"), { kind: "demo", bug: "coupon" });
  assert.deepEqual(parseReply("try the tax one"), { kind: "demo", bug: "tax" });
  assert.deepEqual(parseReply("Repo: https://github.com/o/r.git\nCheck: pytest -q"), { kind: "repo", repoUrl: "https://github.com/o/r", check: "pytest -q" });
  assert.deepEqual(parseReply("https://github.com/o/r"), { kind: "repo", repoUrl: "https://github.com/o/r", check: "npm test" });
  assert.equal(parseReply("hello?"), null);
  assert.equal(textOf(msg([{ content: { $case: "text", value: "demo" } }, { content: { $case: "data", value: {} } }])), "demo");
});

test("a project's default repo and check fill in what the work item doesn't say", async () => {
  const { Settings, withDefaults } = await import("./settings.js");
  const settings = new Settings(null);
  assert.deepEqual(settings.set("s", "SHOP", "https://github.com/o/r/", "", "me"), { error: "Give the check: a command that fails now and passes when the work is done, e.g. npm test" });
  assert.ok("error" in settings.set("s", "SHOP", "https://gitlab.com/o/r", "npm test", "me"));
  const saved = settings.set("s", "SHOP", "https://github.com/o/r.git", "npm test", "me");
  assert.equal("saved" in saved && saved.saved?.repoUrl, "https://github.com/o/r");
  const project = settings.get("s", "SHOP");
  assert.deepEqual(target(withDefaults({ key: "SHOP-1", summary: "", description: "Fix it" }, project).description),
    { repoUrl: "https://github.com/o/r", verifyCommand: "npm test" });
  // the work item's own lines win
  assert.deepEqual(target(withDefaults({ key: "SHOP-2", summary: "", description: "Check: node --test x.js" }, project).description),
    { repoUrl: "https://github.com/o/r", verifyCommand: "node --test x.js" });
  assert.equal(settings.get("other-site", "SHOP"), undefined);
  assert.deepEqual(settings.set("s", "SHOP", "", "", "me"), { saved: null });
});

test("a project's pipeline goes with its work items unless one is already set", async () => {
  const { Settings, withDefaults } = await import("./settings.js");
  const settings = new Settings(null);
  settings.set("s", "P", "https://github.com/o/r", "npm test", "me", "quick");
  assert.equal(withDefaults({ key: "P-1", summary: "", description: "" }, settings.get("s", "P")).pipeline, "quick");
  settings.set("s", "P", "https://github.com/o/r", "npm test", "me");
  assert.equal(withDefaults({ key: "P-1", summary: "", description: "" }, settings.get("s", "P")).pipeline, undefined);
});

test("approval replies and the approval step on the timeline", () => {
  assert.deepEqual(parseApproval("approve"), { accept: true, note: "" });
  assert.deepEqual(parseApproval("LGTM!"), { accept: true, note: "" });
  assert.deepEqual(parseApproval("reject: it changes the public API"), { accept: false, note: "it changes the public API" });
  assert.deepEqual(parseApproval("No, keep refunds as they are"), { accept: false, note: "keep refunds as they are" });
  assert.equal(parseApproval("maybe later?"), null);
  assert.match(approvalAsk("-a\n+b"), /```diff\n-a\n\+b\n```/);
  assert.equal(stepFor({ id: 1, kind: "cascade", step: "approve", step_kind: "approve", waiting: true, files: ["src/money.js"] })?.title, "Waiting for your approval");
  assert.deepEqual(stepFor({ id: 2, kind: "cascade", step: "approved", accept: false, why: "too broad" }),
    { kind: "approval", ok: false, title: "Turned down by a person", detail: "too broad" });
});

test("only someone who can edit the work item may approve or turn down its fix", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { writeJson } = await import("./store.js");
  const { Runs } = await import("./runs.js");
  const dir = mkdtempSync(`${tmpdir()}/lr-`);
  const started = { apiBaseUrl: "", installationId: "site-1", claims: { principal: "admin" } };
  const run = { issueKey: "A-1", repoUrl: "r", verifyCommand: "c", status: "passed", lines: [], steps: [], sources: [], latest: "",
                startedAt: "", sessionId: "s1", awaiting: { step: "approve", diff: "" } };
  writeJson(`${dir}/runs.json`, { runs: [["site-1:A-1", { run, invocation: started, item: { key: "A-1" } }]], starts: [] });
  const runs = new Runs(`${dir}/runs.json`);
  const asked: string[] = [];
  runs.mayEdit = async (invocation, issueKey) => {
    const who = String(invocation.claims.principal);
    asked.push(`${issueKey}:${who}`);
    return who === "editor" ? "yes" : who === "old-install" ? "unknown" : "no";
  };
  const viewer = { ...started, claims: { principal: "viewer" } };
  assert.match(String(await runs.answer("site-1:A-1", true, "", viewer as never)), /Only someone who can edit/);
  assert.deepEqual(asked, ["A-1:viewer"]);  // the person answering, not the one who started the run
  const oldInstall = { ...started, claims: { principal: "old-install" } };
  assert.match(String(await runs.answer("site-1:A-1", true, "", oldInstall as never)), /update Loop Runner/);
  assert.equal(runs.get(started as never, "A-1")?.awaiting?.step, "approve");  // still waiting
});
