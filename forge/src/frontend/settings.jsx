// Project settings > Loop Runner: the project's default repo and check, so its work items need no Repo: line.
import React, { useEffect, useState } from "react";
import ForgeReconciler, { Button, Heading, HelperMessage, Inline, Label, SectionMessage, Select, Stack, Text, Textfield, useProductContext } from "@forge/react";
import { invokeRemote, router } from "@forge/bridge";

const call = async (body, path = "/project/settings") => (await invokeRemote({ path, method: "POST", body })).body ?? {};

function Settings() {
  const projectKey = useProductContext()?.extension?.project?.key;
  const [repoUrl, setRepoUrl] = useState("");
  const [check, setCheck] = useState("");
  const [pipeline, setPipeline] = useState("");
  const [pipelines, setPipelines] = useState([]);
  const [link, setLink] = useState({ linked: false, user_label: "" });
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(undefined);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!projectKey) return;
    call({ projectKey }).then((answer) => {
      setSaved(answer.saved ?? null);
      setRepoUrl(answer.saved?.repoUrl ?? "");
      setCheck(answer.saved?.check ?? "");
      setPipeline(answer.saved?.pipeline ?? "");
      setPipelines(answer.pipelines ?? []);
      setLink(answer.link ?? { linked: false, user_label: "" });
    });
  }, [projectKey]);

  const save = async (clear = false) => {
    setBusy(true);
    const answer = await call({ projectKey, save: true, repoUrl: clear ? "" : repoUrl, check: clear ? "" : check, pipeline: clear ? "" : pipeline });
    if (answer.error) setMessage({ appearance: "error", text: answer.error });
    else {
      setSaved(answer.saved);
      if (clear) { setRepoUrl(""); setCheck(""); setPipeline(""); }
      setMessage({ appearance: "success", text: answer.saved ? "Saved. Work items in this project now use this repo and check." : "Cleared." });
    }
    setBusy(false);
  };

  const connect = async () => {
    setBusy(true);
    const answer = await call({ code }, "/project/link");
    if (answer.error) setMessage({ appearance: "error", text: answer.error });
    else {
      setLink(answer);
      setCode("");
      setMessage({ appearance: "success", text: `Connected to ${answer.user_label || "your Loop Runner account"}. Reopen this page to see its pipelines.` });
    }
    setBusy(false);
  };

  // Opens the Loop Runner website on a one-use link: sign in there, accept, and this site is yours
  const openWebsite = async () => {
    setBusy(true);
    const answer = await call({}, "/project/connect");
    if (answer.url) {
      await router.open(answer.url);
      setMessage({ appearance: "info", text: "Finish connecting on the Loop Runner website, then reopen this page." });
    } else setMessage({ appearance: "error", text: answer.error ?? "Couldn't make a connect link." });
    setBusy(false);
  };

  if (saved === undefined) return <Text>Loading…</Text>;
  // Loop Runner's pipelines, friendliest names for the ones it ships with; custom ones by their own name
  const LABELS = { "reviewed-cascade": "Reviewed cascade (default)", quick: "Quick", careful: "Careful", "with-approval": "With approval" };
  const options = [{ label: LABELS["reviewed-cascade"], value: "" },
    ...pipelines.filter((p) => p.name !== "reviewed-cascade").map((p) => ({ label: LABELS[p.name] ?? p.name, value: p.name }))];
  const described = (pipelines.find((p) => p.name === (pipeline || "reviewed-cascade"))?.description ?? "").trim();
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
      <Stack space="space.050">
        <Label labelFor="pipeline">Pipeline</Label>
        <Select inputId="pipeline" value={options.find((o) => o.value === pipeline) ?? options[0]} options={options}
                onChange={(option) => setPipeline(option?.value ?? "")} />
        <HelperMessage>{described}</HelperMessage>
      </Stack>
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={busy} onClick={() => save()}>Save</Button>
        {saved && <Button isDisabled={busy} onClick={() => save(true)}>Clear</Button>}
      </Inline>
      <Stack space="space.100">
        <Heading size="small">Your Loop Runner account</Heading>
        {link.linked
          ? <Text>{`This Jira site is connected to ${link.user_label || "a Loop Runner account"}: runs use that account's API key and pipelines. To change it, use Connect a different account.`}</Text>
          : <Text>Optional: connect this Jira site to your Loop Runner account to use your own pipelines, API key and GitHub repos.</Text>}
        <Inline><Button appearance={link.linked ? "default" : "primary"} isDisabled={busy} onClick={openWebsite}>{link.linked ? "Connect a different account" : "Connect to Loop Runner"}</Button></Inline>
        <Text>Or paste a code from the website's Connect Jira page:</Text>
        <Inline space="space.100">
          <Textfield value={code} placeholder="ABCD-2345" onChange={(e) => setCode(e.target.value)} />
          <Button isDisabled={busy || code.replace(/[^A-Za-z0-9]/g, "").length < 8} onClick={connect}>{link.linked ? "Connect again" : "Connect"}</Button>
        </Inline>
      </Stack>
      {!saved && <Text>To try it, use the demo shop: https://github.com/NileetSavale/looprunner-demo-shop with the check npm test.</Text>}
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><Settings /></React.StrictMode>);
