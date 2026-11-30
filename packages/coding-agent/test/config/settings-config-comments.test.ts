import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { YAML } from "bun";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { reconcileYamlConfig } from "@oh-my-pi/pi-coding-agent/config/yaml-reconcile";
import { cfgThemeDark } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { useSettingsSandbox } from "../helpers/tcodingagen35-settings";

// A hand-maintained config: comments document the choices, quoted scalars and blank lines are part of the file.
const HAND_WRITTEN = `# omp global config, hand maintained
# fallback ladder documented below
modelRoles:
  default: openai/gpt-5-codex   # daily driver

# deny floor, keep in step with dotfiles
bash:
  patterns:
    - match: "git push --force*"
      approval: deny
`;

describe("Settings config.yml writes keep the user's text", () => {
	const box = useSettingsSandbox();

	async function loadHandWritten(): Promise<Settings> {
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, HAND_WRITTEN);
		return Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
	}

	it("keeps the file byte for byte when the role is picked again unchanged", async () => {
		const settings = await loadHandWritten();
		settings.setModelRole("default", "openai/gpt-5-codex");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(HAND_WRITTEN);
	});

	it("changes only the value of the picked role and keeps its inline comment", async () => {
		const settings = await loadHandWritten();
		settings.setModelRole("default", "anthropic/claude-fable-5-1");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(
			HAND_WRITTEN.replace("openai/gpt-5-codex   # daily driver", "anthropic/claude-fable-5-1   # daily driver"),
		);
	});

	it("adds one role and leaves comments, quoting and blank lines in place", async () => {
		const settings = await loadHandWritten();
		settings.setModelRole("smol", "anthropic/claude-haiku-4-5");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(
			HAND_WRITTEN.replace(
				"  default: openai/gpt-5-codex   # daily driver\n",
				"  default: openai/gpt-5-codex   # daily driver\n  smol: anthropic/claude-haiku-4-5\n",
			),
		);
	});

	it("fills an empty role without gluing the value to its colon or comment", async () => {
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, "modelRoles:\n  default:   # pick one\n  smol: anthropic/claude-haiku-4-5\n");
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setModelRole("default", "openai/gpt-5-codex");
		await settings.flush();

		const text = fs.readFileSync(box.configPath, "utf8");
		expect(YAML.parse(text)).toEqual({
			modelRoles: { default: "openai/gpt-5-codex", smol: "anthropic/claude-haiku-4-5" },
		});
		expect(text).toContain("# pick one");
	});

	it("keeps a block scalar and the key after it intact when another role is written", async () => {
		const notes = "notes: |\n  keep this\n  as written\nmodelRoles:\n  default: openai/gpt-5-codex\n";
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, notes);
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setModelRole("default", "anthropic/claude-fable-5-1");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(
			notes.replace("openai/gpt-5-codex", "anthropic/claude-fable-5-1"),
		);
	});

	it("keeps the comments of a project config.yml when a project role is written", async () => {
		const projectFile = path.join(box.cwd, ".omp", "config.yml");
		fs.mkdirSync(path.dirname(projectFile), { recursive: true });
		fs.writeFileSync(projectFile, "# project pins\nmodelRoles:\n  default: openai/gpt-5-codex   # keep\n");
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setProjectModelRole("smol", "anthropic/claude-haiku-4-5");
		await settings.flush();

		expect(fs.readFileSync(projectFile, "utf8")).toBe(
			"# project pins\nmodelRoles:\n  default: openai/gpt-5-codex   # keep\n  smol: anthropic/claude-haiku-4-5\n",
		);
	});

	it("removes the key of an unset role and keeps the comments around it", async () => {
		const text =
			"# keep me\nmodelRoles:\n  default: openai/gpt-5-codex   # daily\n  smol: anthropic/claude-haiku-4-5\n";
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, text);
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setModelRole("smol", undefined);
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(
			"# keep me\nmodelRoles:\n  default: openai/gpt-5-codex   # daily\n",
		);
	});

	it("keeps the comments of a legacy queueMode file when a role is picked", async () => {
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(
			box.configPath,
			"# legacy\nqueueMode: all   # old name\nmodelRoles:\n  default: openai/gpt-5-codex\n",
		);
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setModelRole("default", "anthropic/claude-fable-5-1");
		await settings.flush();

		const written = fs.readFileSync(box.configPath, "utf8");
		expect(written).toContain("# legacy");
		expect(YAML.parse(written)).toEqual({
			steeringMode: "all",
			modelRoles: { default: "anthropic/claude-fable-5-1" },
		});
	});

	it("writes a file whose alias reads an anchored value as the settings layer reads it", async () => {
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, "modelRoles:\n  default: &chosen openai/gpt-5-codex\n  smol: *chosen\n");
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setModelRole("default", "anthropic/claude-fable-5-1");
		await settings.flush();

		expect(YAML.parse(fs.readFileSync(box.configPath, "utf8"))).toEqual({
			modelRoles: { default: "anthropic/claude-fable-5-1", smol: "openai/gpt-5-codex" },
		});
	});

	it("appends a top-level setting and keeps every existing line", async () => {
		const settings = await loadHandWritten();
		cfgThemeDark.set(settings, "titanium");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(`${HAND_WRITTEN}theme:\n  dark: titanium\n`);
	});

	it("keeps the comments of a file that holds only comments when a setting is written", async () => {
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, "# only comments\n# second line\n");
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		cfgThemeDark.set(settings, "titanium");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(
			"# only comments\n# second line\ntheme:\n  dark: titanium\n",
		);
	});

	it("keeps the comments of a file with an anchor when an unrelated setting is written", async () => {
		const anchored =
			"# pinned by hand\nmodelRoles:\n  default: &chosen openai/gpt-5-codex\n  smol: *chosen\n# keep\nbash:\n  patterns: []  # none yet\n";
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, anchored);
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		cfgThemeDark.set(settings, "titanium");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(`${anchored}theme:\n  dark: titanium\n`);
	});

	it("keeps CRLF line endings on a key appended to a CRLF file", async () => {
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, "modelRoles:\r\n  default: openai/gpt-5-codex\r\n");
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setModelRole("smol", "anthropic/claude-haiku-4-5");
		await settings.flush();

		expect(fs.readFileSync(box.configPath, "utf8")).toBe(
			"modelRoles:\r\n  default: openai/gpt-5-codex\r\n  smol: anthropic/claude-haiku-4-5\r\n",
		);
	});

	it("keeps a byte-order mark and reads the file back after a key is appended", async () => {
		fs.mkdirSync(box.agentDir, { recursive: true });
		fs.writeFileSync(box.configPath, "\uFEFFmodelRoles:\n  default: openai/gpt-5-codex\n");
		const settings = await Settings.loadIsolated({ agentDir: box.agentDir, cwd: box.cwd });
		settings.setModelRole("smol", "anthropic/claude-haiku-4-5");
		await settings.flush();

		expect(YAML.parse(fs.readFileSync(box.configPath, "utf8"))).toEqual({
			modelRoles: { default: "openai/gpt-5-codex", smol: "anthropic/claude-haiku-4-5" },
		});
	});
});

describe("reconcileYamlConfig keeps the text the user wrote", () => {
	it("keeps the trailing blank lines of a new keep-chomped block scalar", () => {
		const text = reconcileYamlConfig("a: 1\n", { a: 1, notes: "one\ntwo\n\n" });

		expect(YAML.parse(text)).toEqual({ a: 1, notes: "one\ntwo\n\n" });
	});

	it("keeps a key written as a number and as a string apart when a later key is rewritten", () => {
		// The list turns into a scalar, which the text splice refuses, so the document API rewrites the keys.
		const text = reconcileYamlConfig('1: one\n"1": two\nlist: [a]\n', { "1": "three", list: "b" });

		expect(YAML.parse(text)).toEqual({ "1": "three", list: "b" });
	});

	it("rewrites an array in place, keeping the indentation and comments around it", () => {
		const source = "# top\nlist:\n    - a\n    - b\nnested:\n    deep: 1  # keep\n";
		const text = reconcileYamlConfig(source, { list: ["a", "c"], nested: { deep: 1 } });

		expect(text).toBe("# top\nlist:\n    - a\n    - c\nnested:\n    deep: 1  # keep\n");
	});

	it("keeps a byte-order mark out of the indentation of a key appended after it", () => {
		const text = reconcileYamlConfig("\uFEFFa: 1\nb: 2\n", { a: 1, b: 2, c: 3 });

		expect(YAML.parse(text)).toEqual({ a: 1, b: 2, c: 3 });
	});

	it("keeps the comment of a block sequence item when the sequence changes", () => {
		const text = reconcileYamlConfig("list:\n  - a # keep this comment\n  - b\nother: 1\n", {
			list: ["a", "c"],
			other: 1,
		});

		expect(text).toBe("list:\n  - a # keep this comment\n  - c\nother: 1\n");
	});

	it("keeps a byte-order mark when a write goes through the document API", () => {
		const text = reconcileYamlConfig("\uFEFFlist: [a]\n", { list: ["b"] });

		expect(text.startsWith("\uFEFF")).toBe(true);
		expect(YAML.parse(text)).toEqual({ list: ["b"] });
	});

	it("keeps the comment of a file that holds only a document marker", () => {
		expect(reconcileYamlConfig("# c\n---\n", { a: 1 })).toBe("# c\n---\na: 1\n");
	});

	it("keeps a byte-order mark when the first key is removed", () => {
		const text = reconcileYamlConfig("\uFEFFa: 1\nb: 2\n", { b: 2 });

		expect(text.startsWith("\uFEFF")).toBe(true);
		expect(YAML.parse(text)).toEqual({ b: 2 });
	});

	it("reads a multi-line string written into a CRLF file back as it was written", () => {
		const source = "b: 'line one\r\n\r\n  line two\r\n\r\n  '\r\nc: 1\r\n";
		const text = reconcileYamlConfig(source, { b: "line one\n\nline two\n\n", c: ["x"] });

		expect(YAML.parse(text)).toEqual({ b: "line one\n\nline two\n\n", c: ["x"] });
	});

	it("keeps the comments of a file with a duplicate key when another key is changed", () => {
		const text = reconcileYamlConfig("a: 1\na: 2\nb: 3  # c\n", { a: 9, b: 3 });

		expect(text).toBe("a: 1\na: 9\nb: 3  # c\n");
	});
});
