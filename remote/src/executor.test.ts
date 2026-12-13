import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@a2a-js/sdk";
import { workItemFrom } from "./executor.js";
import { describe, target } from "./runs.js";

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
