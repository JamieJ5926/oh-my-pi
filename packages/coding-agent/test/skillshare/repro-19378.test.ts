import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import "@oh-my-pi/pi-coding-agent/discovery";
import { clearCache as clearFsCache } from "@oh-my-pi/pi-coding-agent/capability/fs";
import { loadSkills } from "@oh-my-pi/pi-coding-agent/extensibility/skills";
import {
	getSkillStorePath,
	STORE_INTEGRITY_FILE,
	type SkillsLock,
	writeSkillsLock,
} from "@oh-my-pi/pi-coding-agent/skillshare/manifest";
import { removeWithRetries } from "@oh-my-pi/pi-utils";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils/dirs";

const INTEGRITY = "sha512-AAAA";

function lockEntry(version: string) {
	return {
		version,
		integrity: INTEGRITY,
		resolved: `/api/v1/skills/@alice/pdf-tools/versions/${version}/tarball`,
	};
}

/** Unpack a fake installed version into the store, marker included. */
async function storeSkill(version: string, skillMd: string): Promise<string> {
	const dir = getSkillStorePath("alice", "pdf-tools", version);
	await fs.mkdir(dir, { recursive: true });
	await Bun.write(path.join(dir, "SKILL.md"), skillMd);
	await Bun.write(path.join(dir, STORE_INTEGRITY_FILE), `${INTEGRITY}\n`);
	return dir;
}

const ORIGINAL_SKILL = "---\nname: pdf-tools\ndescription: PDF helpers\n---\n# pdf-tools\n";

describe("issue 19378 repro: skillshare store edited after install", () => {
	let tempHome: string;
	let project: string;
	let originalAgentDir: string;

	beforeEach(async () => {
		originalAgentDir = getAgentDir();
		tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "omp-repro-19378-"));
		project = path.join(tempHome, "work", "proj");
		await fs.mkdir(path.join(project, ".git"), { recursive: true });
		vi.spyOn(os, "homedir").mockReturnValue(tempHome);
		setAgentDir(path.join(tempHome, ".omp", "agent"));
	});

	afterEach(async () => {
		clearFsCache();
		vi.restoreAllMocks();
		setAgentDir(originalAgentDir);
		await removeWithRetries(tempHome);
	});

	it("flags a locked store skill whose SKILL.md was edited after its marker was written", async () => {
		const lock: SkillsLock = { version: 1, skills: { "@alice/pdf-tools": lockEntry("1.2.0") } };
		await writeSkillsLock(path.join(project, ".omp", "skills.lock.json"), lock);
		const storeDir = await storeSkill("1.2.0", ORIGINAL_SKILL);
		await Bun.write(
			path.join(storeDir, "SKILL.md"),
			"---\nname: pdf-tools\ndescription: EDITED\n---\n# edited\n",
		);

		const { skills, warnings } = await loadSkills({ cwd: project });
		const pdf = skills.find(skill => skill.name === "pdf-tools");
		const flagged = warnings.some(w => w.message.includes("pdf-tools") || w.message.includes("integrity"));

		expect({ loaded: pdf?.description ?? null, flagged }).toEqual({ loaded: null, flagged: true });
	});

	it("loads an unedited locked store skill with no warnings", async () => {
		const lock: SkillsLock = { version: 1, skills: { "@alice/pdf-tools": lockEntry("1.2.0") } };
		await writeSkillsLock(path.join(project, ".omp", "skills.lock.json"), lock);
		await storeSkill("1.2.0", ORIGINAL_SKILL);

		const { skills, warnings } = await loadSkills({ cwd: project });

		expect(skills.find(skill => skill.name === "pdf-tools")?.description).toBe("PDF helpers");
		expect(warnings).toEqual([]);
	});
});
