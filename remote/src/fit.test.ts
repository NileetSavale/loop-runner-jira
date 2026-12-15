import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextFunction, Request, Response } from "express";
import { settingsPageOnly } from "./fit.js";

function call(module: string, body: Record<string, unknown>, project?: string) {
  const req = { path: "/project/settings", body, invocation: { claims: {
    app: { module: { type: module } }, context: project ? { extension: { project: { key: project } } } : {},
  } } } as unknown as Request;
  let status = 200;
  let passed = false;
  const res = { status(code: number) { status = code; return this; }, json() { return this; } } as unknown as Response;
  settingsPageOnly(req, res, (() => { passed = true; }) as NextFunction);
  return passed ? 200 : status;
}

test("only the project settings page, which Jira shows to project admins, can change settings or link the site", () => {
  assert.equal(call("jira:projectSettingsPage", { projectKey: "CLSD" }, "CLSD"), 200);
  assert.equal(call("jira:issuePanel", { projectKey: "CLSD" }, "CLSD"), 403);       // any user who can see a work item
  assert.equal(call("rovo:agentConnector", {}), 403);
  assert.equal(call("jira:projectSettingsPage", { projectKey: "OTHER" }, "CLSD"), 403);  // an admin of one project, about another
});
