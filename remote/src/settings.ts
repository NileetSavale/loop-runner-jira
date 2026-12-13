// Each project's default repo and check, set on its Loop Runner settings page, so its work items need no Repo: line.
// A work item's own Repo:/Check: lines still win. Kept with the server's other state, per site and project.
import { readJson, STATE_DIR, writeJson } from "./store.js";
import type { WorkItem } from "./runs.js";

export type ProjectSettings = { repoUrl: string; check: string; pipeline?: string; updatedBy: string; updatedAt: string };

const GITHUB_REPO = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/;

export class Settings {
  private all: Record<string, ProjectSettings>;

  constructor(private file: string | null = `${STATE_DIR}/settings.json`) {
    this.all = file ? readJson<Record<string, ProjectSettings>>(file, {}) : {};
  }

  private key(installationId: string, projectKey: string) { return `${installationId}:${projectKey}`; }

  get(installationId: string, projectKey: string): ProjectSettings | undefined {
    return this.all[this.key(installationId, projectKey)];
  }

  // Saves the project's defaults, or says what's wrong with them. An empty repo clears them.
  // pipeline: one of Loop Runner's pipelines (the caller checks it exists), or empty for Loop Runner's default
  set(installationId: string, projectKey: string, repoUrl: string, check: string, by: string, pipeline = ""): { saved: ProjectSettings | null } | { error: string } {
    const repo = repoUrl.trim().replace(/\.git$/, "").replace(/\/$/, "");
    if (!repo) {
      delete this.all[this.key(installationId, projectKey)];
      if (this.file) writeJson(this.file, this.all);
      return { saved: null };
    }
    if (!GITHUB_REPO.test(repo)) return { error: "Use a GitHub repo URL like https://github.com/owner/name" };
    const cmd = check.trim();
    if (!cmd || cmd.length > 200) return { error: "Give the check: a command that fails now and passes when the work is done, e.g. npm test" };
    const saved = { repoUrl: repo, check: cmd, ...(pipeline ? { pipeline } : {}), updatedBy: by, updatedAt: new Date().toISOString() };
    this.all[this.key(installationId, projectKey)] = saved;
    if (this.file) writeJson(this.file, this.all);
    return { saved };
  }
}

// The work item with its project's defaults filled in where its description names no repo or check. The lines are
// added only to the copy the run reads; the work item itself isn't changed.
export function withDefaults(item: WorkItem, project?: ProjectSettings): WorkItem {
  if (!project) return item;
  if (project.pipeline) item = { ...item, pipeline: item.pipeline ?? project.pipeline };
  const has = (name: string) => new RegExp(`^\\s*${name}:\\s*\\S`, "im").test(item.description);
  const extra = [has("Repo") ? "" : `Repo: ${project.repoUrl}`, has("Check") ? "" : `Check: ${project.check}`].filter(Boolean);
  return extra.length ? { ...item, description: `${item.description}\n\n${extra.join("\n")}` } : item;
}
