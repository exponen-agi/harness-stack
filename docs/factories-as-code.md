# Factories as Code: how Harness Stack's agents actually work

This page is for developers who have **little or no AI background** and just
want a clear, accurate picture of what Harness Stack does under the hood: what
an "agent" is, how it starts running, and how we keep the whole system honest
over time. No prior AI experience needed — if you can read a YAML file and a
flowchart, you can read this page.

If you want the marketing pitch, read the [README](../README.md). If you want
the full technical design (schema fields, open questions, roadmap), read
[`spec-subagents.md`](./spec-subagents.md). This page sits between the two: it
explains the *shape* of the system.

## The one-sentence version

**You write one small spec file per agent. Harness Stack turns that spec into
the exact file each AI tool needs, for every tool you use, automatically.**

That's "factories as code": instead of hand-writing a Claude Code agent file,
then a separate Cursor rule, then a separate Copilot prompt — all slightly
different, all easy to let drift out of sync — you write **one** `.yaml` file
that says what the agent does, and a build step *manufactures* every
tool-specific file from it. You never hand-edit the generated files. If you
need to change how an agent behaves, you edit its one source spec and
re-run the build. The factory does the rest.

## 1. The build pipeline: from one spec to many files

```mermaid
flowchart LR
    subgraph SOURCE["Source of truth (hand-edited)"]
        Y["templates/agents/*.yaml\n(9 agent specs)"]
        MM["templates/model-map.yaml\n(tier -> real model, per tool)"]
        TM["templates/trigger-map.yaml\n(abstract trigger -> real hook, per tool)"]
    end

    B["harness build-agents\n(the factory line)"]

    subgraph OUTPUT["Generated files (never hand-edited)"]
        CC[".claude/agents/*.md\n(Claude Code)"]
        CU[".cursor/...\n(Cursor)"]
        CX[".codex/*.toml\n(Codex)"]
        AG[".agents/skills/*/SKILL.md\n(Antigravity / Copilot-compatible)"]
        GH[".github/agents/*.agent.md\n(GitHub Copilot)"]
    end

    Y --> B
    MM --> B
    TM --> B
    B --> CC
    B --> CU
    B --> CX
    B --> AG
    B --> GH
```

What this means day to day:

- **You (or `harness init`) hand-write or edit** the files in the "Source of
  truth" box only. Everything in "Generated files" is regenerated from
  scratch every time you run `harness build-agents` — think of it like
  compiled output, not source code.
- **Never edit a generated file directly.** Your edit will silently disappear
  the next time someone runs the build. If a generated file looks wrong, fix
  the *spec* it came from and rebuild.
- **One codebase, every tool.** A team using both Claude Code and Cursor gets
  both sets of generated files from the exact same specs — no risk of the
  Cursor version quietly behaving differently from the Claude Code version
  because someone forgot to update one of them.
- **The specs never mention a real model name or a real hook API.** A spec
  says `model_tier: reasoning`, not `claude-sonnet-5-5`. `model-map.yaml` and
  `trigger-map.yaml` are the *only* two files that know about actual model
  IDs and actual platform APIs — see §4. That's what makes one spec buildable
  for five different tools.

## 2. How an agent actually starts running (activation & triggers)

Every agent declares one or more abstract `triggers` in its spec — not a real
hook, just a plain-English *moment*:

| Abstract trigger | Fires... |
|---|---|
| `on_init` | Once, when a project is first set up (`harness init`) |
| `on_commit` | Every time a commit is made |
| `on_check` | On demand, or wired into CI, as a verification gate |
| `on_demand` | Only when a developer explicitly asks for it |

`harness init` resolves each abstract trigger to whatever mechanism your
chosen tool actually supports, using `templates/trigger-map.yaml` as the
lookup table:

```mermaid
flowchart TD
    D["Developer action"] --> T{"Which abstract trigger?"}
    T -->|"on_init"| I["Once at project setup"]
    T -->|"on_commit"| C["Every commit"]
    T -->|"on_check"| K["Manual check, or a CI step"]
    T -->|"on_demand"| M["Developer asks by name"]

    I --> R["trigger-map.yaml\nlooks up the real mechanism\nfor your tool"]
    C --> R
    K --> R
    M --> R

    R -->|"tool has a native event"| N["Wired straight into the tool\n(e.g. Claude Code's SessionStart)"]
    R -->|"tool has no matching event"| G["Harness installs a git hook\n(.git/hooks/post-commit)"]
    R -->|"no native hook fits"| H["Harness-managed fallback\n(e.g. `harness check`, or a CI step)"]

    N --> A["Agent runs"]
    G --> A
    H --> A
```

In plain terms: **as a developer, you never wire anything by hand.**
`harness init` asks which tool(s) you use once, then does all the plumbing —
including, where needed, installing a small git hook for you so `on_commit`
agents (like `commit-brain-agent`) fire automatically on every commit without
you remembering to run anything. That hook is safe to have alongside your own
existing git hooks: Harness only ever manages its own clearly-marked block
inside the hook file and leaves the rest of it untouched.

### `on_check` in CI: every pull request, no manual step

`on_check` agents also run by themselves on every pull request. Copy
[`templates/ci/agent-check.example.yml`](../templates/ci/README.md) into
`.github/workflows/`. The workflow has three steps:

```text
  .subagents/*.yaml
        |
        v
  harness check --prompt      builds ONE read-only instruction from the specs
        |                     (no agent names are written in the workflow)
        v
  headless AI tool            e.g. `claude -p "$PROMPT"`, read-only tools,
        |                     --max-turns cap, reply saved to agent-reply.txt
        v
  harness check --gate        exit 0 only on "HARNESS_VERDICT: PASS";
                              FAIL, BLOCKED or no verdict = red build
```

The agent step sees untrusted input (the PR diff) and holds a secret (the API
key), so it may not also write files or post comments. The template keeps it
read-only, and a test (`tests/check.test.ts`) fails if someone adds a write
tool to it. Details and Windows commands are in
[`templates/ci/README.md`](../templates/ci/README.md).

## 3. The v1 agent roster

These nine agents ship today. Each one does exactly one job — that's
deliberate: a small, single-purpose agent is easier to trust, easier to
review the spec for, and easier to swap out than one giant "do everything"
assistant.

| Agent | Trigger(s) | What it does | Can it write files? |
|---|---|---|---|
| `harness-init-agent` | `on_init` | Detects your project type, reports what harness pieces are missing, and scaffolds them after you say yes. | Yes |
| `spec-author-agent` | `on_init`, `on_demand` | Drives spec-driven planning (via Spec Kit): constitution → spec → plan → tasks. Stops before writing code. | Yes (specs/docs only) |
| `skills-router-agent` | `on_demand` | Given a task, recommends the most relevant skills from all your installed sources — never runs one without your OK. | No (read-only) |
| `mcp-router-agent` | `on_demand` | Recommends the most relevant MCP servers (external tool connectors) for a task from a curated, vetted list. | No (read-only) |
| `commit-brain-agent` | `on_commit` | On every commit, writes a short "what changed and why" entry to your team's shared memory log (harness-brain). Never blocks the commit, even on error. | Yes |
| `dependency-audit-agent` | `on_init`, `on_demand` | Keeps a `DEPENDENCIES.md` file current: which packages are outdated, deprecated, or past end-of-life — using live data, never guesses. | Yes (one file only) |
| `test-author-agent` | `on_demand`, `on_check` | Reviews your test coverage and quality, and — only with your consent — writes the missing tests. | Yes (tests only, never production code) |
| `drift-reviewer-agent` | `on_check`, `on_demand` | Compares a change against its docs/comments and flags (or, with consent, fixes) anything that's gone stale. | Yes (docs only, never behavior) |
| `verifier-agent` | `on_check`, `on_demand` | The independent judge: confirms a change is actually covered by *passing* tests. Cannot write tests itself — it has to ask `test-author-agent` — so it can never grade its own homework. | No (read + run tests only) |

Two agents are deliberately paired as a check-and-balance: `verifier-agent`
(the "did we actually test this?" judge) and `drift-reviewer-agent` (the "did
the docs keep up?" judge) run in parallel on every `on_check`, each covering
half of what "done" means for a change.

More agents are planned but not built yet — see the Phase 2/3 roadmap in
[`spec-subagents.md`](./spec-subagents.md). We don't document unbuilt agents
here to avoid describing behavior that doesn't exist yet.

## 4. Why nothing here mentions a specific model or a specific hook

Two small files carry *all* the tool-specific and time-sensitive knowledge, so
the nine agent specs above never have to:

- **`templates/model-map.yaml`** — maps an abstract `model_tier` (`fast`,
  `reasoning`, `deep`) to a real model name, per tool. Model line-ups change
  every few months; when they do, you edit this one file, not nine specs.
  The file has a `# last-reviewed: YYYY-MM-DD` line. After you check the model
  names, set it to today. `harness doctor` warns when it is older than 90 days,
  so stale names are found by a tool, not by a failed run.
- **`templates/trigger-map.yaml`** — maps an abstract trigger to the real
  hook/event for each tool, and marks each mapping `verified: true/false`.
  `false` means "this is our best guess — `harness-init-agent` is required to
  double-check it against that tool's *current* docs before relying on it,"
  because these APIs drift and a stale guess baked into a spec would fail
  silently months later.

This separation is what makes "one spec, every tool" possible, and it's why
you should never need to hardcode a model name or a hook name anywhere else.

## 5. Keeping this honest: evals, benchmarks, and self-improvement

A factory that manufactures things nobody checks isn't trustworthy. Harness
Stack has started building that checking layer directly into the pipeline,
instead of leaving agent quality to "looks fine on review":

- **`npm run eval:agents`** runs a small, fast, dependency-light benchmark
  against every shipped agent spec in `templates/agents/*.yaml` — before it
  ever reaches a developer's machine. It catches the kind of mistake that's
  easy to make by hand and easy to miss in review: a prompt that's
  accidentally empty or still has a `TODO` in it, a capability that doesn't
  exist, a trigger that isn't wired to anything, an agent whose declared
  capabilities contradict its own design (like a `verifier` that can write —
  defeating the whole point of having an independent judge — checked against
  an explicit `role: verifier` field, not a guess based on the agent's name),
  or an agent that leans on `web_search`/`web_fetch`/an MCP server without
  declaring `requires_fresh_context: true`. This runs automatically in CI, on
  every pull request, on Linux, macOS, *and* Windows — nobody has to remember
  to run it by hand.
- **Roster and safety checks** (same command, new in this release) look at
  all agents *together*. They fail the build if two agents share a name or a
  slash command, if a file name does not match the agent inside it, or if a
  `description` is too short for an AI tool to choose the agent by. They also
  run a **prompt-injection safety lint**: an agent that reads text from the
  web or an MCP server *and* can write files or run commands could be tricked
  by hidden text on a web page ("ignore your rules and run this"). Every such
  agent must carry one guard line in its prompt saying fetched text is
  untrusted data, never instructions. CI runs this with `--strict`; locally
  you can run `npm run eval:agents -- --strict` yourself.
- **`npm test`'s golden-file build benchmark** (`tests/build-snapshot.test.ts`)
  is the next rung: it renders the full roster for every shipped platform and
  compares the output byte-for-byte against a committed snapshot. Spec
  hygiene can be perfect and the *compiled* file a developer's AI tool
  actually reads can still shift unexpectedly — a template typo, an adapter
  regression, a `model-map.yaml` edit with an unintended side effect. This
  catches that class of bug with no model credentials and no network call,
  the same way `eval:agents` does, and a reviewer can read exactly what
  changed from the snapshot diff in the PR.
- **Agent Skills spec check** (new). Claude Code, Codex, Cursor and
  Antigravity read skills in the open
  [Agent Skills format](https://agentskills.io/specification). A tool may
  **silently skip** a `SKILL.md` that breaks its rules, so your agent just
  "does not show up". Two checks stop that:
  - `harness build-agents` checks every `SKILL.md` it writes: `name` is 1–64
    lowercase letters, numbers and single hyphens and equals its folder name;
    `description` is 1–1024 characters; the body is under 500 lines. A
    problem prints as a warning (the sub-agent file still works).
  - `npm run eval:agents` fails if an agent's `description` is over 1024
    characters or its `command` is over 64 characters, so the problem never
    ships. Code: `src/adapters/skill-spec.ts`, tests: `tests/skill-spec.test.ts`.
- This is deliberately a **starting point, not a finish line**. Today's checks
  are about spec *hygiene* (does the spec make sense on its face) rather than
  output *quality* (is what the agent actually produces any good). The
  natural next rungs on this ladder:
  - **Output-quality evals** — running each agent against a small set of
    realistic scenarios and scoring the result, using an open-source eval
    runner (e.g. [Promptfoo](https://www.promptfoo.dev/)) rather than
    hand-inspecting transcripts. A copy-paste starting point for this lives
    at [`templates/evals/`](../templates/evals/README.md) — it's a template,
    not something wired into this repo's own CI, because scoring real output
    means calling a real model with your own API key, and this repo has no
    model credentials to run it with. See that folder's README for the
    eval-gated self-improvement loop this is meant to grow into.
  - **A feedback loop from harness-brain** — `commit-brain-agent` already
    writes a dated, human-readable log of what every agent did and why (see
    the sibling [harness-brain](https://github.com/exponen-agi/harness-brain)
    repo). That log is a ready-made source of real-world successes and
    failures. **`harness lessons`** now mines it: see
    [Learning from history](#learning-from-history-harness-lessons) below.

### Guides and sensors: a map of every check

Industry write-ups on *harness engineering* (for example
[Böckeler on martinfowler.com, 2026](https://martinfowler.com/articles/harness-engineering.html))
sort every part of a harness into two groups. It is a useful way to see what
your factory covers:

- **Guide** = steers the AI **before** it acts (instructions, specs, the
  right skills and tools).
- **Sensor** = checks the result **after** it acts (tests, reviews, evals).

Each check is also either **computational** (plain code: fast, free, same
answer every time, so run it on every change) or **inferential** (an AI model
judges: slower, costs tokens, can vary, so run it where it adds the most).

```mermaid
flowchart LR
  subgraph G[Guides - before the AI acts]
    G1[AGENTS.md + .subagents/*.yaml]
    G2[harness-init-agent]
    G3[spec-author-agent]
    G4[skills-router-agent]
    G5[mcp-router-agent]
  end
  subgraph S[Sensors - after the AI acts]
    S1[verifier-agent<br/>runs tests]
    S2[drift-reviewer-agent<br/>AI review]
    S3[dependency-audit-agent]
    S4[eval:agents + Agent Skills check<br/>+ build snapshot]
    S5[Promptfoo eval gate]
  end
  G --> W((AI does<br/>the work)) --> S
  S -->|commit-brain-agent logs result| B[(harness-brain)]
  B -->|harness lessons| G
```

When each agent runs is listed in the [roster table](#3-the-v1-agent-roster)
and by `harness explain`; this table only shows what *kind* of check it is.

| Check | Guide or sensor | Computational or inferential |
|---|---|---|
| **AGENTS.md** and **.subagents/\*.yaml** | Guide | — (text the AI reads every session) |
| **harness-init-agent** | Guide | Inferential |
| **spec-author-agent** | Guide | Inferential |
| **skills-router-agent**, **mcp-router-agent** | Guide | Inferential |
| **verifier-agent** | Sensor | Computational (runs your tests) |
| **test-author-agent** | Helper the verifier calls to fill test gaps | Inferential |
| **drift-reviewer-agent** | Sensor | Inferential |
| **dependency-audit-agent** | Sensor | Mostly computational |
| **eval:agents**, Agent Skills check, build snapshot | Sensor (every PR in CI, macOS/Linux/Windows) | Computational |
| **Promptfoo eval gate** | Sensor (PRs that change agents; needs an API key) | Inferential |
| **commit-brain-agent** + `harness lessons` | Memory: feeds the next guide change | Inferential + computational |

**Rule of thumb for small teams:** add a cheap computational sensor first
(a test, a lint, a schema check). Add an inferential one (an AI reviewer, a
paid eval) only when a computational check cannot see the problem. When the
same mistake happens twice, fix the *guide* (the spec or `AGENTS.md`) so it
cannot happen again; `harness lessons` helps you find those repeats.

### The whole quality loop on one page

```mermaid
flowchart LR
    E["You edit an agent spec\n(.subagents/*.yaml)"] --> F["Free checks, no key\nnpm run eval:agents -- --strict\nnpm test (golden build)"]
    F -->|pass| P["Paid checks, your own key\nPromptfoo scenarios\n(templates/evals/eval-gate.example.yml)"]
    F -->|fail| E
    P -->|all scenarios pass| M["Merge"]
    P -->|a scenario fails| E
    M --> R["Agent runs for real\n(commit / check / on demand)"]
    R -->|"agent made a mistake"| L["Ratchet: add a scenario\nor a prompt rule for it"]
    L --> E
```

Every real mistake becomes one new test scenario or one new prompt rule, so
the same mistake cannot come back. A ready-to-copy GitHub Actions gate for the
paid step is in [`templates/evals/eval-gate.example.yml`](../templates/evals/eval-gate.example.yml).
It skips safely when no API key is set, uses read-only permissions, and has a
time limit so a stuck run cannot burn money.

**Why the versions are pinned.** The paid step holds your API key. In 2026,
security audits found many malicious agent skills and MCP servers, so we never
run `@latest` there. Every `npx` call in `templates/evals/` uses an exact
version (`promptfoo@0.124.1`), and a test fails if one is not pinned. To
upgrade, change the number in a normal pull request that people can review.

Until then, `npm run eval:agents` is the cheapest, most reliable thing a small
team can lean on: it's checked into CI, requires no extra account or API key,
and fails loudly and specifically instead of shipping a broken agent quietly.

### Learning from history (`harness lessons`)

Every commit gets a log entry in harness-brain, and every entry has a
**Flags / to-dos** line. If the *same* to-do shows up in two or more
different commits, the team keeps re-learning it. That is a lesson worth
writing down once, as a rule.

```bash
harness lessons                      # uses HARNESS_BRAIN_PATH or .harness/config.yaml
harness lessons --brain ../harness-brain --min 3
harness lessons --json               # for scripts and CI
harness lessons --propose lessons-proposal.md   # also write a draft for your PR
```

`--propose <file>` saves the time between "we found a lesson" and "we have a
rule". It writes ONE Markdown file with the evidence for each lesson and three
paste-ready snippets: **A.** an `AGENTS.md` line, **B.** an agent prompt rule,
**C.** a Promptfoo eval scenario. You keep the ones you want, delete the file,
and open a pull request. If no lesson repeats, no file is written. The
command works the same on macOS, Linux and Windows (the path can use `/` or
`\` on Windows).

```text
Repeated lessons (each seen in 2+ different commits):

1. Remove the /v1 route after the sunset window  (2 commits)
   - brain-1/ledger-api/26-06-07-HAR.md @ 7f3a9c1: Remove the /v1 route after the sunset window
   - brain-1/ledger-web/26-06-07-HAR.md @ b21e0d4: Remove the /v1 fallback shim post-sunset
```

```mermaid
flowchart LR
    C["git commit"] --> B["commit-brain-agent<br/>writes a log entry"]
    B --> L["harness lessons<br/>finds repeated to-dos"]
    L --> H{"A person decides:<br/>worth a rule?"}
    H -->|yes| R["Add ONE rule:<br/>AGENTS.md, agent prompt,<br/>or eval scenario"]
    H -->|no| X["Ignore it"]
    R --> PR["Pull request<br/>+ eval:agents in CI"]
    PR --> C
```

Three rules keep this safe:

1. **It only reads.** `harness lessons` never edits the brain, a spec or a
   prompt. The only file it can write is the draft you name with
   `--propose`. Exit code is always `0`: a lesson is a suggestion, not an
   error.
2. **Each lesson shows where it came from** (file and commit SHA), so a
   reviewer can check the evidence.
3. **A lesson becomes a rule only through a reviewed pull request**, with the
   same free checks as any other spec change. No agent rewrites its own
   instructions without a person saying yes.

The matching is simple word overlap, with no AI model and no network, so it
gives the same answer on every machine. It can miss a repeat that uses very
different words; it will never invent one that is not in your logs.

## 6. Running any of this on Mac, Windows, or Linux

Everything described on this page — `harness build-agents`, `harness init`,
`npm run eval:agents`, the CI checks — is plain Node.js and runs identically
on macOS, Linux, and Windows. A couple of specific notes:

- **The `on_commit` git hook** Harness installs starts with `#!/bin/sh`. That
  looks like a Unix-only shebang, but it isn't: Git for Windows ships its own
  bundled `sh.exe` (Git Bash), and Git always runs hook scripts through it —
  even on Windows, even if you never open a terminal yourself. You don't need
  WSL or a separate shell install for this to work.
- **Windows PATH issues with global npm installs** are the single most common
  install-time snag — see the Troubleshooting section of the
  [README](../README.md) for the exact fix if `harness` isn't found after
  installing.
- Every script under `scripts/` in this repo (`eval-agents.mjs`,
  `check-brain-template.mjs`, `prepare.mjs`) is plain Node, no Bash-only
  syntax, no `chmod +x` required — run any of them through its `npm run`
  script (e.g. `npm run eval:agents`) and it works identically on any OS.
  `eval-agents.mjs` specifically imports the agent schema straight from
  `src/` (not the compiled `dist/`) so it always checks against the code
  that's about to ship, which means it needs `tsx` rather than plain `node`
  — `npm run eval:agents` already wires that up.
- Our own CI (`.github/workflows/ci.yml`) runs the full test/lint/build/eval
  chain on `ubuntu-latest`, `macos-latest`, *and* `windows-latest` for every
  pull request — so "works on my machine" gets caught before it ships.
- **`npm run verify:dist`** rebuilds and fails if the committed `dist/`
  doesn't match — this one runs Linux-only in CI (see the comment on the
  `dist-integrity` job in `ci.yml`), because comparing a fresh build against
  a git checkout with `git status` is exactly the kind of check that can
  misreport a false difference on Windows over a line-ending rewrite, the
  same class of bug the sibling harness-brain repo already hit and fixed in
  its own entry validator.

## 7. This isn't just us

If "factories as code" sounds like a niche idea Harness Stack invented, it
isn't — naming it helps, but every piece of it is something the wider
industry is converging on independently, as of late 2025 / 2026:

- **Agents defined as versioned, declarative files** — the same shape as
  this repo's `.subagents/*.yaml` — is what Harness (the CI/CD vendor,
  unrelated name, same idea) calls an "Agent Development Lifecycle," and
  what a growing list of coding tools (Claude Code, Cursor, Codex, Copilot,
  Aider, Windsurf, Zed and others) read from a shared, cross-tool
  [`AGENTS.md`](https://agents.md/) convention rather than each inventing
  their own format.
- **"Harness" as a term for everything around the model** — prompts, tools,
  permissions, memory, verification — is standard industry usage, not a
  metaphor unique to this project; see
  [`ai-boost/awesome-harness-engineering`](https://github.com/ai-boost/awesome-harness-engineering)
  for a good survey of the discipline. It's worth being precise about *which*
  "harness" is meant, though, since the word now covers two different things:
  Harness (the CI/CD vendor)'s **Agent DLC** product, and the more general
  discipline of **harness engineering** — usually split into the *inner
  harness* (what ships built into your AI coding tool) and the *outer
  harness* (the rules files, checks, review agents, and pipelines your team
  owns on top of it). Harness Stack is an outer-harness compiler in that
  sense: it never touches the model itself, only the versioned files around
  it.
- **A shared, cross-tool `AGENTS.md`** is no longer a niche convention — by
  2026 it's read by most mainstream coding agents (Claude Code, Cursor,
  Codex, Copilot, Gemini CLI, Aider, Windsurf, Zed, and others), which is
  exactly the kind of N-tools-one-file problem `harness build-agents`
  already solves for `.subagents/*.yaml`. In December 2025 the format itself
  was donated to the Linux Foundation's new **Agentic AI Foundation**
  (co-founded by OpenAI, with Google/Cursor/Factory among the other
  contributors) — by then over 60,000 open-source projects had already
  adopted it. That's a useful data point if you're deciding whether to trust
  a plain `AGENTS.md` file over a proprietary one: it's now vendor-neutral by
  governance, not just by convention. And **Agent Skills** (the portable
  `SKILL.md` format this repo already emits for Cursor/Codex/Antigravity) has
  become a genuine cross-vendor standard rather than a single tool's
  extension point — further evidence that betting on plain, versioned files
  over any one vendor's proprietary format is the safer long-term default,
  not just this project's opinion.
- **Eval-gated changes as the safe way to let an agent improve itself** —
  a proposed change only ships once it beats a fixed, held-out set of
  scenarios — is the same pattern behind tools like
  [DSPy](https://dspy.ai/)'s prompt optimizers; §5's roadmap deliberately
  stops at that same gate rather than any open-ended, ungated
  "self-improvement."

The one-line takeaway: adopting this pattern isn't a bet on one vendor or one
model. It's a bet on plain, versioned, testable files — which is also why
none of this requires you to have any AI background to read or review.

## Who runs, and when? (`harness explain`)

You do not need to read the YAML to know when an agent runs. Ask Harness:

```bash
harness explain             # every agent
harness explain verifier    # one agent (name or short name)
```

Each agent has a **trigger**. Harness turns it into the real hook of your AI tool:

```mermaid
flowchart LR
    A["You: git commit"] --> B["on_commit<br/>git post-commit hook"]
    C["You: harness check / CI"] --> D["on_check<br/>drift + verifier in parallel"]
    E["New session"] --> F["on_init<br/>harness-init-agent"]
    G["You: /verify or plain words"] --> H["on_demand<br/>any agent"]
```

Same command on macOS, Linux and Windows (PowerShell or cmd).
