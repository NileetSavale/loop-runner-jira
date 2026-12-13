// The Loop Runner server on the same machine (backend/ in the loop_runner repo). It runs the attempts; this file only
// starts a session and reads what happened.
const BASE = process.env.LOOP_RUNNER_URL ?? "http://127.0.0.1:8000";

export type Iteration = { iteration_number: number; status: string; verify_output: string; cost_usd: number };
export type Session = { id: string; status: string; total_cost_usd: number; iterations: Iteration[] };
export type LoopEvent = { id: number; kind: string; [k: string]: unknown };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { detail?: string } | null;
    throw new Error(body?.detail ?? `Loop Runner answered ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export function startSession(input: {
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
  });
}

export const getSession = (id: string) => call<Session>(`/sessions/${id}`);
export const getEvents = (id: string) => call<LoopEvent[]>(`/sessions/${id}/events`);
export const stopSession = (id: string) => call(`/sessions/${id}/stop`, { method: "POST" });

export type Pipeline = { name: string; description?: string; error?: string };
export const listPipelines = () => call<Pipeline[]>("/pipelines");

// The fix so far, as a diff against where the session started
export const getDiff = async (id: string) => {
  const res = await fetch(`${BASE}/sessions/${id}/diff`);
  return res.ok ? res.text() : "";
};
// A person's answer to the approve step the session waits on
export const answerApproval = (id: string, step: string, accept: boolean, note: string) =>
  call(`/sessions/${id}/approval`, { method: "POST", body: JSON.stringify({ step, accept, note: note.slice(0, 2000) }) });
