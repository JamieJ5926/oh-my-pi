/**
 * Failure mode: a child widens its own tool list beyond the parent's restriction.
 *
 * The parent session is restricted (`restrictToolNames: true`) and its enabled tools
 * form the ceiling below. The subagent executor rebuilds the child's `toolNames` from
 * the agent definition on every spawn (auto-adding `task` for `spawns`, expanding `exec`
 * to `bash`). The ceiling must be applied to that list, so a definition cannot grant a
 * tool the parent does not have. Regression guard for issue #11032.
 */
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { AgentDefinition } from "@oh-my-pi/pi-coding-agent/task/types";
import { spawnWith, taskAgent } from "./helpers/ucodingagen9";

afterEach(() => {
	vi.restoreAllMocks();
});

// The parent's enabled tools. Note: no `task`, no `bash`, no `web_search`.
const parentCeiling = ["read", "edit", "write", "grep", "glob", "eval", "todo"];

// `yield` is the required result tool every restricted child keeps; it is not a widening.
function toolsOutsideCeiling(toolNames: readonly string[] | undefined): string[] {
	return (toolNames ?? []).filter(name => name !== "yield" && !parentCeiling.includes(name));
}

describe("restricted subagent tool ceiling (issue #11032)", () => {
	it("does not add tools outside the parent's ceiling for a web_search agent with spawns", async () => {
		const agent: AgentDefinition = { ...taskAgent, tools: ["web_search", "yield"], spawns: ["scout"] };

		const { result, forwarded } = await spawnWith({
			agent,
			restrictToolNames: true,
			parentToolCeiling: parentCeiling,
		});

		expect(result.exitCode).toBe(0);
		expect(forwarded?.restrictToolNames).toBe(true);
		expect(forwarded?.toolNames).toBeDefined();
		expect(toolsOutsideCeiling(forwarded?.toolNames)).toEqual([]);
	});

	it("does not add bash when an exec agent runs under the parent's ceiling", async () => {
		const agent: AgentDefinition = { ...taskAgent, tools: ["exec"] };

		const { result, forwarded } = await spawnWith({
			agent,
			restrictToolNames: true,
			parentToolCeiling: parentCeiling,
		});

		expect(result.exitCode).toBe(0);
		expect(forwarded?.restrictToolNames).toBe(true);
		expect(forwarded?.toolNames).toBeDefined();
		expect(toolsOutsideCeiling(forwarded?.toolNames)).toEqual([]);
	});
});
