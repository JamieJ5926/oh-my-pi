import { YAML } from "bun";
import { isRecord, stringifyYamlConfig } from "@oh-my-pi/pi-utils";
import {
	isAlias,
	isMap,
	isScalar,
	isSeq,
	type Pair,
	parseDocument,
	Scalar,
	stringify,
	type YAMLMap,
	type YAMLSeq,
} from "yaml";

type Rec = Record<string, unknown>;
type Path = Array<string | number>;
type Range = readonly [number, number];

/** Replaces `[start, end)` of the source with `text`. Insertions have `start === end`. */
interface Edit {
	start: number;
	end: number;
	text: string;
}

interface Ctx {
	src: string;
	eol: string;
	before: Rec;
	next: Rec;
	/** Where each anchor sits in the value tree, so an alias can tell whether the value it reads changed. */
	anchors: Map<string, Path>;
}

const BOM = "\uFEFF";

/**
 * Returns `source` with its values changed to `next`. Only the text of the changed values, added keys and removed
 * keys is edited, so comments, quoting, blank lines, indentation and the line-break style survive. A change the
 * splice cannot keep rewrites only the pair or sequence item that holds it. Text that is empty, is not a mapping as
 * Bun reads it, or reads back differently from `next` is written in full.
 */
export function reconcileYamlConfig(source: string, next: Record<string, unknown>): string {
	// The parser's offsets count from the first character after the byte-order mark, which is put back at exit.
	const bom = source.startsWith(BOM);
	const text = reconcileBody(bom ? source.slice(BOM.length) : source, next);
	return bom ? `${BOM}${text}` : text;
}

/** The whole file written from `next`, in the line-break style of `src` when that style reads back equal to `next`. */
function serialize(src: string, next: Rec): string {
	const text = stringifyYamlConfig(next);
	if (!src.includes("\r\n")) return text;
	const crlf = text.replaceAll("\n", "\r\n");
	return readsAs(crlf, next) ? crlf : text;
}

function reconcileBody(src: string, next: Rec): string {
	if (src.trim() === "") return serialize(src, next);
	let before: unknown;
	try {
		before = YAML.parse(src) ?? {};
	} catch {
		return serialize(src, next);
	}
	if (!isRecord(before)) return serialize(src, next);
	if (sameValue(before, next)) return src;

	const doc = parseDocument(src, { uniqueKeys: false });
	if (doc.errors.length > 0) return serialize(src, next);
	const ctx: Ctx = { src, eol: src.includes("\r\n") ? "\r\n" : "\n", before, next, anchors: new Map() };
	collectAnchors(doc.contents, [], ctx.anchors);
	const edits = editDocument(ctx, doc.contents);
	const text = edits === undefined ? undefined : applyEdits(src, edits);
	if (text !== undefined && readsAs(text, next)) return text;
	return serialize(src, next);
}

function editDocument(ctx: Ctx, contents: unknown): Edit[] | undefined {
	if (contents === null || contents === undefined || (isScalar(contents) && contents.value === null)) {
		return appendKeys(ctx);
	}
	if (!isMap(contents) || contents.flow || contents.items.length === 0) return undefined;
	const edits = editMap(ctx, contents, ctx.before, ctx.next);
	if (edits !== undefined) return edits;
	// A refusal at the root rewrites the root mapping's own lines and keeps the comments and markers around them.
	const [first] = contents.items;
	const last = contents.items[contents.items.length - 1];
	const start = pairStart(ctx.src, first);
	const end = endOfLine(ctx.src, valueEnd(ctx.src, last));
	return [{ start, end, text: linesOf(stringify(ctx.next, { lineWidth: 0 })).join(ctx.eol) }];
}

/** Keys added to a file that holds comments or markers only: they go before a `...` end marker or at the end. */
function appendKeys(ctx: Ctx): Edit[] {
	const { src, eol, next } = ctx;
	const block = linesOf(stringify(next, { lineWidth: 0 })).join(eol);
	const end = /^\.\.\.[ \t]*(?:#.*)?\r?$/m.exec(src);
	if (end) return [{ start: end.index, end: end.index, text: block + eol }];
	const lead = src.endsWith("\n") ? "" : eol;
	return [{ start: src.length, end: src.length, text: lead + block + eol }];
}

/** Edits that turn the block mapping `map` from `before` into `after`; undefined when the mapping must be rewritten. */
function editMap(ctx: Ctx, map: YAMLMap, before: Rec, after: Rec): Edit[] | undefined {
	const { src, eol } = ctx;
	if (map.flow || map.items.length === 0) return undefined;
	const pairs = map.items;
	const keys: string[] = [];
	for (const pair of pairs) {
		const key = keyOf(pair);
		if (key === undefined) return undefined;
		keys.push(key);
	}
	// The keys the reader sees must be the keys in the tree: a merge key or a complex key makes them differ.
	const beforeKeys = liveKeys(before);
	const known = new Set(beforeKeys);
	if (new Set(keys).size !== known.size || keys.some(key => !known.has(key))) return undefined;
	const afterKeys = liveKeys(after);
	if (afterKeys.length === 0) return undefined;
	// Surviving keys keep their order; a reorder rewrites the mapping.
	const surviving = beforeKeys.filter(key => valueOwn(after, key) !== undefined);
	const kept = afterKeys.filter(key => known.has(key));
	if (kept.length !== surviving.length || kept.some((key, i) => key !== surviving[i])) return undefined;

	const edits: Edit[] = [];
	const last = new Map<string, number>();
	keys.forEach((key, index) => last.set(key, index));
	for (let index = 0; index < pairs.length; index++) {
		const key = keys[index];
		const value = valueOwn(after, key);
		if (value === undefined) {
			const removal = removePair(ctx, pairs[index]);
			if (removal === undefined) return undefined;
			edits.push(removal);
			continue;
		}
		// Of a key written twice, only the pair the reader takes, its last, is edited.
		if (last.get(key) !== index) continue;
		edits.push(...pairEdits(ctx, pairs[index], key, valueOwn(before, key), value));
	}

	// An added key goes after the key that precedes it in `after`; before the first pair when none does.
	const groups = new Map<number, string[]>();
	let anchor = -1;
	for (const key of afterKeys) {
		if (known.has(key)) {
			anchor = last.get(key) ?? anchor;
			continue;
		}
		groups.set(anchor, [...(groups.get(anchor) ?? []), key]);
	}
	const pad = " ".repeat(keyStart(pairs[0]) - lineStart(src, keyStart(pairs[0])));
	for (const [index, group] of groups) {
		const block = linesOf(
			stringify(Object.fromEntries(group.map(key => [key, valueOwn(after, key)])), { lineWidth: 0 }),
		)
			.map(line => (line === "" ? line : pad + line))
			.join(eol);
		if (index === -1) {
			const start = pairStart(src, pairs[0]);
			if (start !== lineStart(src, start)) return undefined;
			edits.push({ start, end: start, text: block + eol });
		} else {
			// The block starts on the line after the anchor's last line, so it cannot fall inside a removal of that line.
			const at = endOfLine(src, valueEnd(src, pairs[index]));
			const after = nextLine(src, at);
			if (after === at) edits.push({ start: at, end: at, text: eol + block });
			else edits.push({ start: after, end: after, text: block + eol });
		}
	}
	return edits;
}

/** Edits that turn sequence `seq` from `before` into `after`; undefined when the sequence must be rewritten. */
function editSeq(ctx: Ctx, seq: YAMLSeq, before: unknown[], after: unknown[]): Edit[] | undefined {
	const { src, eol } = ctx;
	if (seq.flow || seq.items.length === 0 || seq.items.length !== before.length || after.length === 0) return undefined;
	const items: unknown[] = seq.items;
	const dashes: number[] = [];
	for (const item of items) {
		const range = rangeOf(item);
		const dash = range === undefined ? undefined : dashBefore(src, range[0]);
		if (dash === undefined) return undefined;
		dashes.push(dash);
	}
	const n = before.length;
	const m = after.length;
	let p = 0;
	while (p < n && p < m && sameValue(before[p], after[p])) p++;
	let s = 0;
	while (s < n - p && s < m - p && sameValue(before[n - 1 - s], after[m - 1 - s])) s++;
	const oldMid = n - p - s;
	const newMid = m - p - s;

	const edits: Edit[] = [];
	for (let i = 0; i < p; i++) edits.push(...itemEdits(ctx, items[i], before[i], after[i], dashes[i]));
	for (let k = 0; k < s; k++) {
		const i = n - s + k;
		edits.push(...itemEdits(ctx, items[i], before[i], after[m - s + k], dashes[i]));
	}
	if (oldMid === newMid) {
		for (let i = p; i < p + oldMid; i++) edits.push(...itemEdits(ctx, items[i], before[i], after[i], dashes[i]));
		return edits;
	}
	// The old middle items go and the new ones take their place, written from the first dash that goes.
	for (let i = p; i < p + oldMid; i++) {
		const range = rangeOf(items[i]);
		if (range === undefined || !isBlank(src, lineStart(src, dashes[i]), dashes[i])) return undefined;
		edits.push({
			start: lineStart(src, dashes[i]),
			end: nextLine(src, endOfLine(src, valueEndOf(src, items[i]))),
			text: "",
		});
	}
	if (newMid > 0) {
		const pad = " ".repeat(dashes[0] - lineStart(src, dashes[0]));
		const block = linesOf(stringify(after.slice(p, m - s), { lineWidth: 0 }))
			.map(line => (line === "" ? line : pad + line))
			.join(eol);
		if (p < n) {
			const at = lineStart(src, dashes[p]);
			edits.push({ start: at, end: at, text: block + eol });
		} else {
			const at = endOfLine(src, valueEndOf(src, items[n - 1]));
			edits.push({ start: at, end: at, text: eol + block });
		}
	}
	return edits;
}

/** Edits for one pair whose value changed from `before` to `after`, or whose alias needs writing out. */
function pairEdits(ctx: Ctx, pair: Pair, key: string, before: unknown, after: unknown): Edit[] {
	if (sameValue(before, after) && !containsStaleAlias(ctx, pair.value)) return [];
	if (isEmptyValue(ctx.src, pair)) {
		// An empty value is written just after its colon, so a comment after the colon keeps its place. An anchored empty value goes through replacePair, which keeps the anchor.
		const text = sameValue(before, after) ? undefined : inlineText(after);
		if (text === undefined || anchorOf(pair.value) !== undefined) return [replacePair(ctx, pair, key, after)];
		const at = colonAfterKey(ctx.src, pair);
		return [{ start: at, end: at, text: ` ${text}` }];
	}
	return editValue(ctx, pair.value, before, after) ?? [replacePair(ctx, pair, key, after)];
}

function itemEdits(ctx: Ctx, node: unknown, before: unknown, after: unknown, dash: number): Edit[] {
	if (sameValue(before, after) && !containsStaleAlias(ctx, node)) return [];
	return editValue(ctx, node, before, after) ?? [replaceItem(ctx, node, after, dash)];
}

/** Edits for the node of one value; undefined when the node has to be written again whole by its holder. */
function editValue(ctx: Ctx, node: unknown, before: unknown, after: unknown): Edit[] | undefined {
	if (isAlias(node)) return sameValue(before, after) && !aliasStale(ctx, node) ? [] : undefined;
	if (isMap(node) && isRecord(after) && isRecord(before)) return editMap(ctx, node, before, after);
	if (isSeq(node) && Array.isArray(after) && Array.isArray(before)) return editSeq(ctx, node, before, after);
	if (sameValue(before, after)) return [];
	if (isScalar(node)) {
		const edit = scalarEdit(ctx, node, after);
		return edit === undefined ? undefined : [edit];
	}
	return undefined;
}

/** Replaces a single-line plain or quoted scalar in place, so the comment after it stays where it is. */
function scalarEdit(ctx: Ctx, node: unknown, value: unknown): Edit | undefined {
	if (tagOf(node) !== undefined || anchorOf(node) !== undefined) return undefined;
	const range = rangeOf(node);
	if (range === undefined) return undefined;
	const start = range[0];
	const end = scalarEnd(ctx.src, node);
	if (end <= start || ctx.src.slice(start, end).includes("\n")) return undefined;
	const text = inlineText(value);
	return text === undefined ? undefined : { start, end, text };
}

/** Writes a pair again from its key and value; the whole pair's lines are its own, from its key to its value's end. */
function replacePair(ctx: Ctx, pair: Pair, key: string, value: unknown): Edit {
	const { src, eol } = ctx;
	const start = pairStart(src, pair);
	const keyAt = keyStart(pair);
	const pad = " ".repeat(keyAt - lineStart(src, keyAt));
	const valueAt = valueEnd(src, pair);
	const end = endOfLine(src, valueAt);
	const lines = linesOf(stringify({ [key]: value }, { lineWidth: 0 }));
	// The key keeps its source text (quotes included) and the comment after the value keeps its gap.
	const rendered = `${stringify(key, { lineWidth: 0 }).trimEnd()}:`;
	if (lines[0].startsWith(rendered)) {
		const sourceKey = src.slice(keyAt, scalarEnd(src, pair.key));
		const anchor = anchorOf(pair.value);
		const mark = anchor === undefined ? "" : ` &${anchor}`;
		lines[0] = `${sourceKey}:${mark}${lines[0].slice(rendered.length)}`;
	}
	lines[0] += trailingComment(src, valueAt);
	const firstPad = start === lineStart(src, start) ? pad : "";
	const text = lines.map((line, i) => (line === "" ? line : (i === 0 ? firstPad : pad) + line)).join(eol);
	return { start, end, text };
}

/** Writes sequence item `node` again from `value`; the item's lines begin at its dash. */
function replaceItem(ctx: Ctx, node: unknown, value: unknown, dash: number): Edit {
	const { src, eol } = ctx;
	const pad = " ".repeat(dash - lineStart(src, dash));
	const range = rangeOf(node);
	const end = endOfLine(src, range === undefined ? dash : valueEndOf(src, node));
	const lines = linesOf(stringify([value], { lineWidth: 0 }));
	const anchor = anchorOf(node);
	if (anchor !== undefined) {
		if (typeof value === "object" && value !== null) {
			lines.unshift(`- &${anchor}`);
			lines[1] = `  ${lines[1].slice(2)}`;
		} else {
			lines[0] = `- &${anchor} ${lines[0].slice(2)}`;
		}
	}
	lines[0] += trailingComment(src, range === undefined ? dash : valueEndOf(src, node));
	const text = lines.map((line, i) => (line === "" || i === 0 ? line : pad + line)).join(eol);
	return { start: dash, end, text };
}

/** Removes a pair's lines: its key line through its value, with any comment on those lines. Refused on a dash line. */
function removePair(ctx: Ctx, pair: Pair): Edit | undefined {
	const { src } = ctx;
	const start = pairStart(src, pair);
	if (start !== lineStart(src, start)) return undefined;
	return { start, end: nextLine(src, endOfLine(src, valueEnd(src, pair))), text: "" };
}

/** Applies `edits` back to front in source order; overlapping edits return undefined, so the caller writes in full. */
function applyEdits(src: string, edits: Edit[]): string | undefined {
	const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
	let out = "";
	let pos = 0;
	for (const edit of sorted) {
		if (edit.start < pos) return undefined;
		out += src.slice(pos, edit.start) + edit.text;
		pos = edit.end;
	}
	return out + src.slice(pos);
}

function readsAs(text: string, next: Rec): boolean {
	try {
		return sameValue(YAML.parse(text) ?? {}, next);
	} catch {
		return false;
	}
}

/** Equal the way the settings layer reads them: same keys and values, in the same order, since the order of some records
 * (model variants, prompt templates) is their precedence. A key whose value is undefined is absent. Cycles, which
 * aliases can make, compare as equal once they are entered on both sides. */
function sameValue(a: unknown, b: unknown, seen = new Map<object, object>()): boolean {
	if (isRecord(a) && isRecord(b)) {
		if (seen.get(a) === b) return true;
		seen.set(a, b);
		const keysA = liveKeys(a);
		const keysB = liveKeys(b);
		return (
			keysA.length === keysB.length && keysA.every((key, i) => key === keysB[i] && sameValue(a[key], b[key], seen))
		);
	}
	if (Array.isArray(a) && Array.isArray(b)) {
		if (seen.get(a) === b) return true;
		seen.set(a, b);
		return a.length === b.length && a.every((item, i) => sameValue(item, b[i], seen));
	}
	return Bun.deepEquals(a, b);
}

function liveKeys(record: Record<string, unknown>): string[] {
	return Object.keys(record).filter(key => record[key] !== undefined);
}

/** A key's value when the key is an own property of `record`; an inherited name, e.g. `constructor`, is no value. */
function valueOwn(record: Rec, key: string): unknown {
	return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The value at `path` in `root`, reading own properties only. */
function valueAt(root: unknown, path: Path): unknown {
	let node: unknown = root;
	for (const segment of path) {
		if (Array.isArray(node) && typeof segment === "number") node = node[segment];
		else if (isRecord(node) && typeof segment === "string") node = valueOwn(node, segment);
		else return undefined;
	}
	return node;
}

function collectAnchors(node: unknown, path: Path, out: Map<string, Path>): void {
	const name = anchorOf(node);
	if (name !== undefined) out.set(name, path);
	if (isMap(node)) {
		for (const pair of node.items) {
			const key = keyOf(pair);
			if (key !== undefined) collectAnchors(pair.value, [...path, key], out);
		}
	} else if (isSeq(node)) {
		node.items.forEach((item, index) => collectAnchors(item, [...path, index], out));
	}
}

/** Whether an alias reads an anchored value that differs from the one it read before. */
function aliasStale(ctx: Ctx, node: unknown): boolean {
	if (!isAlias(node)) return false;
	const path = ctx.anchors.get(node.source);
	if (path === undefined) return true;
	return !sameValue(valueAt(ctx.before, path), valueAt(ctx.next, path));
}

/** Whether an alias under `node` reads an anchored value that changed, so the holder that contains it must be written again. */
function containsStaleAlias(ctx: Ctx, node: unknown): boolean {
	if (isAlias(node)) return aliasStale(ctx, node);
	if (isMap(node)) return node.items.some(pair => containsStaleAlias(ctx, pair.value));
	if (isSeq(node)) return node.items.some(item => containsStaleAlias(ctx, item));
	return false;
}

function keyOf(pair: Pair): string | undefined {
	return isScalar(pair.key) ? String(pair.key.value) : undefined;
}

/** Offset where a pair's own text starts: its line start, or its key when a dash comes before it on the line. */
function pairStart(src: string, pair: Pair): number {
	const start = keyStart(pair);
	const line = lineStart(src, start);
	return isBlank(src, line, start) ? line : start;
}

function keyStart(pair: Pair): number {
	return rangeOf(pair.key)?.[0] ?? 0;
}

/** Whether the pair's value is empty: no value node, or a null scalar with no text of its own. */
function isEmptyValue(src: string, pair: Pair): boolean {
	const value = pair.value;
	if (value === null || value === undefined) return true;
	if (!isScalar(value) || value.value !== null) return false;
	const range = rangeOf(value);
	return range === undefined || isBlank(src, range[0], range[1]);
}

/** Offset just after the colon that follows a pair's key. */
function colonAfterKey(src: string, pair: Pair): number {
	const from = rangeOf(pair.key)?.[1] ?? 0;
	return src.indexOf(":", from) + 1;
}

/** Offset where a pair's text ends: its value, or the colon when the value is empty. */
function valueEnd(src: string, pair: Pair): number {
	if (isEmptyValue(src, pair)) return colonAfterKey(src, pair);
	return valueEndOf(src, pair.value);
}

/**
 * Offset where a parsed node's text ends. A block collection's recorded range runs to the start of the next line, so its
 * last child gives the end; a quoted scalar's recorded range stops early, so its quote is found.
 */
function valueEndOf(src: string, node: unknown): number {
	if (isMap(node) && !node.flow && node.items.length > 0) return valueEnd(src, node.items[node.items.length - 1]);
	if (isSeq(node) && !node.flow && node.items.length > 0) return valueEndOf(src, node.items[node.items.length - 1]);
	if (isScalar(node) && (node.type === Scalar.QUOTE_DOUBLE || node.type === Scalar.QUOTE_SINGLE)) {
		return scalarEnd(src, node);
	}
	return rangeOf(node)?.[1] ?? 0;
}

function scalarEnd(src: string, node: unknown): number {
	const range = rangeOf(node);
	if (range === undefined) return 0;
	if (!isScalar(node) || (node.type !== Scalar.QUOTE_DOUBLE && node.type !== Scalar.QUOTE_SINGLE)) return range[1];
	const quote = src[range[0]];
	for (let i = range[0] + 1; i < src.length; i++) {
		if (quote === '"' && src[i] === "\\") i++;
		else if (src[i] === quote) {
			if (quote === "'" && src[i + 1] === "'") i++;
			else return i + 1;
		}
	}
	return range[1];
}

/** The line end for a node ending at `offset`. A block scalar that keeps trailing blank lines ends on the line break. */
function endOfLine(src: string, offset: number): number {
	if (offset > 0 && src[offset - 1] === "\n") return src[offset - 2] === "\r" ? offset - 2 : offset - 1;
	return lineEnd(src, offset);
}

function rangeOf(node: unknown): Range | undefined {
	if (typeof node !== "object" || node === null || !("range" in node)) return undefined;
	const range = node.range;
	return Array.isArray(range) && typeof range[0] === "number" && typeof range[1] === "number"
		? [range[0], range[1]]
		: undefined;
}

function anchorOf(node: unknown): string | undefined {
	if (typeof node !== "object" || node === null || !("anchor" in node)) return undefined;
	return typeof node.anchor === "string" ? node.anchor : undefined;
}

function tagOf(node: unknown): string | undefined {
	if (typeof node !== "object" || node === null || !("tag" in node)) return undefined;
	return typeof node.tag === "string" ? node.tag : undefined;
}

/** The offset of the `-` that opens the sequence item whose text starts at `offset`. */
function dashBefore(src: string, offset: number): number | undefined {
	let at = offset - 1;
	while (at >= 0 && (src[at] === " " || src[at] === "\t")) at--;
	return at >= 0 && src[at] === "-" ? at : undefined;
}

function isBlank(src: string, start: number, end: number): boolean {
	return src.slice(start, end).trim() === "";
}

/** The comment after a value on its last line, with the gap before it; empty when the line holds nothing else. */
function trailingComment(src: string, at: number): string {
	const rest = src.slice(at, endOfLine(src, at));
	return /\s+#.*$/.exec(rest)?.[0] ?? "";
}

function inlineText(value: unknown): string | undefined {
	if (value === undefined || (typeof value === "object" && value !== null)) return undefined;
	const text = stringify(value, { lineWidth: 0 }).trimEnd();
	return text.includes("\n") ? undefined : text;
}

/** The lines of a stringified YAML value, without the line break it ends with. A keep-chomped block scalar's blank lines stay. */
function linesOf(stringified: string): string[] {
	const body = stringified.endsWith("\n") ? stringified.slice(0, -1) : stringified;
	return body.split("\n");
}

function lineStart(src: string, offset: number): number {
	return offset <= 0 ? 0 : src.lastIndexOf("\n", offset - 1) + 1;
}

/** The offset of the line break that ends the line holding `offset`, or the source's end; a CRLF's CR is not part of it. */
function lineEnd(src: string, offset: number): number {
	const newline = src.indexOf("\n", offset);
	if (newline === -1) return src.length;
	return newline > offset && src[newline - 1] === "\r" ? newline - 1 : newline;
}

/** The offset just past the line break that starts at `end`. */
function nextLine(src: string, end: number): number {
	if (src.startsWith("\r\n", end)) return end + 2;
	if (src[end] === "\n") return end + 1;
	return end;
}
