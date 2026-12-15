import type { AgentCard } from "@a2a-js/sdk";
import { DefaultRequestHandler } from "@a2a-js/sdk/server";
import { jsonRpcHandler } from "@a2a-js/sdk/server/express";
import express, { type Request, type Response } from "express";
import { LoopRunnerExecutor } from "./executor.js";
import { forgeUser, type Invocation, requireFit, settingsPageOnly } from "./fit.js";
import { DEMO_BUGS, demoItem, namesRepo } from "./demo.js";
import { canEdit, comment, getIssue } from "./jira.js";
import { claimLink, linkOf, listPipelines, requestLink } from "./loop-runner.js";
import { Runs, target, type WorkItem } from "./runs.js";
import { Settings, withDefaults } from "./settings.js";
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
const settings = new Settings();
// A work item as runs see it: its project's default repo and check filled in where it names none
const resolve = (invocation: Invocation, item: WorkItem) =>
  withDefaults(item, item.projectKey ? settings.get(invocation.installationId, item.projectKey) : undefined);
const store = new FileTaskStore();
const handler = new DefaultRequestHandler(card, store, new LoopRunnerExecutor(store, runs, resolve));
const invocationOf = (req: Request) => (req as Request & { invocation: Invocation }).invocation;
const fit = requireFit(appId);

const app = express();
app.use((req, res, next) => {
  const started = Date.now();
  res.on("finish", () => console.log(new Date().toISOString(), req.method, req.path, res.statusCode, `${Date.now() - started}ms`));
  next();
});
app.get("/healthz", (_req, res) => { res.status(204).end(); });
app.use("/a2a/json-rpc", fit, express.json(), jsonRpcHandler({ requestHandler: handler, userBuilder: forgeUser }));

// The issue panel (forge/src/frontend): the run on this work item, start one, stop it
app.post("/panel/status", fit, express.json(), async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const issueKey = String(req.body?.issueKey ?? "");
  const run = runs.get(invocation, issueKey) ?? null;
  if (process.env.PROBE_EDIT_CHECK) canEdit(invocation, issueKey, String(invocation.claims.principal ?? ""))
    .then((ok) => console.log(`Probe: ${invocation.claims.principal} can edit ${issueKey}: ${ok}`));
  // With nothing run yet, say whether the work item names a repo, so the panel can offer the demo instead
  const item = run ? undefined : await getIssue(invocation, issueKey);
  const resolved = item && resolve(invocation, item);
  const demo = resolved && !namesRepo(resolved.description) ? DEMO_BUGS.map(({ key, title }) => ({ key, title })) : undefined;
  // What a run here would use, for the panel to say before it starts
  const uses = resolved && !demo ? { ...target(resolved.description), pipeline: resolved.pipeline ?? "reviewed-cascade",
    fromProject: !namesRepo(item.description) } : undefined;
  res.json({ run, demo, uses });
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
  res.json(runs.start(invocation, resolve(invocation, item)));
});
app.post("/panel/approve", fit, express.json(), async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const key = runs.key(invocation, String(req.body?.issueKey ?? ""));
  const error = await runs.answer(key, req.body?.accept === true, String(req.body?.note ?? ""), invocation);
  res.json(error ? { refused: error } : { ok: true });
});
app.post("/panel/stop", fit, express.json(), async (req: Request, res: Response) => {
  await runs.stop(invocationOf(req), String(req.body?.issueKey ?? ""));
  res.json({ ok: true });
});

// The project settings page (forge/src/settings): the project's default repo and check
app.post("/project/settings", fit, express.json(), settingsPageOnly, async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const projectKey = String(req.body?.projectKey ?? "");
  if (!projectKey) return res.status(400).json({ error: "No project" });
  // The pipelines Loop Runner has (custom ones show up here too); broken ones are left out
  const pipelines = (await listPipelines(invocation.installationId).catch(() => [])).filter((p) => !p.error).map(({ name, description }) => ({ name, description }));
  // Whether this site is linked to a Loop Runner account (Connect Jira on the website), and to whom
  const link = await linkOf(invocation.installationId).catch(() => ({ linked: false, user_label: "" }));
  if (req.body?.save) {
    const pipeline = String(req.body.pipeline ?? "");
    if (pipeline && !pipelines.some((p) => p.name === pipeline)) return res.json({ error: `No pipeline called ${pipeline}` });
    const by = String(invocation.claims.principal ?? invocation.claims.sub ?? "someone");
    return res.json({ ...settings.set(invocation.installationId, projectKey, String(req.body.repoUrl ?? ""), String(req.body.check ?? ""), by, pipeline), pipelines, link });
  }
  res.json({ saved: settings.get(invocation.installationId, projectKey) ?? null, pipelines, link });
});

// Settings page: link this Jira site to a Loop Runner account with the code its owner made on the website
app.post("/project/link", fit, express.json(), settingsPageOnly, async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const context = (invocation.claims.context ?? {}) as Record<string, unknown>;
  const siteUrl = String(context.siteUrl ?? context.baseUrl ?? invocation.apiBaseUrl);
  try {
    res.json(await claimLink(invocation.installationId, String(req.body?.code ?? ""), siteUrl));
  } catch (e) {
    res.json({ error: (e as Error).message });
  }
});

// Settings page: Connect opens the Loop Runner website on a one-use link for this site
const WEBSITE = (process.env.LOOP_RUNNER_WEBSITE ?? "https://loop-runner-beta.vercel.app").replace(/\/$/, "");
app.post("/project/connect", fit, express.json(), settingsPageOnly, async (req: Request, res: Response) => {
  const invocation = invocationOf(req);
  const context = (invocation.claims.context ?? {}) as Record<string, unknown>;
  const siteUrl = String(context.siteUrl ?? context.baseUrl ?? invocation.apiBaseUrl);
  try {
    const { token } = await requestLink(invocation.installationId, siteUrl);
    res.json({ url: `${WEBSITE}/connect/jira?token=${encodeURIComponent(token)}` });
  } catch (e) {
    res.json({ error: (e as Error).message });
  }
});

// Forge trigger on avi:jira:updated:issue: adding the loop-runner label starts a run
app.post("/events/issue-updated", fit, express.json(), async (req: Request, res: Response) => {
  res.status(204).end();
  const event = req.body ?? {};
  const added = (event.changelog?.items ?? []).some((i: { field?: string; fromString?: string; toString?: string }) =>
    i.field === "labels" && (i.toString ?? "").split(" ").includes(LABEL) && !(i.fromString ?? "").split(" ").includes(LABEL));
  if (!added || !event.issue?.key) return;
  const invocation = invocationOf(req);
  const found = await getIssue(invocation, event.issue.key);
  if (!found) return;
  const item = resolve(invocation, found);
  if (!namesRepo(item.description))  // never guess a repo: say what's missing instead
    return comment(invocation, item.key, [
      `Loop Runner saw the ${LABEL} label but this work item doesn't say which repo to fix.`,
      "Set the project's repo in Project settings > Loop Runner, or add lines like \"Repo: https://github.com/owner/name\" and \"Check: npm test\" to the description, then add the label again.",
    ]);
  console.log(`Label added on ${item.key}:`, JSON.stringify(runs.start(invocation, item)).slice(0, 200));
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Loop Runner for Jira listening on ${port}`));
