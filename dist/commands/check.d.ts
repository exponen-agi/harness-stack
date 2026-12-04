import { type SchedulerEnv } from "../orchestrator/scheduler.js";
import { type Subagent } from "../schema.js";
export interface CheckOptions {
    root: string;
    all?: boolean;
    json?: boolean;
    prompt?: boolean;
    /** Git ref the change is compared against, used in the --prompt text. */
    base?: string;
    /** Path to a saved agent reply to gate on. */
    gate?: string;
}
/** Which agents a check runs: on_check, plus on_demand reviewers with --all. */
export declare function selectCheckAgents(agents: Subagent[], all?: boolean): Subagent[];
export interface CheckPlanEntry {
    name: string;
    command: string;
    priority: string;
    model_tier: string;
    can_write: boolean;
}
export interface CheckPlanJson {
    env: SchedulerEnv;
    max_by_cpu: number;
    parallel: CheckPlanEntry[];
    deferred: CheckPlanEntry[];
    sequential: CheckPlanEntry[];
}
/** The plan as plain data (what `--json` prints). */
export declare function buildCheckPlan(ready: Subagent[], env: SchedulerEnv): CheckPlanJson;
export declare const VERDICT_PREFIX = "HARNESS_VERDICT:";
export type Verdict = "PASS" | "FAIL" | "BLOCKED";
/**
 * The instruction a headless agent run receives. It is READ-ONLY on purpose:
 * in CI the run sees untrusted input (the PR diff) and holds a secret (the
 * model API key), so it must not also be able to change files or post
 * anywhere ("Rule of Two"). Agents that can write are told to report gaps
 * instead of fixing them.
 */
export declare function buildCheckPrompt(ready: Subagent[], base?: string): string;
/**
 * Find the verdict in an agent reply. The LAST verdict line wins (the prompt
 * itself may be echoed back first). Returns null when there is none.
 * Accepts Windows (CRLF) line endings and light markdown (`**`, backticks).
 */
export declare function parseVerdict(text: string): Verdict | null;
/** Exit code for a gate: 0 only for PASS. */
export declare function gateExitCode(verdict: Verdict | null): number;
export declare function runCheck(opts: CheckOptions): Promise<number>;
//# sourceMappingURL=check.d.ts.map