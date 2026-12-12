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

// The v2 API gives the description as plain text, which is what the run's spec needs
export async function getIssue(invocation: Invocation, issueKey: string): Promise<{ key: string; summary: string; description: string } | undefined> {
  if (!invocation.systemToken || !invocation.apiBaseUrl) return undefined;
  const res = await fetch(`${invocation.apiBaseUrl}/rest/api/2/issue/${encodeURIComponent(issueKey)}?fields=summary,description`, {
    headers: { authorization: `Bearer ${invocation.systemToken}`, accept: "application/json" },
  });
  if (!res.ok) return undefined;
  const issue = await res.json() as { key: string; fields: { summary?: string; description?: string | null } };
  return { key: issue.key, summary: issue.fields.summary ?? issue.key, description: issue.fields.description ?? "" };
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
