import { afterAll, describe, expect, it } from "bun:test";
import { YAML } from "bun";
import { reconcileYamlConfig } from "@oh-my-pi/pi-coding-agent/config/yaml-reconcile";

// Generated matrix: every fixture x document variant x edit is one cell. The reader is Bun.YAML.parse. The expected
// value is the edit applied to what Bun reads from the source. Line ownership comes from the tags written below, never
// from the parser under test. A line tagged "keep" is never touched by an edit.

const BOM = "\uFEFF";
type Rec = Record<string, unknown>;
type Path = (string | number)[];

interface Line {
	text: string;
	owner: string;
	keep?: string;
}
interface Edit {
	name: string;
	kind: "noop" | "scalar" | "struct";
	/** Source owners this edit may change; "*" means the whole file is rewritten. */
	owners: string[];
	apply: (o: unknown) => unknown;
	/** Text that must survive the write, such as a comment after the changed value. */
	keep?: string[];
}
interface Fixture {
	name: string;
	lines: Line[];
	edits: Edit[];
	/** Whether the marker axis (`---`, `---`...`...`) applies to this fixture. */
	markers?: boolean;
}
interface Variant {
	label: string;
	eol: "\n" | "\r\n";
	bom: boolean;
	final: boolean;
	markers: "none" | "start" | "start-end";
}

const L = (text: string, owner: string, keep?: string): Line => ({ text, owner, keep });

function update(node: unknown, path: Path, fn: (n: unknown) => unknown): unknown {
	if (path.length === 0) return fn(node);
	const [head, ...rest] = path;
	if (Array.isArray(node)) {
		const copy = [...node];
		copy[head as number] = update(copy[head as number], rest, fn);
		return copy;
	}
	const entries: [string, unknown][] = [];
	for (const [k, v] of Object.entries(node as Rec)) {
		if (k !== String(head)) {
			entries.push([k, v]);
			continue;
		}
		const next = update(v, rest, fn);
		if (next !== undefined) entries.push([k, next]);
	}
	return Object.fromEntries(entries);
}

const at = (root: unknown, path: Path, fn: (n: unknown) => unknown): Rec => update(root, path, fn) as Rec;
const add = (root: unknown, parent: Path, key: string, value: unknown, index?: number): Rec =>
	at(root, parent, p => {
		const entries = Object.entries(p as Rec);
		entries.splice(index ?? entries.length, 0, [key, value]);
		return Object.fromEntries(entries);
	});
const del = (root: unknown, path: Path): Rec => at(root, path, () => undefined);
const set = (root: unknown, path: Path, value: unknown): Rec => at(root, path, () => value);

function edit(name: string, kind: Edit["kind"], owners: string[], apply: (o: unknown) => unknown): Edit {
	return { name, kind, owners, apply };
}
const NOOP = edit("no-op", "noop", [], o => o);

const STRINGS = ["a: b #c", "123", "true", "null", "", " leading", "#hash", "- dash", `it's "mixed"`];

const MAIN: Fixture = {
	name: "main",
	markers: true,
	lines: [
		L("# omp config, hand maintained", "keep"),
		L("modelRoles:  # roles", "modelRoles"),
		L("  # the planning model", "modelRoles"),
		L("  default: openai/gpt-5-codex   # daily driver", "modelRoles.default", "   # daily driver"),
		L('  smol: "anthropic/claude-haiku-4-5"', "modelRoles.smol"),
		L("  # end of roles", "modelRoles"),
		L("", "keep"),
		L("# deny floor, keep in step with dotfiles", "keep"),
		L("bash:", "bash"),
		L("  patterns:", "bash.patterns"),
		L("    # first item", "bash.patterns"),
		L('    - match: "git push --force*"   # dash line comment', "bash.patterns[0]"),
		L("      approval: deny", "bash.patterns[0].approval"),
		L("    # second item", "bash.patterns"),
		L('    - match: "npm publish"', "bash.patterns[1]"),
		L("      approval: ask", "bash.patterns[1].approval"),
		L("    - match: rm -rf", "bash.patterns[2]"),
		L("      approval: deny", "bash.patterns[2].approval"),
		L("tools:", "tools"),
		L("    # reads", "tools"),
		L("    - read   # reads files", "tools[0]"),
		L("    - edit   # edits", "tools[1]"),
		L("flow: {  a: [ 1,  2 ]  }   # flow tail", "flow"),
		L("notes: |", "notes"),
		L("  first line", "notes"),
		L("", "notes"),
		L("  second line", "notes"),
		L("single: 'it''s fine'", "single"),
		L("empty:   # filled later", "empty", "   # filled later"),
		L("last: plain", "last"),
		L("# end of file", "keep"),
	],
	edits: [
		NOOP,
		edit("default changed", "scalar", ["modelRoles.default"], o =>
			set(o, ["modelRoles", "default"], "openai/gpt-5.1"),
		),
		...STRINGS.map(s =>
			edit(`default = ${JSON.stringify(s)}`, "scalar", ["modelRoles.default"], o =>
				set(o, ["modelRoles", "default"], s),
			),
		),
		edit("default to number", "scalar", ["modelRoles.default"], o => set(o, ["modelRoles", "default"], 42)),
		edit("default to boolean", "scalar", ["modelRoles.default"], o => set(o, ["modelRoles", "default"], true)),
		edit("last to mapping", "struct", ["last"], o => set(o, ["last"], { k: 1 })),
		edit("last to multi-line", "struct", ["last"], o => set(o, ["last"], "line one\nline two")),
		edit("last changed", "scalar", ["last"], o => set(o, ["last"], "changed")),
		edit("bash mapping to scalar", "struct", ["bash"], o => set(o, ["bash"], "off")),
		edit("modelRoles emptied", "struct", ["modelRoles"], o => set(o, ["modelRoles"], {})),
		edit("key added last in modelRoles", "struct", [], o => add(o, ["modelRoles"], "zeta", "x")),
		edit("key added middle in modelRoles", "struct", [], o => add(o, ["modelRoles"], "mid", "x", 1)),
		edit("key added first in modelRoles", "struct", [], o => add(o, ["modelRoles"], "alpha", "x", 0)),
		edit("default removed (first key)", "struct", ["modelRoles.default"], o => del(o, ["modelRoles", "default"])),
		edit("smol removed (last key)", "struct", ["modelRoles.smol"], o => del(o, ["modelRoles", "smol"])),
		edit("modelRoles keys reordered", "struct", ["modelRoles"], o =>
			at(o, ["modelRoles"], p => Object.fromEntries(Object.entries(p as Rec).reverse())),
		),
		edit("top-level key added first", "struct", [], o => add(o, [], "first", 1, 0)),
		edit("top-level key added last", "struct", [], o => add(o, [], "zz", 1)),
		edit("top-level last removed", "struct", ["last"], o => del(o, ["last"])),
		edit("top-level modelRoles removed", "struct", ["modelRoles"], o => del(o, ["modelRoles"])),
		edit("item key changed", "scalar", ["bash.patterns[0].approval"], o =>
			set(o, ["bash", "patterns", 0, "approval"], "allow"),
		),
		edit("item key added", "struct", [], o => add(o, ["bash", "patterns", 0], "extra", "x")),
		edit("dash-line key removed", "struct", ["bash.patterns[0]"], o => del(o, ["bash", "patterns", 0, "match"])),
		edit("item 0 removed", "struct", ["bash.patterns[0]"], o =>
			at(o, ["bash", "patterns"], a => (a as unknown[]).slice(1)),
		),
		edit("item 1 removed", "struct", ["bash.patterns[1]"], o =>
			at(o, ["bash", "patterns"], a => (a as unknown[]).filter((_, i) => i !== 1)),
		),
		edit("item 2 removed", "struct", ["bash.patterns[2]"], o =>
			at(o, ["bash", "patterns"], a => (a as unknown[]).slice(0, 2)),
		),
		edit("item appended", "struct", [], o =>
			at(o, ["bash", "patterns"], a => [...(a as unknown[]), { match: "x", approval: "deny" }]),
		),
		edit("item prepended", "struct", [], o =>
			at(o, ["bash", "patterns"], a => [{ match: "x", approval: "deny" }, ...(a as unknown[])]),
		),
		edit("sequence emptied", "struct", ["bash.patterns"], o => set(o, ["bash", "patterns"], [])),
		edit("sequence replaced by one item", "struct", ["bash.patterns"], o =>
			set(o, ["bash", "patterns"], [{ match: "z", approval: "allow" }]),
		),
		edit("sequence same length, two items", "struct", ["tools[0]", "tools[1]"], o => set(o, ["tools"], ["x", "y"])),
		edit("sequence appended", "struct", [], o => at(o, ["tools"], a => [...(a as unknown[]), "z"])),
		edit("sequence to scalar", "struct", ["tools"], o => set(o, ["tools"], "none")),
		edit("flow value changed", "struct", ["flow"], o => set(o, ["flow", "a"], [9])),
		edit("flow key added", "struct", ["flow"], o => add(o, ["flow"], "new", 1)),
		edit("block scalar changed", "struct", ["notes"], o => set(o, ["notes"], "changed\n")),
		edit("block scalar turned plain", "struct", ["notes"], o => set(o, ["notes"], "plain now")),
		edit("quoted value changed", "scalar", ["single"], o => set(o, ["single"], "new")),
		edit("empty value filled", "scalar", ["empty"], o => set(o, ["empty"], "filled")),
		edit("three edits in one write", "struct", ["modelRoles.default", "bash.patterns[0].approval"], o =>
			set(
				set(set(o, ["modelRoles", "default"], "openai/o5"), ["bash", "patterns", 0, "approval"], "allow"),
				["tools"],
				["read", "edit", "z"],
			),
		),
	],
};

const SPECIALS: Fixture[] = [
	{
		name: "comment only",
		lines: [L("# only a comment", "keep"), L("# and another", "keep")],
		edits: [NOOP, edit("add key", "struct", [], o => add(o, [], "a", 1))],
	},
	{
		name: "marker document",
		lines: [L("---", "keep")],
		edits: [NOOP, edit("add key", "struct", [], o => add(o, [], "a", 1))],
	},
	{
		name: "comment, marker, end",
		lines: [L("# c", "keep"), L("---", "keep"), L("...", "keep")],
		edits: [NOOP, edit("add key", "struct", [], o => add(o, [], "a", 1))],
	},
	{
		name: "marker with comment",
		lines: [L("--- # c", "keep")],
		edits: [NOOP, edit("add key", "struct", [], o => add(o, [], "a", 1))],
	},
	{
		name: "yaml directive",
		lines: [L("%YAML 1.2", "keep"), L("---", "keep")],
		edits: [NOOP, edit("add key", "struct", [], o => add(o, [], "a", 1))],
	},
	{
		name: "end marker after mapping",
		lines: [L("a: 1", "a"), L("...", "keep")],
		edits: [
			NOOP,
			edit("a changed", "scalar", ["a"], o => set(o, ["a"], 2)),
			edit("key added", "struct", [], o => add(o, [], "b", 2)),
		],
	},
	{
		name: "anchors and aliases",
		lines: [
			L("# sentinel", "keep"),
			L("base: &b", "base"),
			L("  x: 1", "base.x"),
			L("copy: *b", "copy"),
			L("other: 2", "other"),
		],
		edits: [
			NOOP,
			edit("anchored value changed", "struct", ["base.x", "copy"], o => set(o, ["base", "x"], 5)),
			edit("alias reader changed", "struct", ["copy"], o => set(o, ["copy"], { x: 7 })),
			edit("other key changed", "scalar", ["other"], o => set(o, ["other"], 3)),
			edit("anchored pair removed", "struct", ["base", "copy"], o => del(o, ["base"])),
			edit("key added", "struct", [], o => add(o, [], "added", 1)),
		],
	},
	{
		name: "merge key",
		lines: [
			L("# sentinel", "keep"),
			L("base: &b", "base"),
			L("  x: 1", "base.x"),
			L("  y: 2", "base.y"),
			L("m:", "m"),
			L("  <<: *b", "m"),
			L("  z: 3", "m"),
		],
		edits: [
			NOOP,
			edit("merged mapping changed", "struct", ["base.y", "m"], o => set(o, ["base", "y"], 5)),
			edit("merge source changed", "struct", ["m"], o => set(o, ["m"], { x: 9, y: 2, z: 3 })),
			edit("key added to merging mapping", "struct", ["m"], o => add(o, ["m"], "w", 4)),
			edit("z changed", "struct", ["m"], o => set(o, ["m", "z"], 4)),
			edit("top-level key added", "struct", [], o => add(o, [], "other", 1)),
		],
	},
	{
		name: "duplicate keys",
		lines: [L("# sentinel", "keep"), L("a: 1", "a"), L("a: 2", "a"), L("b: 3  # c", "b")],
		edits: [
			NOOP,
			edit("a changed", "struct", ["a"], o => set(o, ["a"], 9)),
			edit("b changed", "scalar", ["b"], o => set(o, ["b"], 4)),
			edit("a removed", "struct", ["a"], o => del(o, ["a"])),
		],
	},
	{
		name: "numeric-looking keys",
		lines: [L("# sentinel", "keep"), L("1: one", "1"), L('"2": two', "2"), L("3.5: x", "3.5"), L("k: v", "k")],
		edits: [
			NOOP,
			edit("integer key changed", "struct", ["1"], o => set(o, ["1"], "uno")),
			edit("quoted integer key removed", "struct", ["2"], o => del(o, ["2"])),
			edit("float key changed", "struct", ["3.5"], o => set(o, ["3.5"], "y")),
			edit("numeric key added", "struct", [], o => add(o, [], "7", "seven")),
		],
	},
	{
		name: "object-member keys",
		lines: [
			L("# sentinel", "keep"),
			L("constructor: 1", "constructor"),
			L("toString: 2", "toString"),
			L("hasOwnProperty: 3", "hasOwnProperty"),
			L("__proto__: 4", "__proto__"),
		],
		edits: [
			NOOP,
			edit("constructor removed", "struct", ["constructor"], o => del(o, ["constructor"])),
			edit("toString changed", "struct", ["toString"], o => set(o, ["toString"], 9)),
			edit("hasOwnProperty changed", "struct", ["hasOwnProperty"], o => set(o, ["hasOwnProperty"], 33)),
			edit("__proto__ removed", "struct", ["__proto__"], o => del(o, ["__proto__"])),
			edit("valueOf added", "struct", [], o => add(o, [], "valueOf", 5)),
		],
	},
	{
		name: "odd layout",
		lines: [
			L("# sentinel", "keep"),
			L("nested:", "nested"),
			L("    deep:", "nested.deep"),
			L("        leaf: 1    # aligned", "nested.deep.leaf", "    # aligned"),
			L("    other:     # aligned gap", "nested.other"),
			L("        x: 0x1F", "nested.other.x"),
			L("        y: 1.50", "nested.other.y"),
			L("        z: ~", "nested.other.z"),
			L("seq:", "seq"),
			L("- a", "seq[0]"),
			L("- b   # b comment", "seq[1]"),
		],
		edits: [
			NOOP,
			edit("leaf changed", "scalar", ["nested.deep.leaf"], o => set(o, ["nested", "deep", "leaf"], 2)),
			edit("hex changed", "scalar", ["nested.other.x"], o => set(o, ["nested", "other", "x"], 31)),
			edit("float changed", "scalar", ["nested.other.y"], o => set(o, ["nested", "other", "y"], 1.5)),
			edit("tilde changed", "scalar", ["nested.other.z"], o => set(o, ["nested", "other", "z"], 0)),
			edit("nested key added", "struct", [], o => add(o, ["nested", "other"], "new", 1)),
			edit("seq item changed", "scalar", ["seq[1]"], o => at(o, ["seq"], a => [(a as unknown[])[0], "bb"])),
			edit("seq removed", "struct", ["seq"], o => del(o, ["seq"])),
		],
	},
	{
		name: "quoted keys",
		lines: [
			L("# sentinel", "keep"),
			L('"quoted key": 1', "quoted key"),
			L("outer:", "outer"),
			L('  "inner key": two   # inner', "outer.inner key", "   # inner"),
			L("  other: 3", "outer.other"),
		],
		edits: [
			NOOP,
			edit("quoted key changed", "struct", ["quoted key"], o => set(o, ["quoted key"], 9)),
			edit("nested quoted key changed", "scalar", ["outer.inner key"], o => set(o, ["outer", "inner key"], "three")),
			{
				...edit("quoted key to mapping", "struct", ["quoted key"], o => set(o, ["quoted key"], { k: 1 })),
				keep: ['"quoted key":'],
			},
			edit("quoted key removed", "struct", ["quoted key"], o => del(o, ["quoted key"])),
		],
	},
	{
		name: "double-quoted escapes",
		lines: [
			L("# sentinel", "keep"),
			L('esc: "tab\\there \\u00e9 \\"q\\""   # esc comment', "esc", "   # esc comment"),
			L("plain: 1", "plain"),
		],
		edits: [
			NOOP,
			edit("escaped value changed", "scalar", ["esc"], o => set(o, ["esc"], 'new "value"')),
			edit("plain changed", "scalar", ["plain"], o => set(o, ["plain"], 2)),
		],
	},
	{
		name: "comment in multi-line flow",
		lines: [
			L("# sentinel", "keep"),
			L("flow: [", "flow"),
			L("  1, # one", "flow"),
			L("  2", "flow"),
			L("]  # tail", "flow"),
			L("after: 1", "after"),
		],
		edits: [
			NOOP,
			edit("multi-line flow changed", "struct", ["flow"], o => set(o, ["flow"], [3, 4])),
			edit("after changed", "scalar", ["after"], o => set(o, ["after"], 2)),
		],
	},
	{
		name: "sequence of sequences",
		lines: [
			L("# sentinel", "keep"),
			L("grid:", "grid"),
			L("  - - a", "grid[0][0]"),
			L("    - b   # b", "grid[0][1]"),
			L("  - - c", "grid[1][0]"),
		],
		edits: [
			NOOP,
			edit("depth 3 leaf changed", "scalar", ["grid[0][1]"], o => set(o, ["grid", 0, 1], "B")),
			edit("other depth 3 leaf changed", "scalar", ["grid[1][0]"], o => set(o, ["grid", 1, 0], "C")),
		],
	},
	{
		name: "tab characters in comments",
		lines: [
			L("# sentinel", "keep"),
			L("a: 1\t# tab\there", "a", "\t# tab\there"),
			L("# \tcomment", "keep"),
			L("b: 2", "b"),
		],
		edits: [
			NOOP,
			edit("a changed", "scalar", ["a"], o => set(o, ["a"], 3)),
			edit("b changed", "scalar", ["b"], o => set(o, ["b"], 4)),
			edit("key added", "struct", [], o => add(o, [], "c", 5)),
		],
	},
	{
		name: "multi-line quoted string",
		lines: [L("# sentinel", "keep"), L("b: 'line one", "b"), L("", "b"), L("  line two'", "b"), L("c: 1", "c")],
		edits: [
			NOOP,
			edit("string changed to one line", "struct", ["b"], o => set(o, ["b"], "x")),
			edit("c changed", "scalar", ["c"], o => set(o, ["c"], 2)),
			edit("string changed to two lines", "struct", ["b"], o => set(o, ["b"], "line one\n\nline two\n\n")),
		],
	},
	{
		name: "keep-chomped block scalar",
		lines: [
			L("# sentinel", "keep"),
			L("notes: |+", "notes"),
			L("  kept", "notes"),
			L("", "notes"),
			L("", "notes"),
			L("tail: 1", "tail"),
		],
		edits: [
			NOOP,
			edit("tail changed", "scalar", ["tail"], o => set(o, ["tail"], 2)),
			edit("notes changed", "struct", ["notes"], o => set(o, ["notes"], "x\n\n")),
			edit("key added", "struct", [], o => add(o, [], "k", 1)),
		],
	},
	{
		name: "tagged scalar",
		lines: [L("# sentinel", "keep"), L("tagged: !!str 5   # t", "tagged"), L("other: 1", "other")],
		edits: [
			NOOP,
			edit("tagged changed", "struct", ["tagged"], o => set(o, ["tagged"], "6")),
			edit("other changed", "scalar", ["other"], o => set(o, ["other"], 2)),
		],
	},
	{
		name: "removal then root insert",
		lines: [
			L("# keep", "keep"),
			L("modelRoles:", "modelRoles"),
			L("  default: a   # daily", "modelRoles.default", "   # daily"),
			L("  smol: b", "modelRoles.smol"),
			L("other: 1", "other"),
		],
		edits: [
			NOOP,
			edit("smol removed and key added after modelRoles", "struct", ["modelRoles.smol"], o => {
				const without = del(o, ["modelRoles", "smol"]);
				return add(without, [], "zz", 1, 1);
			}),
			edit("smol removed", "struct", ["modelRoles.smol"], o => del(o, ["modelRoles", "smol"])),
		],
	},
	{
		name: "flow mapping with comment",
		lines: [
			L("# keep", "keep"),
			L("roles: { default: old }   # keep this comment", "roles", "   # keep this comment"),
			L("other: 1", "other"),
		],
		edits: [NOOP, edit("flow value changed", "scalar", ["roles"], o => set(o, ["roles", "default"], "new"))],
	},
	{
		name: "trailing comment",
		lines: [L("# keep", "keep"), L("last: plain   # trailing", "last"), L("tail: 1", "tail")],
		edits: [
			NOOP,
			{
				...edit("scalar to multi-line", "struct", ["last"], o => set(o, ["last"], "l1\nl2")),
				keep: ["   # trailing"],
			},
			edit("scalar changed", "scalar", ["last"], o => set(o, ["last"], "changed")),
		],
	},
	{
		name: "item trailing comment",
		lines: [L("# keep", "keep"), L("list:", "list"), L("  - a", "list[0]"), L("  - b   # keep2", "list[1]")],
		edits: [
			NOOP,
			{
				...edit("item changed to multi-line", "struct", ["list[1]"], o => set(o, ["list", 1], "x\ny")),
				keep: ["   # keep2"],
			},
			edit("item added", "struct", [], o => at(o, ["list"], a => [...(a as unknown[]), "c"])),
		],
	},
	{
		name: "block collection with comment",
		lines: [
			L("# keep", "keep"),
			L("tools:", "tools"),
			L("  - read   # reads files", "tools[0]"),
			L("  - edit   # edits", "tools[1]"),
			L("other: 1", "other"),
		],
		edits: [
			NOOP,
			{ ...edit("tools to scalar", "struct", ["tools"], o => set(o, ["tools"], "none")), keep: ["# edits"] },
		],
	},
	{
		name: "item map with comment",
		lines: [
			L("# keep", "keep"),
			L("list:", "list"),
			L("  - a: 1", "list[0]"),
			L("    b: 2   # c", "list[0].b", "   # c"),
			L("other: 1", "other"),
		],
		edits: [
			NOOP,
			{
				...edit("front key added to item map", "struct", ["list[0]"], o => add(o, ["list", 0], "x", 0, 0)),
				keep: ["# c"],
			},
		],
	},
	{
		name: "two documents",
		lines: [L("a: 1", "*"), L("---", "*"), L("b: 2", "*")],
		edits: [edit("rewritten as one mapping", "struct", ["*"], () => ({ a: 1, b: 3 }))],
	},
];

function variantsFor(markers: boolean): Variant[] {
	const out: Variant[] = [];
	for (const eol of ["\n", "\r\n"] as const) {
		for (const bom of [false, true]) {
			for (const final of [true, false]) {
				for (const m of markers ? (["none", "start", "start-end"] as const) : (["none"] as const)) {
					out.push({
						label: `${eol === "\n" ? "LF" : "CRLF"},${bom ? "BOM" : "noBOM"},${final ? "final" : "noFinal"},${m}`,
						eol,
						bom,
						final,
						markers: m,
					});
				}
			}
		}
	}
	return out;
}

interface Row {
	content: string;
	owner: string;
	keep?: string;
}

function render(f: Fixture, v: Variant): { source: string; rows: Row[] } {
	const rows: Row[] = [];
	if (v.markers !== "none") rows.push({ content: "---", owner: "keep" });
	rows.push(...f.lines.map(l => ({ content: l.text, owner: l.owner, keep: l.keep })));
	if (v.markers === "start-end") rows.push({ content: "...", owner: "keep" });
	let source = rows.map(r => r.content + v.eol).join("");
	if (!v.final) source = source.slice(0, -v.eol.length);
	if (v.bom) source = BOM + source;
	return { source, rows };
}

function touches(owner: string, owners: string[]): boolean {
	return owners.some(e => e === "*" || owner === e || owner.startsWith(`${e}.`) || owner.startsWith(`${e}[`));
}

function check(f: Fixture, v: Variant, e: Edit): string[] {
	const label = `${f.name} / ${e.name} [${v.label}]`;
	const { source, rows } = render(f, v);
	const before = YAML.parse(source) ?? {};
	const next = e.apply(structuredClone(before)) as Rec;
	let out: string;
	try {
		out = reconcileYamlConfig(source, next);
	} catch {
		return [`${label} THROW`];
	}
	let parsed: unknown;
	try {
		parsed = YAML.parse(out) ?? {};
	} catch {
		return [`${label} UNREADABLE`];
	}
	const fails: string[] = [];
	if (JSON.stringify(parsed) !== JSON.stringify(next)) fails.push(`${label} VALUE`);
	if (e.kind === "noop" && out !== source) fails.push(`${label} NOOP`);
	if (out.startsWith(BOM) !== source.startsWith(BOM)) fails.push(`${label} BOM`);

	const body = out.startsWith(BOM) ? out.slice(1) : out;
	const outLines = body.split(/\r?\n/);
	let j = 0;
	let lineOk = true;
	for (const row of rows) {
		if (touches(row.owner, e.owners)) continue;
		while (j < outLines.length && outLines[j] !== row.content) j++;
		if (j === outLines.length) {
			lineOk = false;
			break;
		}
		j++;
	}
	if (!lineOk) fails.push(`${label} LINE`);
	if (e.kind === "scalar") {
		for (const row of rows) {
			if (row.keep && touches(row.owner, e.owners) && !out.includes(row.keep)) fails.push(`${label} KEEP`);
		}
	}
	for (const text of e.keep ?? []) {
		if (!out.includes(text)) fails.push(`${label} KEEP`);
	}
	if (source.includes("\r\n")) {
		if (out.replace(/\r\n/g, "").includes("\n")) fails.push(`${label} EOL`);
	} else if (source.includes("\n") && out.includes("\r")) fails.push(`${label} EOL`);
	try {
		if (reconcileYamlConfig(out, next) !== out) fails.push(`${label} STABLE`);
	} catch {
		fails.push(`${label} STABLE`);
	}
	return fails;
}

let cells = 0;
let failingCells = 0;

function run(f: Fixture): void {
	for (const v of variantsFor(f.markers === true)) {
		it(`${f.name} / ${v.label}`, () => {
			const failures: string[] = [];
			for (const e of f.edits) {
				cells++;
				const fails = check(f, v, e);
				if (fails.length > 0) failingCells++;
				failures.push(...fails);
			}
			if (failures.length > 0) throw new Error(`${failures.length} failing checks:\n${failures.join("\n")}`);
		});
	}
}

describe("reconcileYamlConfig anchored empty value", () => {
	it("keeps the anchor and every comment when a scalar fills the value", () => {
		const src = "# top\nmodelRoles:\n  default: &chosen   # pick\n  smol: x   # s\n# end\n";
		expect(reconcileYamlConfig(src, { modelRoles: { default: "new", smol: "x" } })).toBe(
			"# top\nmodelRoles:\n  default: &chosen new   # pick\n  smol: x   # s\n# end\n",
		);
	});
});

describe("reconcileYamlConfig matrix", () => {
	run(MAIN);
	for (const f of SPECIALS) run(f);
	afterAll(() => {
		console.log(`yaml-reconcile matrix: ${cells} cells, ${failingCells} failing cells`);
	});
});
