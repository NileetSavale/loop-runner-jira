// The Loop Runner panel on a work item: start a run, watch it, stop it. The run happens on the Loop Runner remote;
// this only asks it what's going on (invokeRemote, signed by Forge).
import React, { useCallback, useEffect, useState } from "react";
import ForgeReconciler, { Button, CodeBlock, Inline, Lozenge, SectionMessage, Select, Stack, Strong, Text, TextArea, useProductContext } from "@forge/react";
import { invokeRemote, router } from "@forge/bridge";

const call = async (path, issueKey, extra = {}) => (await invokeRemote({ path, method: "POST", body: { issueKey, ...extra } })).body ?? {};

const LOOK = { running: "inprogress", passed: "success", failed: "removed", stopped: "default" };
const WORD = { running: "Working", passed: "Fixed", failed: "Gave up", stopped: "Stopped" };

const STEP_LOOK = (ok) => (ok === true ? "success" : ok === false ? "removed" : "inprogress");
const STEP_WORD = { read: "Read", attempt: "Attempt", review: "Review", handover: "Handover", approval: "Approval", pr: "Pull request", outcome: "Result" };

// One step of the run: what kind, how it went, and why
function StepRow({ step }) {
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance={STEP_LOOK(step.ok)}>{STEP_WORD[step.kind] ?? step.kind}</Lozenge>
        {/* An external page opens through the router: a plain Link to GitHub is blocked inside the panel */}
        {step.url ? <Button appearance="link" spacing="none" onClick={() => router.open(step.url)}>{step.title}</Button>
                  : <Text><Strong>{step.title}</Strong></Text>}
      </Inline>
      {step.detail && <Text>{step.detail}</Text>}
    </Stack>
  );
}

function Panel() {
  const issueKey = useProductContext()?.extension?.issue?.key;
  const [run, setRun] = useState(undefined);
  const [demo, setDemo] = useState(null);   // the demo bugs, offered when the work item names no repo
  const [uses, setUses] = useState(null);   // the repo, check and pipeline a run here would use
  const [bug, setBug] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");

  const refresh = useCallback(async () => {
    if (!issueKey) return;
    const answer = await call("/panel/status", issueKey);
    setRun(answer.run ?? null);
    setDemo(answer.demo ?? null);
    setUses(answer.uses ?? null);
  }, [issueKey]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (run?.status !== "running") return;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [run?.status, refresh]);

  const start = async (path = "/panel/start", extra = {}) => {
    setBusy(true);
    setRefused("");
    const answer = await call(path, issueKey, extra);
    if (answer.refused) setRefused(answer.refused); else setRun(answer.run);
    setBusy(false);
  };

  const answer = async (accept) => {
    setBusy(true);
    setRefused("");
    const result = await call("/panel/approve", issueKey, { accept, note });
    if (result.refused) setRefused(result.refused); else setNote("");
    setBusy(false);
    refresh();
  };

  if (run === undefined) return <Text>Loading…</Text>;
  return (
    <Stack space="space.150">
      {refused && <SectionMessage appearance="warning"><Text>{refused}</Text></SectionMessage>}
      {!run && !demo && <Text>Loop Runner fixes this work item in a loop of attempts until its check passes, and says why each attempt failed.</Text>}
      {!run && uses && <Text>{`It will work on ${uses.repoUrl}, done when \`${uses.verifyCommand}\` passes, with the ${uses.pipeline} pipeline${uses.fromProject ? " (this project's defaults, in Project settings > Loop Runner)" : ""}.`}</Text>}
      {!run && demo && (
        <Stack space="space.100">
          <Text>This work item doesn't name a repo yet (a line like "Repo: https://github.com/owner/name"). To see Loop Runner work, try it on one of the real bugs in our demo shop repo:</Text>
          <Select placeholder="Pick a bug" options={demo.map((b) => ({ label: b.title, value: b.key }))} onChange={(option) => setBug(option?.value ?? null)} />
          <Inline><Button appearance="primary" isDisabled={!bug || busy} onClick={() => start("/panel/demo", { bug })}>Try it on the demo repo</Button></Inline>
        </Stack>
      )}
      {run && (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={LOOK[run.status]}>{WORD[run.status]}</Lozenge>
            <Text>Check: {run.verifyCommand}</Text>
          </Inline>
          {(run.steps ?? []).map((step, i) => <StepRow key={i} step={step} />)}
          {run.status === "running" && run.awaiting && (
            <Stack space="space.100">
              {run.awaiting.diff && <CodeBlock language="diff" text={run.awaiting.diff} />}
              <TextArea placeholder="If you turn it down, say why: Loop Runner tries again with your reason" value={note}
                        onChange={(e) => setNote(e.target.value)} />
              <Inline space="space.100">
                <Button appearance="primary" isDisabled={busy} onClick={() => answer(true)}>Approve and open the pull request</Button>
                <Button appearance="warning" isDisabled={busy} onClick={() => answer(false)}>Turn down</Button>
              </Inline>
            </Stack>
          )}
          {run.status === "running" && !run.awaiting && <Text>Working on the next step…</Text>}
        </Stack>
      )}
      <Inline space="space.100">
        {run?.status === "running"
          ? <Button onClick={async () => { await call("/panel/stop", issueKey); refresh(); }}>Stop</Button>
          : (run || !demo) && <Button appearance="primary" isDisabled={busy} onClick={() => start()}>{run ? "Try again" : "Fix with Loop Runner"}</Button>}
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><Panel /></React.StrictMode>);
