// One Loop Runner run per work item, however it was started: the issue panel's button, the loop-runner label, or
// assigning the Rovo agent. Each run is followed here; what a person would want to know is posted on the work item as
// a comment and kept for the panel to show.
import type { Invocation } from "./fit.js";
import { readJson, STATE_DIR, writeJson } from "./store.js";
import { comment, canEdit } from "./jira.js";
import { answerApproval, getDiff, getEvents, getSession, type LoopEvent, startSession, stopSession } from "./loop-runner.js";

const MISSING_POLLS = 12;  // two minutes: longer than Loop Runner takes to restart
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
export type WorkItem = { key: string; projectKey?: string; pipeline?: string; summary: string; description: string; context?: string; history?: string; sources?: string[] };
export type RunStatus = "running" | "passed" | "failed" | "stopped";
// One thing a person would want to see on the run's timeline. ok: true went well, false went badly, undefined neutral.
export type Step = { kind: "read" | "attempt" | "review" | "handover" | "approval" | "pr" | "outcome"; title: string; detail?: string; ok?: boolean; url?: string };
export type Run = {
  issueKey: string; repoUrl: string; verifyCommand: string; status: RunStatus; sessionId?: string;
  lines: string[];  // what was posted on the work item, oldest first
  steps: Step[];  // the same run as a timeline, for the panel and Jira's agent view
  sources: string[];  // the context it read, for the panel
  latest: string; prUrl?: string; startedAt: string;
  // How far it has followed Loop Runner, so a restarted server picks up without repeating comments
  progress?: { seen: number; attempts: number; model: string };
  // Set while Loop Runner waits for a person to approve the fix: the step it waits on and the fix to look at
  awaiting?: { step: string; diff: string };
};
export type RunListener = (key: string, run: Run) => void;
type Saved = { runs: [string, { run: Run; invocation: Invocation; item: WorkItem }][]; starts: [string, number[]][] };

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
  if (e.kind === "cascade" && e.step_kind === "approve" && e.waiting)
    return ["The fix passed and is waiting for approval. Approve or turn it down in the Loop Runner panel or the agent chat."];
  if (e.kind === "cascade" && e.step === "approved")
    return e.accept ? ["Approved."] : ["Turned down:", short(String(e.why ?? "no reason given"), 600)];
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

// "claude-haiku-5-5" -> "Haiku 5.5"; anything else as it is
export function modelName(model: string) {
  const m = model.match(/^claude-(haiku|sonnet|opus|fable)-(\d+)-(\d+)/);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : model;
}

// The timeline step for an event, or null. model: who is fixing at the time (for handovers it's the new model).
export function stepFor(e: LoopEvent): Step | null {
  if (e.kind === "cascade" && e.step_kind === "approve" && e.waiting)
    return { kind: "approval", title: "Waiting for your approval",
             detail: `The fix passed. Changed: ${((e.files as string[] | undefined) ?? []).join(", ") || "see the diff"}. Approve it to open the pull request, or turn it down and say why.` };
  if (e.kind === "cascade" && e.step === "approved")
    return { kind: "approval", ok: !!e.accept, title: e.accept ? "Approved" : "Turned down by a person",
             detail: e.why ? String(e.why) : undefined };
  if (e.kind === "cascade" && e.step === "reviewed")
    return { kind: "review", ok: !!e.accept, title: e.accept ? "Reviewer accepted the fix" : "Reviewer turned the fix down",
             detail: short(String(e.why ?? ""), 600) };
  if (e.kind === "cascade" && e.reason)
    return { kind: "handover", title: `Handed to ${modelName(String(e.model))}`, detail: `Because ${e.reason}.` };
  if (e.kind === "failed") return { kind: "outcome", ok: false, title: "Stopped", detail: short(String(e.reason ?? ""), 600) };
  if (e.kind === "pull_request")
    return e.url ? { kind: "pr", ok: true, title: "Opened a pull request", url: String(e.url) }
                 : { kind: "pr", ok: false, title: "No pull request", detail: String(e.note ?? "unknown reason") };
  return null;
}

// An attempt that has finished, as a step: what failed comes from the check's attempt_checked event when there is one
export function attemptStep(n: number, model: string, passed: boolean, checked?: LoopEvent, verifyOutput = ""): Step {
  const failing = (checked?.failing as string[] | undefined) ?? [];
  const broken = (checked?.broken as string[] | undefined) ?? [];
  const detail = passed ? undefined
    : [failing.length ? `Still failing: ${short(failing.join(", "))}` : "", broken.length ? `Broke: ${short(broken.join(", "))}` : ""]
        .filter(Boolean).join(". ") || short(verifyOutput.trim().split("\n").slice(-3).join(" "), 300) || undefined;
  return { kind: "attempt", ok: passed, title: `Attempt ${n}${model ? ` (${modelName(model)})` : ""} ${passed ? "passed the check" : "didn't pass"}`, detail };
}

// The timeline as Jira's agent view shows it (markdown)
export function stepsMarkdown(steps: Step[]) {
  const mark = (ok?: boolean) => (ok === true ? "✅" : ok === false ? "❌" : "➡️");
  // A link goes on its own line: Jira turns a URL into a card, which looks broken inside brackets
  // No bold: Jira's session list previews the first line as raw text, so ** would show
  return steps.map((s) => `${mark(s.ok)} ${s.title}${s.detail ? `\n   ${s.detail}` : ""}${s.url ? `\n   ${s.url}` : ""}`).join("\n");
}

export class Runs {
  // installation id + issue key -> its latest run, with what's needed to keep following it after a restart
  private runs = new Map<string, { run: Run; invocation: Invocation; item: WorkItem }>();
  private starts = new Map<string, number[]>();     // installation id -> start times in the last day
  private listeners: RunListener[] = [];

  // Loads what the last server left; runs it was still following are picked up again
  constructor(private file: string | null = `${STATE_DIR}/runs.json`) {
    if (!file) return;
    const saved = readJson<Saved>(file, { runs: [], starts: [] });
    this.runs = new Map(saved.runs);
    this.starts = new Map(saved.starts);
    for (const { run, invocation, item } of this.runs.values()) {
      if (run.status !== "running") continue;
      if (run.sessionId) void this.follow(invocation, item, run, true);
      else run.status = "failed";  // stopped before Loop Runner had even started it
    }
  }

  // Called with every change to any run (Jira's agent tasks follow their run this way)
  onChange(listener: RunListener) { this.listeners.push(listener); }

  // Who may answer an approval: tests swap it for one that needs no Jira
  mayEdit: (invocation: Invocation, issueKey: string) => Promise<"yes" | "no" | "unknown"> = canEdit;

  key(invocation: Invocation, issueKey: string) { return `${invocation.installationId}:${issueKey}`; }

  get(invocation: Invocation, issueKey: string) { return this.runs.get(this.key(invocation, issueKey))?.run; }

  private changed(run: Run) {
    const key = [...this.runs].find(([, r]) => r.run === run)?.[0];
    if (this.file) writeJson(this.file, { runs: [...this.runs], starts: [...this.starts] } satisfies Saved);
    if (key) for (const l of this.listeners) l(key, run);
  }

  // Starts a run, or says why not. The run itself goes on in the background.
  start(invocation: Invocation, item: WorkItem): { run: Run; key: string } | { refused: string } {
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
      issueKey: item.key, repoUrl, verifyCommand, status: "running", lines: [], steps: [], sources: item.sources ?? [], startedAt: new Date().toISOString(),
      latest: `Working on ${item.key} in ${repoUrl}. Done means \`${verifyCommand}\` passes.`,
    };
    const key = this.key(invocation, item.key);
    this.runs.set(key, { run, invocation, item });
    this.changed(run);
    void this.follow(invocation, item, run);
    return { run, key };
  }

  async stop(invocation: Invocation, issueKey: string) { await this.stopKey(this.key(invocation, issueKey)); }

  // A person's answer to the approval the run waits on; the run carries on (or stops) when Loop Runner reads it
  async answer(key: string, accept: boolean, note: string, by: Invocation): Promise<string | null> {
    const entry = this.runs.get(key);
    const run = entry?.run;
    if (!entry || !run?.awaiting || !run.sessionId) return "Nothing is waiting for approval.";
    const allowed = await this.mayEdit(by, run.issueKey);
    if (allowed === "no") return "Only someone who can edit this work item can approve or turn down its fix.";
    if (allowed === "unknown")
      return "Couldn't check that you can edit this work item. Approve in the Loop Runner panel; if it says this again, a Jira admin needs to update Loop Runner (Apps > Manage apps) to approve its latest permissions.";
    try {
      await answerApproval(entry.invocation.installationId, run.sessionId, run.awaiting.step, accept, note);
    } catch (e) {
      return (e as Error).message;
    }
    run.awaiting = undefined;
    this.changed(run);
    return null;
  }

  async stopKey(key: string) {
    const run = this.runs.get(key)?.run;
    // A run waiting for approval ends here and now, with no pull request: Loop Runner may already count its fix passed,
    // or may have lost the run in a restart and never answer
    if (run?.status === "running" && run.awaiting) {
      run.awaiting = undefined;
      run.status = "stopped";
      run.steps.push({ kind: "outcome", title: "Stopped", detail: "Stopped while waiting for approval; no pull request." });
      this.changed(run);
    }
    const site = this.runs.get(key)?.invocation.installationId ?? "";
    if (!run?.sessionId || run.status !== "running") return;
    try {
      await stopSession(site, run.sessionId);  // following the run then reads it stopped
    } catch (e) {
      // Loop Runner can't find or stop it (lost in a restart, or no longer this site's): stop it here all the same
      run.status = "stopped";
      run.steps.push({ kind: "outcome", title: "Stopped", detail: `Loop Runner couldn't stop it (${(e as Error).message}); stopped here.` });
      this.changed(run);
    }
  }

  private async follow(invocation: Invocation, item: WorkItem, run: Run, resumed = false) {
    const say = async (lines: string[]) => {
      const kept = lines.filter(Boolean);
      run.lines.push(...kept);
      run.latest = kept.join(" ");
      this.changed(run);
      // After a restart the token Jira forwarded may have expired: the comment fails, the panel still shows it
      await comment(invocation, item.key, kept);
    };
    const step = (st: Step) => { run.steps.push(st); this.changed(run); };
    const end = async (status: RunStatus, lines: string[], outcome?: Step) => {
      run.status = status;
      if (outcome) run.steps.push(outcome);
      await say(lines);
    };

    if (!resumed) try {
      ({ id: run.sessionId } = await startSession(invocation.installationId, {
        name: `${item.key}: ${item.summary}`.slice(0, 120), repoUrl: run.repoUrl, branch: config.branch,
        verifyCommand: run.verifyCommand, title: item.summary, spec: specFor(item),
        model: config.model, maxIterations: config.maxIterations, maxCostUsd: config.maxCostUsd, pipeline: item.pipeline,
      }));
    } catch (e) {
      const why = `Couldn't start: ${(e as Error).message}`;
      return end("failed", [why], { kind: "outcome", ok: false, title: "Couldn't start", detail: (e as Error).message });
    }
    if (!resumed) {
      step({ kind: "read", title: "Read the work item",
             detail: item.sources?.length ? `Also read: ${item.sources.join(", ")}` : "No comments or linked work items" });
      await say([
      `Loop Runner started on ${run.repoUrl}${item.pipeline ? ` with the ${item.pipeline} pipeline` : ""}.`,
      item.sources?.length ? `Read: ${item.sources.join(", ")}.` : "No comments or linked work items to read.",
      `Done means \`${run.verifyCommand}\` passes. Up to ${config.maxIterations} attempts.`,
      ]);
    }

    // Where following left off: from the start, or where the last server stopped
    const progress = (run.progress ??= { seen: 0, attempts: 0, model: "" });
    const checked = new Map<number, LoopEvent>();  // iteration -> its attempt_checked event
    const report = async () => {
      const fresh = (await getEvents(invocation.installationId, run.sessionId!)).filter((e) => e.id > progress.seen);
      // Attempts first: an attempt finishes before it's reviewed or handed over
      const iterations = (await getSession(invocation.installationId, run.sessionId!)).iterations.filter((i) => i.status !== "running");
      for (const e of fresh) if (e.kind === "attempt_checked") checked.set(Number(e.iteration), e);
      for (const e of fresh) {
        if (e.kind === "cascade" && e.model && ["cheap", "fix"].includes(String(e.step)) && !e.reason) progress.model ||= String(e.model);
      }
      for (const it of iterations.slice(progress.attempts)) {
        step(attemptStep(++progress.attempts, progress.model, it.status === "passed", checked.get(it.iteration_number), it.verify_output));
      }
      for (const e of fresh) {
        progress.seen = e.id;
        if (e.kind === "pull_request" && e.url) run.prUrl = String(e.url);
        if (e.kind === "cascade" && e.reason && e.model) progress.model = String(e.model);  // later attempts are the new model's
        if (e.kind === "cascade" && e.step_kind === "approve" && e.waiting)
          run.awaiting = { step: String(e.step), diff: short(await getDiff(invocation.installationId, run.sessionId!), 6000) };
        if (e.kind === "cascade" && e.step === "approved") run.awaiting = undefined;
        const st = stepFor(e);
        if (st) step(st);
        const lines = describe(e);
        if (lines) await say(lines);
      }
      return fresh.length;
    };
    let missing = 0;  // polls in a row where Loop Runner has no such session
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (run.status !== "running") return;  // stopped here (while waiting for approval)
      if (missing >= MISSING_POLLS)
        return end("failed", ["Lost track of this run: Loop Runner no longer has it. Try again."],
                   { kind: "outcome", ok: false, title: "Lost track of the run", detail: "Loop Runner no longer has this session" });
      try {
        await report();
        if (run.awaiting) continue;  // waiting for a person: the session may read passed already, it isn't over
        const session = await getSession(invocation.installationId, run.sessionId!);
        if (session.status === "running") continue;
        // A passed session still has its review and pull request to come: read until nothing new arrives
        for (let quiet = 0; quiet < 2; ) {
          await new Promise((r) => setTimeout(r, POLL_MS / 2));
          quiet = (await report()) ? 0 : quiet + 1;
          if (run.awaiting) break;
        }
        if (run.awaiting) continue;
        // A reviewer who turns the fix down sends the session back to work with the next model
        const settled = await getSession(invocation.installationId, run.sessionId!);
        if (settled.status === "running") continue;
        Object.assign(session, settled);
        const attempts = session.iterations.length;
        const usd = session.total_cost_usd;
        const cost = `$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;
        const tries = `${attempts} attempt${attempts === 1 ? "" : "s"}`;
        if (session.status === "passed")
          return end("passed", [`Fixed in ${tries} (${cost}).`],  // the pull request has its own comment already
                     { kind: "outcome", ok: true, title: `Fixed in ${tries}`, detail: `Cost ${cost}` });
        if (session.status === "stopped") return end("stopped", ["Stopped."], { kind: "outcome", title: "Stopped" });
        const last = session.iterations.at(-1);
        if (!attempts) return end("failed", ["No attempts were made (the reason is above)."]);
        return end("failed", [
          `Gave up after ${tries} (${cost}). Last: ${run.latest}`,
          last ? `Check output (end): ${short(last.verify_output.slice(-800), 800)}` : "",
        ], { kind: "outcome", ok: false, title: `Gave up after ${tries}`, detail: `Cost ${cost}` });
      } catch (e) {
        console.warn(`Following ${run.sessionId}:`, (e as Error).message);  // Loop Runner restarting: try again next poll
        missing = /not found/i.test((e as Error).message) ? missing + 1 : 0;
      }
    }
  }
}
