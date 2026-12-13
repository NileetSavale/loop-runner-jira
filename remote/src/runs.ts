// One Loop Runner run per work item, however it was started: the issue panel's button, the loop-runner label, or
// assigning the Rovo agent. Each run is followed here; what a person would want to know is posted on the work item as
// a comment and kept for the panel to show.
import type { Invocation } from "./fit.js";
import { comment } from "./jira.js";
import { getEvents, getSession, type LoopEvent, startSession, stopSession } from "./loop-runner.js";

const POLL_MS = 10_000;
export const config = {
  repoUrl: process.env.DEMO_REPO_URL ?? "",
  branch: process.env.DEMO_BRANCH || undefined,
  verifyCommand: process.env.VERIFY_COMMAND ?? "npm test",
  model: process.env.LOOP_RUNNER_MODEL ?? "claude-sonnet-4-6",
  maxIterations: Number(process.env.MAX_ATTEMPTS ?? 4),
  maxCostUsd: Number(process.env.MAX_COST_PER_RUN_USD ?? 3),
  runsPerSitePerDay: Number(process.env.RUNS_PER_SITE_PER_DAY ?? 10),
};

// context: what people wrote about it (comments, linked work items, pages); history: Loop Runner's last run on it;
// sources: where both came from
export type WorkItem = { key: string; summary: string; description: string; context?: string; history?: string; sources?: string[] };
export type RunStatus = "running" | "passed" | "failed" | "stopped";
export type Run = {
  issueKey: string; repoUrl: string; verifyCommand: string; status: RunStatus; sessionId?: string;
  lines: string[];  // what was posted on the work item, oldest first
  sources: string[];  // the context it read, for the panel
  latest: string; prUrl?: string; startedAt: string;
};
export type RunListener = (run: Run) => void;

// A description may name its own repo and check, one per line: "Repo: https://github.com/o/r" and "Check: npm test"
export function target(description: string) {
  const line = (name: string) => description.match(new RegExp(`^\\s*${name}:\\s*(\\S.*)$`, "im"))?.[1]?.trim();
  // Jira often turns a pasted URL into a smart link, so the line holds link markup around it: keep only the repo URL
  const repo = line("Repo")?.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+/)?.[0]?.replace(/\.git$/, "");
  return { repoUrl: repo ?? config.repoUrl, verifyCommand: line("Check") ?? config.verifyCommand };
}

// The task the fixer gets: the work item as written, then what the team already knows about it
// Two separate sections: what people wrote is the problem; the last run is a lead to check, not a fact, since the
// code may have changed since and a reviewer can be wrong
export function specFor(item: WorkItem) {
  let spec = `${item.summary}\n\n${item.description}`;
  if (item.context) spec += `\n\n## Context from Jira\n${item.context}`;
  if (item.history) spec += "\n\n## The last Loop Runner run on this work item\nWhat it tried and why it stopped. The code "
    + `may have changed since; treat this as a lead to check, not a fact.\n${item.history}`;
  return spec;
}

const short = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n)}…` : s);

// What a person reads on the work item for each event; null for events that aren't worth a comment
export function describe(e: LoopEvent): string[] | null {
  if (e.kind === "attempt_checked") {
    const failing = (e.failing as string[] | undefined) ?? [];
    const broken = (e.broken as string[] | undefined) ?? [];
    if (!failing.length && !broken.length) return [`Attempt ${e.iteration}: the check passes.`];
    return [
      `Attempt ${e.iteration} didn't pass.`,
      failing.length ? `Still failing: ${short(failing.join(", "))}` : "",
      broken.length ? `Broke tests that passed before: ${short(broken.join(", "))}` : "",
    ];
  }
  if (e.kind === "cascade" && e.step === "reviewed")
    return e.accept ? ["The reviewer accepted the fix."] : ["The reviewer turned the fix down:", short(String(e.why ?? ""), 600)];
  if (e.kind === "cascade" && e.reason) return [`Moving to ${e.model}: ${e.reason}.`];
  if (e.kind === "failed") return [`Stopped: ${short(String(e.reason ?? ""), 600)}`];
  if (e.kind === "pull_request")
    return e.url ? [`Pull request: [${e.url}](${e.url})`] : [`No pull request: ${e.note ?? "unknown reason"}`];
  return null;
}

export class Runs {
  private runs = new Map<string, Run>();            // installation id + issue key -> its latest run
  private starts = new Map<string, number[]>();     // installation id -> start times in the last day

  private id(invocation: Invocation, issueKey: string) { return `${invocation.installationId}:${issueKey}`; }

  get(invocation: Invocation, issueKey: string) { return this.runs.get(this.id(invocation, issueKey)); }

  // Starts a run, or says why not. The run itself goes on in the background.
  start(invocation: Invocation, item: WorkItem, listener?: RunListener): { run: Run } | { refused: string } {
    const existing = this.get(invocation, item.key);
    if (existing?.status === "running") return { refused: `Already working on ${item.key}.` };
    const { repoUrl, verifyCommand } = target(item.description);
    if (!repoUrl) return { refused: "No repository: add a line \"Repo: https://github.com/owner/name\" to the description." };
    const dayAgo = Date.now() - 86_400_000;
    const recent = (this.starts.get(invocation.installationId) ?? []).filter((t) => t > dayAgo);
    if (recent.length >= config.runsPerSitePerDay)
      return { refused: `This site has used its ${config.runsPerSitePerDay} runs for today. Try again tomorrow.` };
    this.starts.set(invocation.installationId, [...recent, Date.now()]);

    const run: Run = {
      issueKey: item.key, repoUrl, verifyCommand, status: "running", lines: [], sources: item.sources ?? [], startedAt: new Date().toISOString(),
      latest: `Working on ${item.key} in ${repoUrl}. Done means \`${verifyCommand}\` passes.`,
    };
    this.runs.set(this.id(invocation, item.key), run);
    void this.follow(invocation, item, run, listener ?? (() => {}));
    return { run };
  }

  async stop(invocation: Invocation, issueKey: string) {
    const run = this.get(invocation, issueKey);
    if (run?.sessionId && run.status === "running") await stopSession(run.sessionId).catch(() => {});
  }

  private async follow(invocation: Invocation, item: WorkItem, run: Run, listener: RunListener) {
    const say = async (lines: string[]) => {
      const kept = lines.filter(Boolean);
      run.lines.push(...kept);
      run.latest = kept.join(" ");
      listener(run);
      await comment(invocation, item.key, kept);
    };
    const end = async (status: RunStatus, lines: string[]) => { run.status = status; await say(lines); };

    try {
      ({ id: run.sessionId } = await startSession({
        name: `${item.key}: ${item.summary}`.slice(0, 120), repoUrl: run.repoUrl, branch: config.branch,
        verifyCommand: run.verifyCommand, title: item.summary, spec: specFor(item),
        model: config.model, maxIterations: config.maxIterations, maxCostUsd: config.maxCostUsd,
      }));
    } catch (e) {
      return end("failed", [`Couldn't start: ${(e as Error).message}`]);
    }
    await say([
      `Loop Runner started on ${run.repoUrl}.`,
      item.sources?.length ? `Read: ${item.sources.join(", ")}.` : "No comments or linked work items to read.",
      `Done means \`${run.verifyCommand}\` passes. Up to ${config.maxIterations} attempts.`,
    ]);

    let seen = 0;
    const report = async () => {
      const fresh = (await getEvents(run.sessionId!)).filter((e) => e.id > seen);
      for (const e of fresh) {
        seen = e.id;
        if (e.kind === "pull_request" && e.url) run.prUrl = String(e.url);
        const lines = describe(e);
        if (lines) await say(lines);
      }
      return fresh.length;
    };
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      try {
        await report();
        const session = await getSession(run.sessionId);
        if (session.status === "running") continue;
        // A passed session still has its review and pull request to come: read until nothing new arrives
        for (let quiet = 0; quiet < 2; ) {
          await new Promise((r) => setTimeout(r, POLL_MS / 2));
          quiet = (await report()) ? 0 : quiet + 1;
        }
        // A reviewer who turns the fix down sends the session back to work with the next model
        const settled = await getSession(run.sessionId);
        if (settled.status === "running") continue;
        Object.assign(session, settled);
        const attempts = session.iterations.length;
        const usd = session.total_cost_usd;
        const cost = `$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;
        const tries = `${attempts} attempt${attempts === 1 ? "" : "s"}`;
        if (session.status === "passed")
          return end("passed", [`Fixed in ${tries} (${cost}).`]);  // the pull request has its own comment already
        if (session.status === "stopped") return end("stopped", ["Stopped."]);
        const last = session.iterations.at(-1);
        if (!attempts) return end("failed", ["No attempts were made (the reason is above)."]);
        return end("failed", [
          `Gave up after ${tries} (${cost}). Last: ${run.latest}`,
          last ? `Check output (end): ${short(last.verify_output.slice(-800), 800)}` : "",
        ]);
      } catch (e) {
        console.warn(`Following ${run.sessionId}:`, (e as Error).message);  // Loop Runner restarting: try again next poll
      }
    }
  }
}
