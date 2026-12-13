// Assigning a work item to the Rovo agent (or @mentioning it) starts a run. Jira gets the task back at once (a run
// takes minutes, Jira waits 55 s), then polls GetTask; the run's progress goes to the task store for those polls.
import { type Message, Role, type Task, TaskState } from "@a2a-js/sdk";
import { AgentEvent, type AgentExecutor } from "@a2a-js/sdk/server";
import type { ForgeUser } from "./fit.js";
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
  constructor(private store: FileTaskStore, private runs: Runs) {
    runs.onChange((key, run) => {
      for (const t of store.forRun(key)) {
        if (t.status?.state !== TaskState.TASK_STATE_WORKING) continue;
        // Jira's agent view shows the status message: the whole timeline so far, not just the latest line
        const status = { state: STATES[run.status], message: message(t.id, t.contextId, stepsMarkdown(run.steps) || run.latest),
                         timestamp: new Date().toISOString() };
        store.save({ ...t, status }).catch((e) => console.warn(e));
      }
    });
  }

  async execute(requestContext: Parameters<AgentExecutor["execute"]>[0], eventBus: Parameters<AgentExecutor["execute"]>[1]) {
    const { taskId, contextId, userMessage, context } = requestContext;
    const invocation = (context.user as ForgeUser).invocation;
    const task = (state: TaskState, text: string, runKey?: string): Task => ({
      id: taskId, contextId, artifacts: [], history: [userMessage], metadata: runKey ? { runKey } : {},
      status: { state, message: message(taskId, contextId, text), timestamp: new Date().toISOString() },
    });

    const sent = workItemFrom(userMessage);
    // The work item as Jira has it (the message may carry only its key); what was sent if it can't be read
    const item = sent && ((await getIssue(invocation, sent.key)) ?? sent);
    if (!item) {
      eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_REJECTED,
        "Assign me a work item: I fix the code it describes, and need its key to report back.")));
      return;
    }
    const started = this.runs.start(invocation, item);
    if ("refused" in started) {
      eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_REJECTED, started.refused)));
      return;
    }
    eventBus.publish(AgentEvent.task(task(TaskState.TASK_STATE_WORKING, started.run.latest, started.key)));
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
