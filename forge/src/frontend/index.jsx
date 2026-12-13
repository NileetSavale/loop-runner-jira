// The Loop Runner panel on a work item: start a run, watch it, stop it. The run happens on the Loop Runner remote;
// this only asks it what's going on (invokeRemote, signed by Forge).
import React, { useCallback, useEffect, useState } from "react";
import ForgeReconciler, { Button, Inline, Link, Lozenge, SectionMessage, Stack, Text, useProductContext } from "@forge/react";
import { invokeRemote } from "@forge/bridge";

const call = async (path, issueKey) => (await invokeRemote({ path, method: "POST", body: { issueKey } })).body ?? {};

const LOOK = { running: "inprogress", passed: "success", failed: "removed", stopped: "default" };
const WORD = { running: "Working", passed: "Fixed", failed: "Gave up", stopped: "Stopped" };

function Panel() {
  const issueKey = useProductContext()?.extension?.issue?.key;
  const [run, setRun] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");

  const refresh = useCallback(async () => {
    if (issueKey) setRun((await call("/panel/status", issueKey)).run ?? null);
  }, [issueKey]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (run?.status !== "running") return;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [run?.status, refresh]);

  const start = async () => {
    setBusy(true);
    setRefused("");
    const answer = await call("/panel/start", issueKey);
    if (answer.refused) setRefused(answer.refused); else setRun(answer.run);
    setBusy(false);
  };

  if (run === undefined) return <Text>Loading…</Text>;
  return (
    <Stack space="space.150">
      {refused && <SectionMessage appearance="warning"><Text>{refused}</Text></SectionMessage>}
      {!run && <Text>Loop Runner fixes this work item in a loop of attempts until its check passes, and says why each attempt failed. Name the check with a line like "Check: npm test" in the description.</Text>}
      {run && (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={LOOK[run.status]}>{WORD[run.status]}</Lozenge>
            <Text>Check: {run.verifyCommand}</Text>
          </Inline>
          <Text>{run.sources?.length ? `Read: ${run.sources.join(", ")}` : "No comments or linked work items to read"}</Text>
          {run.lines.slice(-6).map((line, i) => <Text key={i}>{line.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")}</Text>)}
          {run.prUrl && <Link href={run.prUrl} openNewTab>Open the pull request</Link>}
        </Stack>
      )}
      <Inline space="space.100">
        {run?.status === "running"
          ? <Button onClick={async () => { await call("/panel/stop", issueKey); refresh(); }}>Stop</Button>
          : <Button appearance="primary" isDisabled={busy} onClick={start}>{run ? "Try again" : "Fix with Loop Runner"}</Button>}
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><Panel /></React.StrictMode>);
