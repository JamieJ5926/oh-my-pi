import { describe, expect, it } from "bun:test";
import type { ParserOptions } from "@babel/parser";
import { diagnoseCellSyntaxError, loadBabelParser } from "../../src/eval/js/shared/rewrite-imports";
import { collectHooks, sharedJsRuntime } from "../helpers/codingagen-11";

// Generated matrix of early-template-close cells. Each row is one cell; `expect: "early"` rows name the
// backtick that closes the template early (1-based line and column) and carry the cell with that backtick
// escaped, which must parse. `expect: "none"` rows are errors with no early close.
type MatrixRow =
	| { label: string; cell: string; expect: "none" }
	| { label: string; cell: string; expect: "early"; line: number; column: number; repaired: string };

const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;
const TAIL = ";\nconst b = ;";
const PARSER_OPTIONS: ParserOptions = {
	sourceType: "module",
	allowAwaitOutsideFunction: true,
	allowReturnOutsideFunction: true,
	allowImportExportEverywhere: true,
	allowNewTargetOutsideFunction: true,
	allowSuperOutsideMethod: true,
	allowUndeclaredExports: true,
	errorRecovery: false,
	plugins: ["typescript"],
};

// `index` must point at a raw backtick; the row's line and column are that backtick's position in `cell`.
function earlyRow(label: string, cell: string, index: number, repaired: string): MatrixRow {
	if (cell[index] !== "`") throw new Error(`generator bug: no backtick at ${index} in ${JSON.stringify(cell)}`);
	const before = cell.slice(0, index).split(LINE_BREAK);
	return {
		label,
		cell,
		expect: "early",
		line: before.length,
		column: before[before.length - 1].length + 1,
		repaired,
	};
}

function escapeAt(cell: string, index: number): string {
	return `${cell.slice(0, index)}\\${cell.slice(index)}`;
}

const REGEX_BODIES = ["/`/", "/`a`b/"];
const PUNCTUATORS = ["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", ";", "+", "-", "*", "%", "<", ">", "~", "^"];
const OPERATORS = ["+=", "-=", "*=", "&&", "||", "??", "==", "!=", "===", "!==", "<=", ">=", "=>", "**"];
const EXPRESSION_KEYWORDS = [
	"return",
	"typeof",
	"await",
	"yield",
	"case",
	"do",
	"else",
	"in",
	"of",
	"void",
	"delete",
	"throw",
	"new",
	"instanceof",
];
const HEADERS = ["if (x) ", "while (x) ", "for (;;) ", "for (const k in o) ", "for (const v of o) ", "for await (const v of o) "];

function regexRows(): MatrixRow[] {
	const starts: Array<[string, string]> = [
		["cell start", ""],
		["hashbang line", "#!/usr/bin/env node\n"],
		["double-quoted directive", '"use strict";\n'],
		["single-quoted directive", "'use strict';\n"],
		...PUNCTUATORS.map((p): [string, string] => [`after punctuator ${p}`, p]),
		...OPERATORS.map((op): [string, string] => [`after operator ${op}`, `${op} `]),
		...EXPRESSION_KEYWORDS.map((kw): [string, string] => [`after keyword ${kw}`, `${kw} `]),
		...HEADERS.map((h): [string, string] => [`after header ${h.trim()}`, h]),
		["after block close brace", "{}\n"],
		["after if block", "if (a) {}\n"],
		["after break and newline", "break\n"],
		["after continue and newline", "continue\n"],
		["after call close paren and newline", "f(1)\n"],
		["hashbang line then directive", "#!/usr/bin/env node\n\"use strict\";\n"],
		["after return and newline", "return\n"],
		["after block comment", "/* c */ "],
		["after line comment", "// c\n"],
	];
	const rows: MatrixRow[] = [];
	for (const [name, prefix] of starts) {
		for (const body of REGEX_BODIES) {
			rows.push({ label: `regex ${body} ${name}`, cell: `${prefix}${body}${TAIL}`, expect: "none" });
		}
	}
	// The `...` before a slash is an operand position, so the slash starts a regex.
	for (const callee of ["f", "汉字"]) {
		rows.push({ label: `regex spread in call to ${callee}`, cell: `${callee}(.../\`a\`b/)${TAIL}`, expect: "none" });
	}
	rows.push({ label: "regex spread in array literal", cell: `[.../\`a\`b/]${TAIL}`, expect: "none" });
	rows.push({ label: "regex spread in array literal followed by a comma", cell: `[.../\`a\`b/, 1]${TAIL}`, expect: "none" });
	rows.push({ label: "regex value after object spread", cell: `({...a, b: /\`x\`y/})${TAIL}`, expect: "none" });
	return rows;
}

const PROPERTY_KEYWORDS = ["if", "return", "for", "while", "typeof", "class", "new", "delete", "do", "default"];
const DIVISION_OPERANDS = [
	"of",
	"async",
	"get",
	"set",
	"as",
	"from",
	"type",
	"satisfies",
	...PROPERTY_KEYWORDS.flatMap(kw => [`o.${kw}`, `o?.${kw}`]),
	"this.#a",
	"this.#for",
	"this.#\\u0061",
	"0.",
	".5",
	"'s'",
	'"s"',
	"`t`",
	"tag`t`",
	"/r/",
	"null",
	"true",
	"false",
	"this",
	"f()",
	"(a)",
	"a[0]",
	"({a: 1})",
	"(function () {})",
	"(class {})",
	"a++",
	"a--",
	"a!",
	"a as T",
	"f<T>()",
];

// Division whose left operand the scanner may read as the end of a regex literal (`of`, `}`, `)`, `]`, or a
// name the scanner does not treat as a keyword). The template after the division must still report its early close.
const DIVISION_EARLY_NAMES = ["of", "async", "get", "set", "as", "from", "type", "satisfies"];
const DIVISION_EARLY_FOLLOWERS = ["y", "汉字", "of"];
const DIVISION_CLOSER_OPERANDS = ["{}", "function () {}", "class {}", "(1)", "[]"];

function divisionRows(): MatrixRow[] {
	const rows: MatrixRow[] = [];
	for (const operand of DIVISION_OPERANDS) {
		for (const sep of ["", " ", "\n"]) {
			rows.push({
				label: `division after ${operand} with separator ${JSON.stringify(sep)}`,
				cell: `${operand}${sep}/ \`a\`/ 2${TAIL}`,
				expect: "none",
			});
		}
	}
	for (const name of DIVISION_EARLY_NAMES) {
		const lead = `const ${name} = 4; const r = ${name} / 2; const t = `;
		for (const follower of DIVISION_EARLY_FOLLOWERS) {
			const cell = `${lead}\`a\`${follower}\`; const q = 1 / 3;`;
			rows.push(
				earlyRow(
					`division after identifier ${name} followed by ${JSON.stringify(follower)}`,
					cell,
					lead.length + 2,
					escapeAt(cell, lead.length + 2),
				),
			);
		}
	}
	rows.push({
		label: "division after identifier of, closing backtick twin",
		cell: `const of = 4; const r = of / 2; const t = \`a\`; const q = 1 / 3;${TAIL}`,
		expect: "none",
	});
	// A TypeScript non-null `!` ends an operand, so the slash after it divides.
	for (const name of ["x", "汉字"]) {
		const lead = `const ${name} = y!; const r = ${name}! / 2; const t = `;
		for (const follower of DIVISION_EARLY_FOLLOWERS) {
			const cell = `${lead}\`a\`${follower}\`; const q = 1 / 3;`;
			rows.push(
				earlyRow(
					`division after non-null ${name}! followed by ${JSON.stringify(follower)}`,
					cell,
					lead.length + 2,
					escapeAt(cell, lead.length + 2),
				),
			);
		}
		rows.push({
			label: `division after non-null ${name}!, closing backtick twin`,
			cell: `const ${name} = y!; const r = ${name}! / 2; const t = \`a\`; const q = 1 / 3;${TAIL}`,
			expect: "none",
		});
	}
	// An object literal ends an operand, so a newline and then `/` divides.
	const objectLead = "const o = {}\n/ 2; const t = ";
	for (const follower of DIVISION_EARLY_FOLLOWERS) {
		const cell = `${objectLead}\`a\`${follower}\`; const q = 1 / 3;`;
		rows.push(
			earlyRow(
				`division after object literal closer and newline followed by ${JSON.stringify(follower)}`,
				cell,
				objectLead.length + 2,
				escapeAt(cell, objectLead.length + 2),
			),
		);
	}
	rows.push({
		label: "division after object literal closer and newline, closing backtick twin",
		cell: `const o = {}\n/ 2; const t = \`a\`; const q = 1 / 3;${TAIL}`,
		expect: "none",
	});
	for (const operand of DIVISION_CLOSER_OPERANDS) {
		const lead = `const r = ${operand} / 2; const t = `;
		for (const follower of DIVISION_EARLY_FOLLOWERS) {
			const cell = `${lead}\`a\`${follower}\`; const q = 1 / 3;`;
			rows.push(
				earlyRow(
					`division after closer ${operand} followed by ${JSON.stringify(follower)}`,
					cell,
					lead.length + 2,
					escapeAt(cell, lead.length + 2),
				),
			);
		}
		rows.push({
			label: `division after closer ${operand}, closing backtick twin`,
			cell: `const r = ${operand} / 2; const t = \`a\`; const q = 1 / 3;${TAIL}`,
			expect: "none",
		});
	}
	return rows;
}

// [label, text before the template, text after the closing backtick and the name].
const EARLY_POSITIONS: Array<[string, string, string]> = [
	["variable declaration", "const t = ", ";"],
	["let declaration", "let t = ", ";"],
	["var declaration", "var t = ", ";"],
	["assignment", "t = ", ";"],
	["compound assignment", "t += ", ";"],
	["first call argument", "f(", ");"],
	["second call argument", "f(1, ", ");"],
	["array element", "[", "];"],
	["second array element", "[1, ", "];"],
	["object property value", "{ k: ", " };"],
	["conditional consequent", "x ? ", " : 0;"],
	["conditional alternate", "x ? 0 : ", ";"],
	["unary not", "!", ";"],
	["void operand", "void ", ";"],
	["typeof operand", "typeof ", ";"],
	["parenthesized", "(", ");"],
	["logical right operand", "x = y || ", ";"],
	["method argument", "a.b(", ");"],
	["new argument", "new F(", ");"],
	["template interpolation", "`${", "}`;"],
	["if consequent", "if (c) ", ";"],
	["switch case", "switch (k) { case 1: ", " }"],
	["export default", "export default ", ";"],
];

function earlyCloseRows(): MatrixRow[] {
	const rows: MatrixRow[] = [];
	const add = (position: string, prefix: string, suffix: string, follower: string) => {
		// prefix + raw backtick opener, `x`, the name directly after the closing backtick, then a backtick
		// that opens a second template only after the error, so the repaired cell closes it.
		const cell = `${prefix}\`x\`${follower}\`${suffix}`;
		const index = prefix.length + 2;
		rows.push(
			earlyRow(
				`early close in ${position} followed by ${JSON.stringify(follower)}`,
				cell,
				index,
				escapeAt(cell, index),
			),
		);
	};
	for (const [position, prefix, suffix] of EARLY_POSITIONS) {
		for (const follower of ["y", "汉字"]) add(position, prefix, suffix, follower);
	}
	// `in` is left out: `x` in is a valid operator, so the raw cell's first error is not at the early close.
	for (const follower of ["y", "汉字", "return", "const", "if", "of", "do", "typeof", "ü", "名前"])
		add("statement position", "", ";", follower);
	// The statement-position early close again, with the division rows' followers and a division after it.
	for (const follower of DIVISION_EARLY_FOLLOWERS) {
		const cell = `\`x\`${follower}\`; const q = 1 / 3;`;
		rows.push(
			earlyRow(
				`early close in statement position followed by a division, ${JSON.stringify(follower)}`,
				cell,
				2,
				escapeAt(cell, 2),
			),
		);
	}
	return rows;
}

const NO_EARLY_CLOSE_FOLLOWS = [
	" in {}",
	" instanceof Object",
	" as const",
	" satisfies string",
	".length",
	"[0]",
	"(1)",
	"?.x",
	"!.x",
	" + 1",
	"\nx",
	" x",
	" `y`",
];

function noEarlyCloseRows(): MatrixRow[] {
	const rows: MatrixRow[] = [];
	for (const follow of NO_EARLY_CLOSE_FOLLOWS) {
		for (const [prefix, suffix] of [
			["const a = ", ";"],
			["f(", ");"],
		] as const) {
			rows.push({
				label: `template followed by ${JSON.stringify(follow)} after ${JSON.stringify(prefix)}`,
				cell: `${prefix}\`x\`${follow}${suffix}${TAIL}`,
				expect: "none",
			});
		}
	}
	rows.push({ label: "template followed by a type-level extends", cell: `type T = \`x\` extends string ? 1 : 2;${TAIL}`, expect: "none" });
	rows.push({ label: "lexical: unterminated template", cell: `const a = \`x${TAIL}`, expect: "none" });
	rows.push({ label: "lexical: bad escape in template", cell: `const a = \`\\u{zz}\`;${TAIL}`, expect: "none" });
	rows.push({ label: "lexical: unterminated block comment", cell: `const a = \`x\`; /* open${TAIL}`, expect: "none" });
	rows.push({ label: "lexical: bad regex flags", cell: `const r = /a/gg;${TAIL}`, expect: "none" });
	rows.push({ label: "lexical: in at end of cell", cell: "const a = `x` in", expect: "none" });
	return rows;
}

const UNESCAPE_PREFIXES: Array<[string, string]> = [
	["const t = ", ";"],
	["f(", ");"],
	["[", "];"],
];
const UNESCAPE_LINE_BREAKS = ["\n", "\r\n", "\u2028"];

// A valid cell with 1 to 3 escaped backticks. Removing the backslash from the first `j` of them makes
// the first one a raw backtick that closes the template, and the repaired cell is the valid base.
function unescapeRows(): MatrixRow[] {
	const rows: MatrixRow[] = [];
	for (const [prefix, suffix] of UNESCAPE_PREFIXES) {
		for (const lineBreak of UNESCAPE_LINE_BREAKS) {
			for (let k = 1; k <= 3; k++) {
				const base = `${prefix}\`a${lineBreak}b${"\\`c".repeat(k)}\`${suffix}`;
				const index = base.indexOf("\\`");
				for (let j = 1; j <= k; j++) {
					let cell = base;
					for (let n = 0; n < j; n++) cell = cell.replace("\\`", "`");
					rows.push(
						earlyRow(
							`unescape ${prefix.trim()} ${k} escaped, first ${j} removed, line break ${JSON.stringify(lineBreak)}`,
							cell,
							index,
							base,
						),
					);
				}
			}
		}
	}
	return rows;
}

// Generator check run before a row is emitted. An `early` row's repaired cell must parse with no errors. A
// `none` row must not become a zero-error parse by escaping any single backtick.
async function rejectionOf(row: MatrixRow): Promise<string | undefined> {
	const { parse } = await loadBabelParser();
	const parses = (code: string): boolean => {
		try {
			parse(code, PARSER_OPTIONS);
			return true;
		} catch {
			return false;
		}
	};
	if (row.expect === "early") return parses(row.repaired) ? undefined : "repaired cell does not parse";
	for (let i = 0; i < row.cell.length; i++) {
		if (row.cell[i] === "`" && parses(escapeAt(row.cell, i))) return `escaping the backtick at index ${i} parses`;
	}
	return undefined;
}

// Failure reason for one row against the current scanner, or undefined when the row passes.
async function failureOf(row: MatrixRow): Promise<string | undefined> {
	const error = await diagnoseCellSyntaxError(row.cell);
	if (!(error instanceof SyntaxError)) return "no SyntaxError from diagnoseCellSyntaxError";
	if (row.expect === "none") {
		return error.message.includes("The backtick at") ? "reports an early close" : undefined;
	}
	const hint = `The backtick at line ${row.line}, column ${row.column} closes the template literal before it`;
	if (!error.message.includes(hint)) return `no early-close hint at line ${row.line}, column ${row.column}`;
	const { parse } = await loadBabelParser();
	try {
		parse(row.repaired, PARSER_OPTIONS);
	} catch (err) {
		return `repaired cell does not parse: ${err instanceof Error ? err.message : String(err)}`;
	}
	return undefined;
}

function matrixIt(family: string, build: () => MatrixRow[]): void {
	it(`generated matrix: ${family}`, async () => {
		const failing: string[] = [];
		const rejected: string[] = [];
		let emitted = 0;
		for (const row of build()) {
			const rejection = await rejectionOf(row);
			if (rejection !== undefined) {
				rejected.push(`${row.label}: ${rejection}`);
				continue;
			}
			emitted++;
			const reason = await failureOf(row);
			if (reason !== undefined) failing.push(`${row.label}: ${reason}`);
		}
		console.log(`${family}: ${failing.length} of ${emitted} rows fail`);
		if (rejected.length > 0) console.log(`${family}: ${rejected.length} rows rejected\n${rejected.join("\n")}`);
		expect(failing).toEqual([]);
	});
}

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

	matrixIt("regex-contexts (expect none)", regexRows);
	matrixIt("division-contexts (expect none)", divisionRows);
	matrixIt("early-close-position (expect early)", earlyCloseRows);
	matrixIt("no-early-close (expect none)", noEarlyCloseRows);
	matrixIt("unescape (expect early)", unescapeRows);
});
