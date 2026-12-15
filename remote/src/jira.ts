// Writes back to the work item as the app, with the system token Forge forwarded on the request.
import type { Invocation } from "./fit.js";

type Inline = { type: "text"; text: string; marks?: { type: string; attrs?: Record<string, string> }[] };

// Comment text is a few lines; a line may hold one link as [label](url). Jira comments are Atlassian Document Format.
function adf(lines: string[]) {
  return {
    type: "doc", version: 1,
    content: lines.filter(Boolean).map((line) => {
      const parts: Inline[] = [];
      const link = line.match(/^(.*)\[([^\]]+)\]\((https?:\/\/[^)]+)\)(.*)$/);
      if (link) {
        if (link[1]) parts.push({ type: "text", text: link[1] });
        parts.push({ type: "text", text: link[2], marks: [{ type: "link", attrs: { href: link[3] } }] });
        if (link[4]) parts.push({ type: "text", text: link[4] });
      } else parts.push({ type: "text", text: line });
      return { type: "paragraph", content: parts };
    }),
  };
}

const MAX_COMMENTS = 8;
const MAX_LINKED = 5;
const MAX_HISTORY_CHARS = 1500;
// Jira's wiki markup for a pasted link ([label|url] or [url|url|smart-link]) back to the plain URL
export const plain = (s: string | null | undefined) => (s ?? "").replace(/\[(?:[^|\]]*\|)?(https?:\/\/[^|\]]+)(?:\|smart-link)?\]/g, "$1");
// A linked work item's own Repo:/Check: lines are about its fix, not this one
const withoutTarget = (s: string) => s.replace(/^\s*(Repo|Check):.*$\n?/gim, "");
const clip = (s: string | null | undefined, n: number) => {
  const t = plain(s).trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

type V2Issue = {
  key: string;
  fields: {
    summary?: string; description?: string | null; status?: { name?: string }; project?: { key?: string };
    parent?: { key: string; fields?: { summary?: string } };
    comment?: { comments?: { body?: string; author?: { displayName?: string; accountType?: string } }[] };
    issuelinks?: { type?: { inward?: string; outward?: string }; inwardIssue?: V2Issue; outwardIssue?: V2Issue }[];
  };
};
type RemoteLink = { object?: { title?: string; url?: string } };

export type WorkItemWithContext = { key: string; projectKey?: string; summary: string; description: string; context: string; history?: string; sources: string[] };

// What the team already knows about the work item, as the fixer should read it, and a short list of where it came
// from for people to see. Loop Runner's own comments are left out: they describe earlier runs, not the problem.
export function contextFrom(issue: V2Issue, linked: V2Issue[], links: RemoteLink[]): { context: string; history?: string; sources: string[] } {
  const parts: string[] = [];
  const sources: string[] = [];
  const parent = issue.fields.parent;
  if (parent) {
    parts.push(`### Parent ${parent.key}: ${parent.fields?.summary ?? ""}`);
    sources.push(`parent ${parent.key}`);
  }
  const all = (issue.fields.comment?.comments ?? []).filter((c) => c.body?.trim());
  const comments = all.filter((c) => c.author?.accountType !== "app").slice(-MAX_COMMENTS);
  if (comments.length) {
    parts.push("### Comments", ...comments.map((c) => `- ${c.author?.displayName ?? "Someone"}: ${clip(c.body, 600)}`));
    sources.push(`${comments.length} comment${comments.length === 1 ? "" : "s"}`);
  }
  for (const link of (issue.fields.issuelinks ?? []).slice(0, MAX_LINKED)) {
    const other = link.outwardIssue ?? link.inwardIssue;
    if (!other) continue;
    const relation = (link.outwardIssue ? link.type?.outward : link.type?.inward) ?? "relates to";
    const full = linked.find((l) => l.key === other.key) ?? other;
    parts.push(`### This work item ${relation} ${other.key} (${full.fields.status?.name ?? "unknown status"}): ${full.fields.summary ?? ""}`,
      clip(withoutTarget(plain(full.fields.description)), 800));
    sources.push(`${other.key} (${relation})`);
  }
  const pages = links.filter((l) => l.object?.url && l.object?.title).slice(0, MAX_LINKED);
  if (pages.length) {
    parts.push("### Linked pages", ...pages.map((p) => `- ${p.object!.title}: ${p.object!.url}`));
    sources.push(...pages.map((p) => `page "${p.object!.title}"`));
  }
  // Kept apart from what people wrote: it describes code that may have changed since, and a reviewer can be wrong
  const run = lastRun(all.filter((c) => c.author?.accountType === "app").map((c) => c.body!.trim()));
  if (run) sources.push("the last Loop Runner run");
  return { context: parts.filter(Boolean).join("\n"), history: run && clip(run, MAX_HISTORY_CHARS), sources };
}

// The app's comments from its most recent run: everything from the last "Loop Runner started" on
export function lastRun(appComments: string[]): string | undefined {
  const start = appComments.findLastIndex((c) => c.startsWith("Loop Runner started"));
  if (start < 0) return undefined;
  return appComments.slice(start).map((c) => `- ${c.replace(/\s*\n+\s*/g, " ")}`).join("\n");
}

// The work item and its context, read as the app. The v2 API gives text fields as plain text, which is what the
// run's spec needs.
export async function getIssue(invocation: Invocation, issueKey: string): Promise<WorkItemWithContext | undefined> {
  if (!invocation.systemToken || !invocation.apiBaseUrl) return undefined;
  const get = async <T>(path: string): Promise<T | undefined> => {
    const res = await fetch(`${invocation.apiBaseUrl}${path}`, {
      // Status names come in the app user's language unless asked for (a demo site answered in Chinese)
      headers: { authorization: `Bearer ${invocation.systemToken}`, accept: "application/json", "accept-language": "en-US" },
    });
    return res.ok ? (res.json() as Promise<T>) : undefined;
  };
  const key = encodeURIComponent(issueKey);
  const issue = await get<V2Issue>(`/rest/api/2/issue/${key}?fields=summary,description,status,parent,comment,issuelinks,project`);
  if (!issue) return undefined;
  const others = (issue.fields.issuelinks ?? []).slice(0, MAX_LINKED)
    .map((l) => (l.outwardIssue ?? l.inwardIssue)?.key).filter((k): k is string => !!k);
  const [linked, links] = await Promise.all([
    Promise.all(others.map((k) => get<V2Issue>(`/rest/api/2/issue/${encodeURIComponent(k)}?fields=summary,description,status`))),
    get<RemoteLink[]>(`/rest/api/2/issue/${key}/remotelink`),
  ]);
  return {
    key: issue.key, projectKey: issue.fields.project?.key, summary: issue.fields.summary ?? issue.key, description: plain(issue.fields.description),
    ...contextFrom(issue, linked.filter((l): l is V2Issue => !!l), links ?? []),
  };
}

export async function comment(invocation: Invocation, issueKey: string, lines: string[]) {
  if (!invocation.systemToken || !invocation.apiBaseUrl) return;
  const res = await fetch(`${invocation.apiBaseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
    method: "POST",
    headers: { authorization: `Bearer ${invocation.systemToken}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ body: adf(lines) }),
  });
  if (!res.ok) console.warn(`Comment on ${issueKey} failed: ${res.status} ${await res.text().catch(() => "")}`);
}

// Whether this person can edit the work item: only they may approve or turn down its fix (seeing a work item isn't
// enough). Asked as the app with Jira's bulk permission check, which an app's own token may run for any user. Answers
// no when it can't tell.
export async function canEdit(invocation: Invocation, issueKey: string, accountId: string): Promise<boolean> {
  if (!invocation.systemToken || !invocation.apiBaseUrl || !accountId) return false;
  const headers = { authorization: `Bearer ${invocation.systemToken}`, accept: "application/json", "content-type": "application/json" };
  const issue = await fetch(`${invocation.apiBaseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary`, { headers });
  if (!issue.ok) return false;
  const id = Number(((await issue.json()) as { id?: string }).id);
  const res = await fetch(`${invocation.apiBaseUrl}/rest/api/3/permissions/check`, {
    method: "POST", headers,
    body: JSON.stringify({ accountId, projectPermissions: [{ permissions: ["EDIT_ISSUES"], issues: [id] }] }),
  });
  if (!res.ok) {
    console.warn(`Permission check for ${issueKey} failed: ${res.status} ${await res.text().catch(() => "")}`);
    return false;
  }
  const body = (await res.json()) as { projectPermissions?: { permission: string; issues?: number[] }[] };
  return !!body.projectPermissions?.some((p) => p.permission === "EDIT_ISSUES" && p.issues?.includes(id));
}
