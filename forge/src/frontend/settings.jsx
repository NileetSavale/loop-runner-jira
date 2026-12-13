// Project settings > Loop Runner: the project's default repo and check, so its work items need no Repo: line.
import React, { useEffect, useState } from "react";
import ForgeReconciler, { Button, Heading, HelperMessage, Inline, Label, SectionMessage, Stack, Text, Textfield, useProductContext } from "@forge/react";
import { invokeRemote } from "@forge/bridge";

const call = async (body) => (await invokeRemote({ path: "/project/settings", method: "POST", body })).body ?? {};

function Settings() {
  const projectKey = useProductContext()?.extension?.project?.key;
  const [repoUrl, setRepoUrl] = useState("");
  const [check, setCheck] = useState("");
  const [saved, setSaved] = useState(undefined);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!projectKey) return;
    call({ projectKey }).then((answer) => {
      setSaved(answer.saved ?? null);
      setRepoUrl(answer.saved?.repoUrl ?? "");
      setCheck(answer.saved?.check ?? "");
    });
  }, [projectKey]);

  const save = async (clear = false) => {
    setBusy(true);
    const answer = await call({ projectKey, save: true, repoUrl: clear ? "" : repoUrl, check: clear ? "" : check });
    if (answer.error) setMessage({ appearance: "error", text: answer.error });
    else {
      setSaved(answer.saved);
      if (clear) { setRepoUrl(""); setCheck(""); }
      setMessage({ appearance: "success", text: answer.saved ? "Saved. Work items in this project now use this repo and check." : "Cleared." });
    }
    setBusy(false);
  };

  if (saved === undefined) return <Text>Loading…</Text>;
  return (
    <Stack space="space.200">
      <Heading size="medium">Loop Runner for {projectKey}</Heading>
      <Text>The repo and check Loop Runner uses for this project's work items. A work item can still name its own with lines like "Repo: https://github.com/owner/name" and "Check: npm test" in its description.</Text>
      {message && <SectionMessage appearance={message.appearance}><Text>{message.text}</Text></SectionMessage>}
      <Stack space="space.050">
        <Label labelFor="repo">GitHub repo</Label>
        <Textfield id="repo" value={repoUrl} placeholder="https://github.com/owner/name" onChange={(e) => setRepoUrl(e.target.value)} />
      </Stack>
      <Stack space="space.050">
        <Label labelFor="check">Check</Label>
        <Textfield id="check" value={check} placeholder="npm test" onChange={(e) => setCheck(e.target.value)} />
        <HelperMessage>A command that fails now and passes when the work is done. Loop Runner keeps trying until it passes.</HelperMessage>
      </Stack>
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={busy} onClick={() => save()}>Save</Button>
        {saved && <Button isDisabled={busy} onClick={() => save(true)}>Clear</Button>}
      </Inline>
      {!saved && <Text>To try it, use the demo shop: https://github.com/NileetSavale/looprunner-demo-shop with the check npm test.</Text>}
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><Settings /></React.StrictMode>);
