import { describe, expect, it } from "bun:test";
import { collectHooks, sharedJsRuntime } from "../helpers/codingagen-11";

describe("cell syntax error position", () => {
	const rt = sharedJsRuntime("syntax-error-position-test");
	const run = (code: string) => rt().run(code, undefined, collectHooks().hooks);
	async function runError(code: string): Promise<Error> {
		const error = await run(code).then(
			() => new Error("expected the cell to throw"),
			(err: unknown) => err,
		);
		if (!(error instanceof Error)) throw new Error(`non-Error thrown: ${String(error)}`);
		return error;
	}
	async function syntaxError(code: string): Promise<string> {
		const error = await runError(code);
		expect(error).toBeInstanceOf(SyntaxError);
		return error.message;
	}

	it.each([
		[
			"a raw backtick inside a template literal",
			'const script = `#!/usr/bin/env bash\nnow=`date +%s`\necho "stamp: $now"\n`;\nawait write("/tmp/t1.sh", script);\n"written"',
			"Unexpected token (line 2, column 12)\n1 | const script = `#!/usr/bin/env bash\n2 | now=`date +%s`\n  |            ^\nThe backtick at line 2, column 5 closes the template literal before it; escape a backtick inside the template as \\`.",
		],
		[
			"a template literal that closes before an unrelated error",
			"const a = `x`;\nconst b = ;",
			"Unexpected token (line 2, column 11)\n1 | const a = `x`;\n2 | const b = ;\n  | " + " ".repeat(10) + "^",
		],
		[
			"a template literal followed by the in operator",
			"const a = `x`in {};\nconst b = ;",
			"Unexpected token (line 2, column 11)\n1 | const a = `x`in {};\n2 | const b = ;\n  | " + " ".repeat(10) + "^",
		],
		[
			"a backtick inside a regular expression",
			"const pattern = /`a`b/;\nconst b = ;",
			"Unexpected token (line 2, column 11)\n1 | const pattern = /`a`b/;\n2 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a backtick inside a regular expression after return",
			"function f() { return /`/; }\nconst b = ;",
			"Unexpected token (line 2, column 11)\n1 | function f() { return /`/; }\n2 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a template literal followed by the as operator",
			"const a = `x`as const;\nconst b = ;",
			"Unexpected token (line 2, column 11)\n1 | const a = `x`as const;\n2 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a slash after an if header before a backtick",
			"if (ok) /`/.test(s);\nconst t = `x`;\nconst b = ;",
			"Unexpected token (line 3, column 11)\n1 | if (ok) /`/.test(s);\n2 | const t = `x`;\n3 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a slash after a for await header before a backtick",
			"async function f() { for await (const x of y) /`/.test(s); }\nconst t = `x`;\nconst b = ;",
			"Unexpected token (line 3, column 11)\n1 | async function f() { for await (const x of y) /`/.test(s); }\n2 | const t = `x`;\n3 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a slash after a method named like a header keyword",
			"const q = o.if(1) / `a\nb`;\nconst t = `x`;\nconst b = ;",
			"Unexpected token (line 4, column 11)\n2 | b`;\n3 | const t = `x`;\n4 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a number's trailing dot before a regex on the next line",
			"0.\nif (true) /`a`b/;\nconst b = ;",
			"Unexpected token (line 3, column 11)\n1 | 0.\n2 | if (true) /`a`b/;\n3 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a keyword-named property before a division",
			"const ratio = obj.return / obj.total; log(`a/b`);\nconst t = `x`;\nconst b = ;",
			"Unexpected token (line 3, column 11)\n1 | const ratio = obj.return / obj.total; log(`a/b`);\n2 | const t = `x`;\n3 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"a private name spelled like a header keyword before a division",
			"class A { #for(n) { return n; } m() { return this.#for(1) / `a\nb`.length; } }\nconst t = `x`;\nconst b = ;",
			"Unexpected token (line 4, column 11)\n2 | b`.length; } }\n3 | const t = `x`;\n4 | const b = ;\n  | " +
				" ".repeat(10) +
				"^",
		],
		[
			"two raw backticks, the first one closing the template",
			"const s = `a\nx=`b` and `c`;\nconst b = ;",
			"Unterminated template. (line 2, column 14)\n1 | const s = `a\n2 | x=`b` and `c`;\n  | " +
				" ".repeat(13) +
				"^\nThe backtick at line 2, column 3 closes the template literal before it; escape a backtick inside the template as \\`.",
		],
		[
			"a line comment holding backticks before the early close",
			"const a = 1; // a `comment`\nconst t = `x`y;\nconst b = ;",
			"Unexpected token (line 3, column 11)\n1 | const a = 1; // a `comment`\n2 | const t = `x`y;\n3 | const b = ;\n  | " +
				" ".repeat(10) +
				"^\nThe backtick at line 2, column 13 closes the template literal before it; escape a backtick inside the template as \\`.",
		],
		[
			"a block comment holding backticks before the early close",
			"/* `a` */ const t = `x`y;\nconst b = ;",
			"Unexpected token (line 2, column 11)\n1 | /* `a` */ const t = `x`y;\n2 | const b = ;\n  | " +
				" ".repeat(10) +
				"^\nThe backtick at line 1, column 23 closes the template literal before it; escape a backtick inside the template as \\`.",
		],
		[
			"a double-quoted string holding a backtick before the early close",
			'const s = "a`b"; const t = `x`y;\nconst b = ;',
			"Unexpected token (line 2, column 11)\n1 | const s = \"a`b\"; const t = `x`y;\n2 | const b = ;\n  | " +
				" ".repeat(10) +
				"^\nThe backtick at line 1, column 30 closes the template literal before it; escape a backtick inside the template as \\`.",
		],
		[
			"a single-quoted string with an escaped quote holding backticks before the early close",
			"const s = 'it\\'s `q`'; const t = `x`y;\nconst b = ;",
			"Unexpected token (line 2, column 11)\n1 | const s = 'it\\'s `q`'; const t = `x`y;\n2 | const b = ;\n  | " +
				" ".repeat(10) +
				"^\nThe backtick at line 1, column 36 closes the template literal before it; escape a backtick inside the template as \\`.",
		],
		[
			"a stray backtick after an if header whose slash starts a regex",
			"if (x) /`/.test(s);\nconst t = `a`b;\nconst b = ;",
			"Unexpected token (line 3, column 11)\n1 | if (x) /`/.test(s);\n2 | const t = `a`b;\n3 | const b = ;\n  | " +
				" ".repeat(10) +
				"^\nThe backtick at line 2, column 13 closes the template literal before it; escape a backtick inside the template as \\`.",
		],
		["an error Babel recovers from", "break;", "Unsyntactic break. (line 1, column 1)\n1 | break;\n  | ^"],
		// `汉` takes two terminal columns, so the caret pad is "const " (6) + 2 + " = " (3) = 11 spaces.
		[
			"a line with wide characters",
			"const 汉 = ;",
			`Unexpected token (line 1, column 11)\n1 | const 汉 = ;\n  | ${" ".repeat(11)}^`,
		],
	])("reports the cell line, column and a code frame for %s", async (_label, cell, message) => {
		expect(await syntaxError(cell)).toBe(message);
	});

	it("keeps the position on the original cell when call-site instrumentation applies", async () => {
		const message = await syntaxError('await tool.read({ path: "a.txt" });\nconst x = ;');
		expect(message).toContain("(line 2, column 11)");
		expect(message).toContain("2 | const x = ;");
	});

	it.each([
		// Sloppy-legal code Babel rejects as a module must keep the runtime error, not a parse frame.
		'const package = "{"; JSON.parse(package)',
		'JSON.parse("{")',
		'new RegExp("(")',
	])("keeps the runtime SyntaxError of %s", async cell => {
		const message = await syntaxError(cell);
		expect(message).not.toContain("line 1, column");
		expect(message).not.toContain("reserved word");
	});

	it("marks a truncated code frame line with an ellipsis on each cut side", async () => {
		const pad = "a".repeat(200);
		const frameLine = async (code: string) => (await runError(code)).message.split("\n")[1];
		const middle = await frameLine(`const ${pad} = 1; const x = ; const ${pad} = 2;`);
		expect(middle.startsWith("1 | …")).toBe(true);
		expect(middle.endsWith("…")).toBe(true);
		const tail = await frameLine(`const x = ; ${pad}`);
		expect(tail.startsWith("1 | const x = ;")).toBe(true);
		expect(tail.endsWith("…")).toBe(true);
	});

	it("leaves valid cells and user-thrown errors unchanged", async () => {
		expect(await run("const ok = `a$" + "{1 + 1}b`;\nok")).toBe("a2b");
		expect((await runError('throw new SyntaxError("from user code");')).message).toBe("from user code");
	});
});
