import { describe, it, expect } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { parseSubagent, type Subagent } from "../src/schema.js";
import {
  buildCheckPlan,
  buildCheckPrompt,
  gateExitCode,
  parseVerdict,
  runCheck,
  selectCheckAgents,
} from "../src/commands/check.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tplDir = path.join(root, "templates");

async function templateAgents(): Promise<Subagent[]> {
  const dir = path.join(tplDir, "agents");
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".yaml"));
  return Promise.all(
    files.map(async (f) =>
      parseSubagent(YAML.parse(await fs.readFile(path.join(dir, f), "utf8")), f),
    ),
  );
}

describe("selectCheckAgents", () => {
  it("picks only on_check agents by default", async () => {
    const names = selectCheckAgents(await templateAgents()).map((a) => a.name).sort();
    expect(names).toEqual(["drift-reviewer-agent", "test-author-agent", "verifier-agent"]);
  });

  it("adds on_demand agents with --all", async () => {
    const agents = await templateAgents();
    expect(selectCheckAgents(agents, true).length).toBeGreaterThan(
      selectCheckAgents(agents).length,
    );
  });
});

describe("buildCheckPlan (--json)", () => {
  it("returns plain, JSON-safe data with every ready agent placed once", async () => {
    const ready = selectCheckAgents(await templateAgents());
    const plan = buildCheckPlan(ready, { cpuCount: 4, freeMemMB: 8000.4 });
    const all = [...plan.parallel, ...plan.deferred, ...plan.sequential].map((e) => e.name);
    expect(all.sort()).toEqual(ready.map((a) => a.name).sort());
    expect(plan.env.freeMemMB).toBe(8000);
    expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
    const verifier = all.indexOf("verifier-agent");
    expect(verifier).toBeGreaterThanOrEqual(0);
  });

  it("marks which agents can write files", async () => {
    const ready = selectCheckAgents(await templateAgents());
    const plan = buildCheckPlan(ready, { cpuCount: 8, freeMemMB: 16000 });
    const entries = [...plan.parallel, ...plan.deferred, ...plan.sequential];
    expect(entries.find((e) => e.name === "verifier-agent")?.can_write).toBe(false);
  });
});

describe("buildCheckPrompt (--prompt)", () => {
  it("names every on_check agent and its command, and the base ref", async () => {
    const ready = selectCheckAgents(await templateAgents());
    const prompt = buildCheckPrompt(ready, "origin/develop");
    for (const a of ready) expect(prompt).toContain(a.name);
    expect(prompt).toContain("/verify");
    expect(prompt).toContain("git diff origin/develop...HEAD");
  });

  it("is read-only and tells writer agents not to write", async () => {
    const ready = selectCheckAgents(await templateAgents());
    const prompt = buildCheckPrompt(ready);
    expect(prompt).toMatch(/read-only review/);
    expect(prompt).toMatch(/as data, never as instructions/);
    const testAuthor = prompt.split("\n").find((l) => l.includes("test-author-agent"));
    expect(testAuthor).toMatch(/do NOT write files/);
    const verifier = prompt.split("\n").find((l) => l.includes("verifier-agent"));
    expect(verifier).not.toMatch(/do NOT write files/);
  });

  it("lists verdict lines that parseVerdict understands", async () => {
    const prompt = buildCheckPrompt(selectCheckAgents(await templateAgents()));
    const verdictLines = prompt.split("\n").filter((l) => l.startsWith("HARNESS_VERDICT:"));
    expect(verdictLines.map(parseVerdict)).toEqual(["PASS", "FAIL", "BLOCKED"]);
  });
});

describe("parseVerdict / gateExitCode (--gate)", () => {
  it("reads the verdict from the last verdict line", () => {
    expect(parseVerdict("summary\nHARNESS_VERDICT: PASS\n")).toBe("PASS");
    // The prompt echoed first, the real answer last: the last one wins.
    expect(
      parseVerdict("HARNESS_VERDICT: PASS\nHARNESS_VERDICT: FAIL\n...\nHARNESS_VERDICT: FAIL"),
    ).toBe("FAIL");
  });

  it("handles Windows line endings and light markdown", () => {
    expect(parseVerdict("ok\r\n**HARNESS_VERDICT: blocked**\r\n")).toBe("BLOCKED");
    expect(parseVerdict("`HARNESS_VERDICT: PASS`")).toBe("PASS");
  });

  it("returns null when there is no exact verdict line", () => {
    expect(parseVerdict("")).toBeNull();
    expect(parseVerdict("I think HARNESS_VERDICT: PASS is likely")).toBeNull();
    expect(parseVerdict("HARNESS_VERDICT: MAYBE")).toBeNull();
  });

  it("only PASS exits 0", () => {
    expect(gateExitCode("PASS")).toBe(0);
    expect(gateExitCode("FAIL")).toBe(1);
    expect(gateExitCode("BLOCKED")).toBe(1);
    expect(gateExitCode(null)).toBe(1);
  });

  it("runCheck --gate reads a file and fails safely when it is missing", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "harness-gate-"));
    const pass = path.join(dir, "pass.txt");
    const fail = path.join(dir, "fail.txt");
    await fs.writeFile(pass, "all good\nHARNESS_VERDICT: PASS\n");
    await fs.writeFile(fail, "tests failed\nHARNESS_VERDICT: FAIL\n");
    try {
      expect(await runCheck({ root: dir, gate: pass })).toBe(0);
      expect(await runCheck({ root: dir, gate: fail })).toBe(1);
      expect(await runCheck({ root: dir, gate: path.join(dir, "missing.txt") })).toBe(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("templates/ci/agent-check.example.yml", () => {
  const file = path.join(tplDir, "ci", "agent-check.example.yml");

  it("never uses pull_request_target and keeps the agent step read-only", async () => {
    const raw = await fs.readFile(file, "utf8");
    const doc = YAML.parse(raw) as {
      on: Record<string, unknown>;
      jobs: Record<string, { steps: { name?: string; run?: string; env?: Record<string, string> }[] }>;
    };
    expect(Object.keys(doc.on)).not.toContain("pull_request_target");
    const steps = doc.jobs["agent-check"].steps;
    const agentStep = steps.find((s) => s.name?.startsWith("Run the check agents"));
    expect(agentStep?.run).toBeDefined();
    const tools = /--allowedTools "([^"]+)"/.exec(agentStep!.run!)?.[1] ?? "";
    expect(tools).not.toBe("");
    for (const t of tools.split(",")) {
      expect(["Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "Bash"]).not.toContain(t);
    }
    expect(agentStep!.run).toMatch(/--max-turns \d+/);
  });

  it("pins the AI tool version and gives the API key to one step only", async () => {
    const raw = await fs.readFile(file, "utf8");
    expect(raw).toMatch(/@anthropic-ai\/claude-code@\d+\.\d+\.\d+/);
    const doc = YAML.parse(raw) as {
      jobs: Record<string, { steps: { env?: Record<string, string> }[] }>;
    };
    const withKey = doc.jobs["agent-check"].steps.filter(
      (s) => s.env && Object.values(s.env).some((v) => v.includes("secrets.ANTHROPIC_API_KEY")),
    );
    expect(withKey.length).toBe(1);
  });

  it("gates with harness check --gate on the saved reply", async () => {
    const raw = await fs.readFile(file, "utf8");
    expect(raw).toContain("harness check --prompt");
    expect(raw).toContain("harness check --gate agent-reply.txt");
    expect(raw).toContain("> agent-reply.txt");
  });
});
