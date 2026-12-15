# Loop Runner for Jira

A Forge app that fixes the code a Jira work item describes. It keeps trying until the work item's check passes, has
each fix reviewed, says why every failed attempt failed, and opens a pull request only when the fix holds up.

Built for [Codegeist 2026](https://codegeist.devpost.com/) on top of [Loop Runner](https://github.com/NileetSavale/ai-loop-runner),
an agent that runs fixes in a verify-and-retry loop and records why each attempt failed.

## Why

AI coding agents are good at getting tests to pass. That isn't the same as being right: in our study, about a fifth of
the fixes a cheap model got past a repo's tests still failed the hidden tests. So Loop Runner doesn't stop at green
tests. A reviewer model reads each passing fix against the task, a rejected fix goes to a stronger model with the
reason, and a person can approve or turn down the result before anything reaches the repo. Everything it tries, and
why it moved on, is on the work item.

## What it does

- **Three ways to start**, from the work item:
  - **Rovo agent:** assign or @mention Loop Runner, or *Start work* in Agent sessions;
  - **Issue panel:** *Fix with Loop Runner*;
  - **Label:** add `loop-runner`.
- **Reads the context first:** comments, linked work items, the parent, linked pages, and its own last run on the work
  item (kept apart, as a lead to check rather than a fact).
- **Shows the run as a timeline**, in the panel and in Jira's agent view: what it read, each attempt and which tests
  failed, the reviewer's verdict and why, hand-overs to a stronger model, the approval, the pull request.
- **Asks instead of guessing:** with no repo to work on, the agent asks in chat (*Needs input*), the panel offers the
  demo, and the label leaves a comment.
- **A person approves** (with the *With approval* pipeline): approve or turn down the diff in the panel. A person's
  reason goes to the next attempt as an instruction to follow. The agent chat points people to the panel, where Loop
  Runner can check they may edit the work item.
- **Per-project settings** (*Project settings > Loop Runner*): the default repo, the check, and the pipeline.
- **Connect to Loop Runner** (optional): a project admin presses Connect in the settings page and signs in on the
  [Loop Runner website](https://looprunner.nileetsavale.com). The site's runs then use that account's model key,
  pipelines and GitHub token, and show up on the website too.

### Who can do what

- **Project admins** change a project's repo, check and pipeline, and connect the site. The server checks this
  itself: it accepts those requests only from the settings page (named in Jira's signed token), which Jira shows to
  project admins alone, and only for that project.
- **People who can edit a work item** approve or turn down its fix. The server asks Jira for each answer.
- **Anyone who can see a work item** can start a run on it and watch it.

A run waiting for approval survives a server restart: Loop Runner keeps what the run needs in its database and picks
the wait back up.

### Pipelines

| Pipeline | What it does |
|---|---|
| Reviewed cascade (default) | A cheap model fixes; a reviewer reads the fix; a stronger model redoes it if the reviewer turns it down |
| Quick | One cheap model, no review |
| Careful | The stronger model from the start, reviewed, one more try if turned down |
| With approval | The reviewed cascade, then a person approves before the pull request |

The built-in pipelines are YAML files in Loop Runner (`backend/pipelines/`). On the website, a connected account
builds its own step by step, and can share one with everyone on the same work email domain, to run as is or copy.
They all show up in the settings page's list.

## How it works

```mermaid
flowchart LR
  subgraph Jira["Jira (Atlassian Cloud)"]
    WI["Work item"]
    P["Issue panel + project settings<br/>(Forge UI Kit)"]
    A["Rovo agent<br/>(rovo:agentConnector)"]
    T["Label trigger<br/>(avi:jira:updated:issue)"]
  end
  subgraph Remote["Forge Remote (this repo's remote/)"]
    R["Checks the Forge Invocation Token<br/>reads the work item and its context<br/>follows the run, writes back"]
  end
  subgraph LR["Loop Runner"]
    S["Scout, fix loop, reviewer,<br/>hand-over, approval"]
    D["Sandbox (Docker)<br/>runs the repo's check"]
  end
  GH["GitHub repo"]
  WI --- P & A & T
  P -->|invokeRemote| R
  A -->|A2A JSON-RPC| R
  T -->|trigger| R
  R -->|comments, task status| WI
  R --> S
  S --> D
  S -->|pull request| GH
```

- `forge/`: the Forge app. A `rovo:agentConnector` (Agent2Agent 1.0 over JSON-RPC), a `jira:issuePanel` and
  `jira:issueContext`, a `jira:projectSettingsPage`, and a trigger, all reaching the remote through Forge Remote
  endpoints with the app system token.
- `remote/`: a small Node server.
  - Verifies every request's Forge Invocation Token against Atlassian's keys.
  - Reads the work item and its context from Jira.
  - Starts a Loop Runner session and follows its events into comments, the panel's timeline, and the agent task's
    status.
  - Keeps runs, agent tasks and settings on disk, so a restart picks up where it left off.
  - Limits runs per site per day and cost per run.
- Loop Runner runs each repo's check in a Docker sandbox and opens the pull request.

## Try it

1. Install the app on a Jira site with the install link from the Devpost submission.
2. Open any work item and click **Loop Runner** under its title. With no repo set, the panel offers the
   [demo shop](https://github.com/NileetSavale/looprunner-demo-shop): five real bugs, each with a failing test.
   Pick one and press **Try it on the demo repo**.
3. Or set a project's repo in **Project settings > Loop Runner** (for the demo: `https://github.com/NileetSavale/looprunner-demo-shop`,
   check `node --test test/coupon.test.js`) and use *Start work*, the panel, or the `loop-runner` label on any of its
   work items.

Pull requests go to the demo shop. For your own repos, connect the site to a Loop Runner account and add a GitHub
token there.

## Run your own

You need a Forge developer account and a Loop Runner server ([ai-loop-runner](https://github.com/NileetSavale/ai-loop-runner)).

```bash
cd remote && npm ci && npm test
FORGE_APP_ID=<your app id> LOOP_RUNNER_URL=http://127.0.0.1:8000 node dist/index.js   # after npm run build

cd ../forge && forge register
forge variables set REMOTE_BASE_URL https://<where the remote is reachable>
REMOTE_BASE_URL=https://<same> forge deploy && forge install
```

Settings (environment variables of the remote): `MAX_ATTEMPTS`, `MAX_COST_PER_RUN_USD`, `RUNS_PER_SITE_PER_DAY`,
`STATE_DIR`, `DEMO_REPO_URL`, `LOOP_RUNNER_MODEL`, and for a hosted Loop Runner with logins,
`LOOP_RUNNER_SERVICE_TOKEN` (the same value Loop Runner has) and `LOOP_RUNNER_WEBSITE` (where Connect sends people).

## Privacy

What the app reads, sends and keeps: https://www.nileetsavale.com/loop-runner/privacy

## License

MIT
