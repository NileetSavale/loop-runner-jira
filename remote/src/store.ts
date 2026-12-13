// State that has to outlive a restart (runs in progress, Jira's agent tasks) kept as JSON files next to the server.
// Each write goes to a temporary file first and is renamed into place, so a crash mid-write never leaves half a file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ListTasksResponse, Task } from "@a2a-js/sdk";
import type { TaskStore } from "@a2a-js/sdk/server";

export const STATE_DIR = process.env.STATE_DIR ?? "./state";

export function readJson<T>(file: string, fallback: T): T {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
  } catch (e) {
    console.warn(`Couldn't read ${file}, starting empty:`, (e as Error).message);
    return fallback;
  }
}

export function writeJson(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });  // holds short-lived Jira tokens: owner only
  renameSync(tmp, file);
}

// Jira's agent tasks, so its GetTask polls still find them after a restart. The call context (tenant, user) isn't
// used to scope them: task ids are random and only Jira, through a verified invocation token, can ask.
export class FileTaskStore implements TaskStore {
  private tasks: Map<string, Task>;

  constructor(private file = `${STATE_DIR}/tasks.json`) {
    this.tasks = new Map(Object.entries(readJson<Record<string, Task>>(file, {})));
  }

  async save(task: Task) {
    this.tasks.set(task.id, task);
    writeJson(this.file, Object.fromEntries(this.tasks));
  }

  async load(taskId: string) {
    return this.tasks.get(taskId);
  }

  // Jira doesn't list an agent's tasks; listing every site's tasks to whoever asks would leak them, so it's empty
  async list(): Promise<ListTasksResponse> {
    return { tasks: [], nextPageToken: "", pageSize: 0, totalSize: 0 };
  }

  // The tasks following a given run (their metadata.runKey), newest last
  forRun(runKey: string) {
    return [...this.tasks.values()].filter((t) => t.metadata?.runKey === runKey);
  }
}
