// The Loop Runner server on the same machine (backend/ in the loop_runner repo). It runs the attempts; this file only
// starts a session and reads what happened.
const BASE = process.env.LOOP_RUNNER_URL ?? "http://127.0.0.1:8000";

export type Iteration = { iteration_number: number; status: string; verify_output: string; cost_usd: number };
export type Session = { id: string; status: string; total_cost_usd: number; iterations: Iteration[] };
export type LoopEvent = { id: number; kind: string; [k: string]: unknown };

// Loop Runner for Jira's own credential (LOOP_RUNNER_SERVICE_TOKEN on both servers). Each call says which Jira site
// it's for; Loop Runner decides whose it is from the site's link to an account (Connect Jira on the website).
const SERVICE_TOKEN = process.env.LOOP_RUNNER_SERVICE_TOKEN ?? "";

async function call<T>(path: string, init?: RequestInit, site?: string): Promise<T> {
  const auth: Record<string, string> = SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {};
  if (site) auth["x-loop-runner-installation"] = site;
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { "content-type": "application/json", ...auth, ...init?.headers } });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { detail?: string } | null;
    throw new Error(body?.detail ?? `Loop Runner answered ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export function startSession(site: string, input: {
  name: string; repoUrl: string; branch?: string; verifyCommand: string; title: string; spec: string; model: string;
  maxIterations: number; maxCostUsd: number; pipeline?: string;
}) {
  return call<{ id: string }>("/sessions", {
    method: "POST",
    body: JSON.stringify({
      name: input.name, repo_url: input.repoUrl, branch: input.branch, verify_command: input.verifyCommand,
      model: input.model, max_iterations: input.maxIterations, max_cost_usd: input.maxCostUsd,
      cascade: true, open_pr: true, task: { title: input.title, spec: input.spec },
      ...(input.pipeline ? { pipeline: input.pipeline } : {}),  // the project's pipeline; Loop Runner's default otherwise
      // On your own machine: a local copy of the repo and its check run without a container (LOCAL_CLONE=true)
      local_clone: process.env.LOCAL_CLONE === "true",
    }),
  }, site);
}

export const getSession = (site: string, id: string) => call<Session>(`/sessions/${id}`, undefined, site);
export const getEvents = (site: string, id: string) => call<LoopEvent[]>(`/sessions/${id}/events`, undefined, site);
export const stopSession = (site: string, id: string) => call(`/sessions/${id}/stop`, { method: "POST" }, site);

export type Pipeline = { name: string; description?: string; error?: string };
export const listPipelines = (site: string) => call<Pipeline[]>("/pipelines", undefined, site);

// Linking this Jira site to a Loop Runner account, with the code its owner made on the website
export const claimLink = (site: string, code: string, siteUrl: string) =>
  call<{ linked: boolean; user_label: string }>("/integrations/jira/claim", { method: "POST", body: JSON.stringify({ code, installation: site, site: siteUrl }) });
export const linkOf = (site: string) =>
  call<{ linked: boolean; user_label: string }>(`/integrations/jira/link?installation=${encodeURIComponent(site)}`);

// The fix so far, as a diff against where the session started
export const getDiff = async (site: string, id: string) => {
  const headers: Record<string, string> = SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}`, "x-loop-runner-installation": site } : {};
  const res = await fetch(`${BASE}/sessions/${id}/diff`, { headers });
  return res.ok ? res.text() : "";
};
// A person's answer to the approve step the session waits on
export const answerApproval = (site: string, id: string, step: string, accept: boolean, note: string) =>
  call(`/sessions/${id}/approval`, { method: "POST", body: JSON.stringify({ step, accept, note: note.slice(0, 2000) }) }, site);

// A one-use link to the website, where whoever signs in and accepts gets this Jira site (the Connect button in Jira)
export const requestLink = (site: string, siteUrl: string) =>
  call<{ token: string }>("/integrations/jira/request", { method: "POST", body: JSON.stringify({ installation: site, site: siteUrl }) });
