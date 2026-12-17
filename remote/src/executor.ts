// Assigning a work item to the Rovo agent (or @mentioning it) starts a run. Jira gets the task back at once (a run
// takes minutes, Jira waits 55 s), then polls GetTask; the run's progress goes to the task store for those polls.
import { type Message, Role, type Task, TaskState } from "@a2a-js/sdk";
import { AgentEvent, type AgentExecutor } from "@a2a-js/sdk/server";
import type { ForgeUser, Invocation } from "./fit.js";
import { DEMO_BUGS, demoItem, namesRepo } from "./demo.js";
import { getIssue } from "./jira.js";
import type { FileTaskStore } from "./store.js";
import { type Runs, stepsMarkdown, type WorkItem } from "./runs.js";

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

// The assignment arrives as a text part (Jira's prompt) and a data part with the work item. Field names are read
// loosely because the shape isn't pinned down in the docs; the raw part is logged the first time to check.
let loggedShape = false;
export function workItemFrom(message: Message): WorkItem | undefined {
  let text = "";
  let data: Record<string, unknown> = {};
  for (const part of message.parts) {
    const c = record(record(part).content);
    if (c.$case === "text") text += `${c.value}\n`;
    if (c.$case === "data") data = record(c.value);
  }
  if (!loggedShape) { loggedShape = true; console.log("First assignment data part:", JSON.stringify(data).slice(0, 2000)); }
  const ctx = record(data.invocationContext ?? data);
  const item = record(ctx.workItem ?? ctx.issue ?? ctx);
  const fields = record(item.fields);
  // "Start work" on a work item sends only where the user is: {browsingContext: {url: ".../browse/KEY-1"}}
  const browsing = String(record(data.browsingContext).url ?? "").match(/\/browse\/([A-Z][A-Z0-9_]*-\d+)/)?.[1];
  const key = String(item.key ?? browsing ?? item.id ?? "");
  if (!key) return undefined;
  return {
    key,
    summary: String(item.summary ?? fields.summary ?? text.split("\n")[0] ?? key),
    description: String(item.description ?? fields.description ?? text).trim(),
  };
}

// All the text the user sent (their reply, when answering a question)
export function textOf(message: Message) {
  return message.parts.map((p) => record(record(p).content)).filter((c) => c.$case === "text").map((c) => String(c.value)).join("\n");
}

const BUG_WORDS: [RegExp, string][] = [
  [/quantit/i, "quantity"], [/coupon|discount/i, "coupon"], [/shipping|\$50/i, "shipping"],
  [/receipt|format|cents/i, "format"], [/tax|refund|round/i, "tax"],
];

// What a reply to "which repo?" asks for: a demo bug, a repo of its own, or (null) nothing understood
export function parseReply(text: string): { kind: "demo"; bug: string } | { kind: "repo"; repoUrl: string; check: string } | null {
  const repo = text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+/)?.[0]?.replace(/\.git$/, "");
  if (repo) return { kind: "repo", repoUrl: repo, check: text.match(/^\s*Check:\s*(\S.*)$/im)?.[1]?.trim() ?? "npm test" };
  if (!/\bdemo\b/i.test(text) && !BUG_WORDS.some(([w]) => w.test(text))) return null;
  return { kind: "demo", bug: BUG_WORDS.find(([w]) => w.test(text))?.[1] ?? "coupon" };
}

const BUGS = DEMO_BUGS.map((b) => `- ${b.key}: ${b.title}`).join("\n");
const ASK = "This work item doesn't say which repo to fix, and its project has no default (Project settings > Loop Runner), so I haven't started.\n\n"
  + "Reply with the repo and the check that should pass, for example:\n"
  + "`Repo: https://github.com/owner/name`\n`Check: npm test`\n\n"
  + `Or reply **demo** and a bug name to try me on our demo shop:\n${BUGS}`;
const ASK_AGAIN = `I didn't catch that. ${ASK}`;
const ASK_DELAY_MS = 1500;

// "approve" / "yes" / "lgtm", or "reject"/"no" with the reason after it
export function parseApproval(text: string): { accept: boolean; note: string } | null {
  const t = text.trim();
  if (/^(approve[ds]?|yes|y|ok(ay)?|lgtm|ship it|go ahead)\b/i.test(t)) return { accept: true, note: "" };
  const no = t.match(/^(reject(ed)?|no|n|turn(ed)? (it )?down|don'?t)\b[\s:,.-]*(.*)$/is);
  return no ? { accept: false, note: no[5].trim() } : null;
}

// What the agent asks while a fix waits for approval, with the fix to look at
export function approvalAsk(diff: string) {
  return "**The fix passed and the reviewer accepted it. It's waiting for a person to approve it.**\n"
    + "Approve or turn it down in the **Loop Runner panel** on the work item, where Loop Runner checks you can edit it. "
    + "Turn it down with a reason and Loop Runner tries again with it."
    + (diff ? `\n\n\`\`\`diff\n${diff}\n\`\`\`` : "");
}

function message(taskId: string, contextId: string, text: string): Message {
  return {
    role: Role.ROLE_AGENT, messageId: crypto.randomUUID(), taskId, contextId, metadata: {}, extensions: [],
    referenceTaskIds: [], parts: [{ content: { $case: "text", value: text }, filename: "", mediaType: "text/markdown", metadata: {} }],
  };
}

const STATES = {
  running: TaskState.TASK_STATE_WORKING, passed: TaskState.TASK_STATE_COMPLETED,
  failed: TaskState.TASK_STATE_FAILED, stopped: TaskState.TASK_STATE_CANCELED,
};

export class LoopRunnerExecutor implements AgentExecutor {
  // Each task follows its run (metadata.runKey); both are saved, so this keeps working after a restart
  // resolve: fills in the work item's project defaults (repo, check)
  constructor(private store: FileTaskStore, private runs: Runs, private resolve: (invocation: Invocation, item: WorkItem) => WorkItem) {
    runs.onChange((key, run) => {
      for (const t of store.forRun(key)) {
        const state = t.status?.state;
        if (state !== TaskState.TASK_STATE_WORKING && state !== TaskState.TASK_STATE_INPUT_REQUIRED) continue;
        // Jira's agent view shows the status message: the whole timeline so far, not just the latest line.
        // While Loop Runner waits for approval the task needs input: the fix to look at, and how to answer.
        const timeline = stepsMarkdown(run.steps) || run.latest;
        const waiting = run.status === "running" && run.awaiting;
        const text = waiting ? `${timeline}\n\n${approvalAsk(run.awaiting!.diff)}` : timeline;
        const status = { state: waiting ? TaskState.TASK_STATE_INPUT_REQUIRED : STATES[run.status],
                         message: message(t.id, t.contextId, text), timestamp: new Date().toISOString() };
        store.save({ ...t, status, metadata: { ...t.metadata, awaitingApproval: waiting ? "1" : "" } }).catch((e) => console.warn(e));
      }
    });
  }

  async execute(requestContext: Parameters<AgentExecutor["execute"]>[0], eventBus: Parameters<AgentExecutor["execute"]>[1]) {
    const { taskId, contextId, userMessage, context, task: earlier } = requestContext;
    const invocation = (context.user as ForgeUser).invocation;
    const history = [...(earlier?.history ?? []), userMessage];
    const task = (state: TaskState, text: string, metadata: Record<string, string> = {}): Task => ({
      id: taskId, contextId, artifacts: [], history, metadata,
      status: { state, message: message(taskId, contextId, text), timestamp: new Date().toISOString() },
    });

    // A reply to "approve this fix?": pass it to the run that waits, which carries on
    if (earlier?.status?.state === TaskState.TASK_STATE_INPUT_REQUIRED && earlier.metadata?.awaitingApproval === "1") {
      // Jira sends the agent no token of the person's, so it can't check they may edit the work item: the panel can
      const runKey = String(earlier.metadata.runKey ?? "");
      eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_INPUT_REQUIRED, approvalAsk(""), { runKey, awaitingApproval: "1" })));
      return;
    }
    // A reply to "which repo?": the work item is the one asked about, the reply says what to run
    const asked = earlier?.status?.state === TaskState.TASK_STATE_INPUT_REQUIRED ? earlier.metadata?.awaitingRepo : undefined;
    const key = typeof asked === "string" ? asked : workItemFrom(userMessage)?.key;
    const found = key ? await getIssue(invocation, key) : undefined;
    // The work item as Jira has it; what the message itself carried if it can't be read
    const raw = found ?? (key ? workItemFrom(userMessage) : undefined);
    let item: WorkItem | undefined = raw && this.resolve(invocation, raw);
    if (!item) {
      eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_REJECTED,
        "Assign me a work item: I fix the code it describes, and need its key to report back.")));
      return;
    }
    if (typeof asked === "string") {
      const reply = parseReply(textOf(userMessage));
      if (!reply) {
        eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_INPUT_REQUIRED, ASK_AGAIN, { awaitingRepo: item.key })));
        return;
      }
      item = reply.kind === "demo" ? demoItem(item, reply.bug)
        : { ...item, description: `${item.description}\n\nRepo: ${reply.repoUrl}\nCheck: ${reply.check}` };
    } else if (!namesRepo(item.description)) {
      // Asked for the demo outright (a conversation starter, or "demo …" in chat): run it. The word "demo" has to be
      // there, so a work item's own title can't start the demo by accident.
      const wants = /\bdemo\b/i.test(textOf(userMessage)) ? parseReply(textOf(userMessage)) : null;
      if (wants?.kind === "demo") item = demoItem(item, wants.bug);
    }
    if (item && !namesRepo(item.description)) {
      // Never guess: fixing some other repo would ignore what the work item is about. Rovo fails a first reply that
      // already needs input, so answer "working" and ask a moment later, as a run asks for approval
      const metadata = { awaitingRepo: item.key };
      eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_WORKING, "Reading the work item…", metadata)));
      setTimeout(() => {
        this.store.save(task(TaskState.TASK_STATE_INPUT_REQUIRED, ASK, metadata)).catch((e) => console.warn(e));
      }, ASK_DELAY_MS);
      return;
    }
    const started = this.runs.start(invocation, item!);
    if ("refused" in started) {
      eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_REJECTED, started.refused)));
      return;
    }
    eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_WORKING, started.run.latest, { runKey: started.key })));
  }

  async cancelTask(taskId: string, eventBus: Parameters<AgentExecutor["cancelTask"]>[1]) {
    const runKey = (await this.store.load(taskId))?.metadata?.runKey;
    if (typeof runKey === "string") await this.runs.stopKey(runKey);
    eventBus.publish(AgentEvent.statusUpdate({
      taskId, contextId: "", metadata: {},
      status: { state: TaskState.TASK_STATE_CANCELED, message: undefined, timestamp: new Date().toISOString() },
    }));
  }
}
