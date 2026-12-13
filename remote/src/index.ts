import type { AgentCard } from "@a2a-js/sdk";
import { DefaultRequestHandler } from "@a2a-js/sdk/server";
import { jsonRpcHandler } from "@a2a-js/sdk/server/express";
import express, { type Request, type Response } from "express";
import { LoopRunnerExecutor } from "./executor.js";
import { forgeUser, type Invocation, requireFit } from "./fit.js";
import { DEMO_BUGS, demoItem, namesRepo } from "./demo.js";
import { comment, getIssue } from "./jira.js";
import { Runs } from "./runs.js";
import { FileTaskStore } from "./store.js";

const appId = process.env.FORGE_APP_ID;
if (!appId) throw new Error("Set FORGE_APP_ID (the id in forge/manifest.yml after app/)");
const LABEL = "loop-runner";

const card: AgentCard = {
  name: "Loop Runner",
  description: "Fixes a work item in a loop of attempts until its check passes, and says why each attempt failed.",
  supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant: "", url: "https://example.invalid/a2a/json-rpc" }],
  provider: undefined, version: "1.0.0", capabilities: { extensions: [], streaming: false },
  securitySchemes: {}, securityRequirements: [], defaultInputModes: ["text/plain"], defaultOutputModes: ["text/markdown"],
  skills: [], signatures: [],
};

const runs = new Runs();
const store = new FileTaskStore();
const handler = new DefaultRequestHandler(card, store, new LoopRunnerExecutor(store, runs));
const invocationOf = (req: Request) => (req as Request & { invocation: Invocation }).invocation;
const fit = requireFit(appId);

const app = express();
app.use((req, res, next) => {
  res.on("finish", () => console.log(new Date().toISOString(), req.method, req.path, res.statusCode));
  next();
});
app.get("/healthz", (_req, res) => { res.status(204).end(); });
app.use("/a2a/json-rpc", fit, express.json(), jsonRpcHandler({ requestHandler: handler, userBuilder: forgeUser }));

// The issue panel (forge/src/frontend): the run on this work item, start one, stop it
app.post("/panel/status", fit, express.json(), async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const issueKey = String(req.body?.issueKey ?? "");
  const run = runs.get(invocation, issueKey) ?? null;
  // With nothing run yet, say whether the work item names a repo, so the panel can offer the demo instead
  const demo = run ? undefined : (await getIssue(invocation, issueKey).then((i) => i && !namesRepo(i.description)))
    ? DEMO_BUGS.map(({ key, title }) => ({ key, title })) : undefined;
  res.json({ run, demo });
});
app.post("/panel/demo", fit, express.json(), async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const item = await getIssue(invocation, String(req.body?.issueKey ?? ""));
  const demo = item && demoItem(item, String(req.body?.bug ?? ""));
  if (!demo) return res.json({ refused: "Pick one of the demo bugs." });
  res.json(runs.start(invocation, demo));
});
app.post("/panel/start", fit, express.json(), async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const item = await getIssue(invocation, String(req.body?.issueKey ?? ""));
  if (!item) return res.json({ refused: "Couldn't read this work item." });
  res.json(runs.start(invocation, item));
});
app.post("/panel/stop", fit, express.json(), async (req: Request, res: Response) => {
  await runs.stop(invocationOf(req), String(req.body?.issueKey ?? ""));
  res.json({ ok: true });
});

// Forge trigger on avi:jira:updated:issue: adding the loop-runner label starts a run
app.post("/events/issue-updated", fit, express.json(), async (req: Request, res: Response) => {
  res.status(204).end();
  const event = req.body ?? {};
  const added = (event.changelog?.items ?? []).some((i: { field?: string; fromString?: string; toString?: string }) =>
    i.field === "labels" && (i.toString ?? "").split(" ").includes(LABEL) && !(i.fromString ?? "").split(" ").includes(LABEL));
  if (!added || !event.issue?.key) return;
  const invocation = invocationOf(req);
  const item = await getIssue(invocation, event.issue.key);
  if (!item) return;
  if (!namesRepo(item.description))  // never guess a repo: say what's missing instead
    return comment(invocation, item.key, [
      `Loop Runner saw the ${LABEL} label but this work item doesn't say which repo to fix.`,
      "Add a line like \"Repo: https://github.com/owner/name\" and one like \"Check: npm test\" to the description, then add the label again.",
    ]);
  console.log(`Label added on ${item.key}:`, JSON.stringify(runs.start(invocation, item)).slice(0, 200));
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Loop Runner for Jira listening on ${port}`));
