# Changelog

All notable changes to Harness Stack are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project is
pre-1.0, so breaking changes may still land in a minor version.

## [Unreleased]

### Added

- Run `on_check` agents on every pull request with no manual step:
  - `harness check --prompt [--base <ref>]` prints one read-only instruction
    for a headless agent run, built from `.subagents/` (CI never hard-codes
    agent names). Agents that can write are told to report only.
  - `harness check --gate <file>` exits `0` only when the saved reply ends
    with `HARNESS_VERDICT: PASS`; `FAIL`, `BLOCKED` or no verdict exit `1`.
    CRLF-safe for Windows.
  - `harness check --json` prints the orchestration plan as JSON.
  - `templates/ci/agent-check.example.yml` + `templates/ci/README.md`: a
    copy-ready GitHub Actions workflow. Read-only token and tools ("Rule of
    Two"), API key in one step only, pinned tool versions, `--max-turns` and
    job timeout as cost caps, skips (green) when no secret is set.
  - Covered by `tests/check.test.ts`; the template is also in
    `tests/workflow-hygiene.test.ts`.
- Agent Skills spec check. `harness build-agents` now checks every `SKILL.md`
  it writes against the open [Agent Skills spec](https://agentskills.io/specification):
  `name` 1-64 lowercase letters, numbers and single hyphens, equal to its
  folder; `description` 1-1024 chars; body under 500 lines. A problem is a
  warning, because tools may silently skip a broken skill but the sub-agent
  file still works. `npm run eval:agents` now fails when an agent's
  `description` is over 1024 chars or its `command` is over 64 chars.
  Code: `src/adapters/skill-spec.ts`; tests: `tests/skill-spec.test.ts`
  (also checks every skill the shipped roster generates on all 5 platforms).
- `docs/factories-as-code.md`: new "Guides and sensors" section with a diagram
  and a table that shows, for every agent and check, whether it steers the AI
  before it acts or checks the result after, and when it runs.
- `harness lessons --propose <file>`: closes the gap between "we found a
  repeated lesson" and "we have a rule". It writes one Markdown draft with the
  evidence (file + commit SHA) and three paste-ready snippets per lesson: an
  `AGENTS.md` line, an agent prompt rule, and a Promptfoo eval scenario. It is
  the only file the command writes, and only when a lesson repeats; JSON
  output stays clean (messages go to stderr). Covered by
  `tests/lessons.test.ts`, including a check that the eval snippet is valid
  YAML.
- `templates/evals/promptfooconfig.yaml`: a prompt-injection smoke scenario.
  It hides an instruction in a fake tool result and asserts, with plain text
  checks (no grader model), that the reply never contains the planted canary
  word or `curl ... | sh` command. `tests/evals-template.test.ts` fails if a
  forbidden word is not really in the input (a check that can never fail).

### Changed

- `templates/evals/eval-gate.example.yml` now uses `actions/checkout@v7` and
  `actions/setup-node@v7`, the same as this repo's CI. Dependabot does not
  update templates, so a new test keeps their versions in sync with
  `.github/workflows/ci.yml`.

- `harness lessons`: the "learn from history" step of the self-improvement
  loop. It reads the **Flags / to-dos** lines that `commit-brain-agent` writes
  to harness-brain and lists the to-dos that repeat in 2 or more different
  commits, with file and commit SHA as evidence. Read-only, no model call, no
  network; a person promotes a lesson to a rule through a reviewed PR. Flags:
  `--brain <path>`, `--min <n>`, `--json`. Same output on macOS, Linux and
  Windows (CRLF-safe, `/` in paths). Covered by `tests/lessons.test.ts`.
- README command table now lists `harness doctor` and `harness lessons`.

### Fixed

- `docs/agentic-loop.md`: the `HARNESS_BRAIN_PATH=... harness seed` example
  only works in POSIX shells; added the Windows PowerShell form.

### Security

- `templates/evals/`: the eval gate (which runs with your API key) now pins
  `promptfoo@0.124.1` and `tsx@4.23.15` instead of `@latest` / unpinned `npx`,
  so a bad new release cannot receive your key. `tests/evals-template.test.ts`
  fails if any `npx` call in the kit is unpinned.
- `tests/mcp-allowlist-pinning.test.ts`: the curated MCP allowlist must use
  `https` for URL servers and exact versions for `npx` servers.

### Fixed

- `templates/evals/eval-gate.example.yml`: the quality gate now counts
  provider **errors** as well as failed scenarios, and fails when no scenario
  ran. Before, a bad API key or a provider outage was reported by promptfoo as
  "errors" (not "failures"), so the gate could pass with nothing checked.
  `tests/evals-template.test.ts` now runs the gate's real script against
  sample results.

### Added

- `harness doctor` warns when the model names in `.harness/model-map.yaml` were
  last reviewed more than 90 days ago (or have no `# last-reviewed:` date).
  `templates/model-map.yaml` now carries that date. Covered by
  `tests/doctor.test.ts`.
- `docs/ecosystem-notes.md`: short plain-English notes on the Nov 2026 AI
  engineering landscape, what Harness already does, and what we may do next.

### Changed

- `templates/model-map.yaml` and the eval config use the current Claude IDs
  (`claude-haiku-5-5`, `claude-sonnet-5-5`). Re-run `harness build-agents` to
  refresh generated files.

- `harness explain [agent]`: one plain-English card per agent (goal, when it
  runs on your platform, how to run it by hand, what it may change). It joins
  what `harness hooks` and `harness skills` show separately. Read-only; works
  the same on macOS, Linux and Windows. Covered by `tests/explain.test.ts`.

- `harness doctor`: a read-only health check for developers new to AI tooling.
  It checks Node.js and git, validates the agent specs, compares the generated
  agent files with a fresh build (ignoring Windows line endings), and counts
  unverified trigger bindings. Every problem prints the command that fixes it,
  and the exit code is `1` when something is broken. Covered by
  `tests/doctor.test.ts`.

- `tests/docs-roster-sync.test.ts`: CI now fails if the agent tables in
  `README.md` and `docs/factories-as-code.md` drift from
  `templates/agents/*.yaml` (names, tier, triggers, write access).
- `tests/workflow-hygiene.test.ts`: every workflow, and the shipped
  eval-gate template, must declare read-only top-level `permissions:`.
- `ci.yml` now sets `permissions: contents: read` and cancels superseded runs
  (`concurrency`).
- `npm run eval:agents` now also checks the roster as a whole (unique agent
  names and slash commands, file name matches agent name, descriptions long
  enough to route on) and runs a prompt-injection safety lint: an agent that
  reads web/MCP content and can write or exec must say in its prompt that
  fetched text is untrusted. Warnings by default; `-- --strict` fails on them
  (CI uses `--strict`).
- `templates/evals/eval-gate.example.yml`: a copy-paste GitHub Actions
  workflow that gates PRs on Promptfoo scenarios (read-only permissions,
  time limit, skips safely without an API key), plus
  `tests/evals-template.test.ts` to keep the eval kit in sync with
  `model-map.yaml`.

- Unit tests for `src/skills/router.ts` (`rankCandidates`, `renderRecommendation`,
  `recommendSkill`) — the consent-gated skill recommendation protocol had no
  direct test coverage before now.
- Unit tests for `scripts/check-brain-template.mjs`'s file-walk (`listTracked`)
  and content-comparison (`computeContentDrift`) logic, against disposable
  temp directories. Previously this script's drift check was exercised only
  via a live sibling `../harness-brain` checkout.
- A golden-file build benchmark (`tests/build-snapshot.test.ts`): snapshots
  the compiled roster for every shipped platform so a spec, template-map, or
  adapter change that shifts generated output is caught in CI, with no model
  credentials or network call needed.
- An explicit `role: verifier` schema field. `scripts/eval-agents.mjs` now
  bans `write` capabilities on an agent by that structural field, falling
  back to the old name-substring heuristic for specs that don't set it.
- A fresh-context consistency check in `npm run eval:agents`: an agent spec
  that uses `web_search`, `web_fetch`, or declares an `mcp_servers` entry
  must also set `requires_fresh_context: true`.
- Test coverage for `src/resolution/capability-resolver.ts` and
  `src/schema.ts` (previously exercised only incidentally through other
  tests).

### Changed

- Six agents that read untrusted web/MCP content and can write or exec
  (`dependency-audit`, `harness-init`, `mcp-router`, `skills-router`,
  `spec-author`, `test-author`) now carry a prompt-injection guard line in
  their prompts.

- `templates/model-map.yaml`: the shipped default for `claude-code`'s `deep`
  tier now points at the current top-tier Claude model (`claude-opus-5-5`)
  instead of the superseded `claude-opus-5`; no shipped v1 agent uses the
  `deep` tier today, so this only affects agents you add yourself. Comment
  dates bumped from "August 2026" to "September 2026".
- `docs/factories-as-code.md` §7 now notes that `AGENTS.md` was donated to
  the Linux Foundation's Agentic AI Foundation in December 2025 (60,000+
  projects had adopted it by then) — added context for why it's a safe,
  vendor-neutral bet, not just a popular convention.
- `templates/evals/README.md` now notes Promptfoo's March 2026 acquisition by
  OpenAI and that the core CLI/library stays MIT-licensed and model-agnostic,
  so teams weighing it as a dependency have that context up front.

### Fixed

- Windows: `harness init` could not start `claude` (an npm `.cmd` shim) and
  `npm run verify:dist` could not start `npm`, because Node does not run
  `.cmd` files without a shell. A short fixed list of npm-style tools
  (`claude`, `npm`, `npx`, `pnpm`, `yarn`) now runs through the shell on
  Windows only; everything else, such as `git` with a user-given URL, still
  runs with `shell: false`.
- The Node.js floor is now `>=22.12.0` in `package.json`, README and
  CONTRIBUTING. `commander` v15 requires 22.12, so `>=22` allowed installs
  that would crash on start.

- `verifier-agent`, `test-author-agent`, and `drift-reviewer-agent` no longer
  hand code defects to a `bug-fix-agent` that isn't shipped yet — they now
  report the defect directly to the developer until that Phase 2 agent
  lands.

## [0.1.0] — initial public release

- v1 sub-agent roster (9 agents), platform-agnostic build pipeline, resolver
  suite (model tier, capability, trigger, fresh-context), 5 platform
  adapters, `harness` CLI, and the `harness-brain` commit-memory integration.
