import {
	type Document,
	isAlias,
	isMap,
	isPair,
	isScalar,
	isSeq,
	parseDocument,
	type Pair,
	Scalar,
	stringify,
	visit,
	type YAMLMap,
	type YAMLSeq,
} from "yaml";
import { isRecord, stringifyYamlConfig } from "@oh-my-pi/pi-utils";

interface Edit {
	start: number;
	end: number;
	text: string;
}

const BOM = "\uFEFF";

/**
 * Returns `source` with its values changed to `next`. Only the text of the changed values, added keys and removed
 * keys is edited, so comments, quoting, blank lines, indentation and the line-break style survive. Text that is empty
 * or does not parse as a mapping is written in full. A change the splice refuses goes through the document API, which
 * re-indents the file; a file with anchors or aliases is written in full then, since rewriting an anchored value would
 * also change every alias that reads it.
 */
export function reconcileYamlConfig(source: string, next: Record<string, unknown>): string {
	const text = reconcileText(source, next);
	// A byte-order mark is not part of the value, but a write keeps the file's mark.
	return source.startsWith(BOM) && !text.startsWith(BOM) ? `${BOM}${text}` : text;
}

function reconcileText(source: string, next: Record<string, unknown>): string {
	if (source.trim() === "") return stringifyYamlConfig(next);
	// A key written twice reads back as its last value, the same way the settings reader parses it, so it is edited in place.
	const doc = parseDocument(source, { uniqueKeys: false });
	if (doc.errors.length > 0) return stringifyYamlConfig(next);
	const before: unknown = doc.toJS() ?? {};
	if (!isRecord(before)) return stringifyYamlConfig(next);
	if (sameValue(before, next)) return source;
	const eol = source.includes("\r\n") ? "\r\n" : "\n";

	// A file of comments alone has no mapping yet, so every key is new and goes after the comments.
	if (doc.contents === null || isMarkerOnly(source, doc.contents)) return appendKeys(source, eol, next);

	const edits: Edit[] = [];
	if (isMap(doc.contents) && spliceMap(source, doc.contents, before, next, edits, eol)) {
		return applyEdits(source, edits);
	}

	if (!isMap(doc.contents) || hasAnchorsOrAliases(doc)) return stringifyYamlConfig(next);
	reconcileMap(doc, doc.contents, before, next);
	const text = doc.toString({ lineWidth: 0 });
	// Bun's reader counts each line break inside a folded quoted string twice when it is CRLF, so such a string keeps LF.
	return eol === "\r\n" && !hasMultilineString(doc) ? text.replaceAll("\n", "\r\n") : text;
}

/** Text edits that turn the block mapping `map` from `before` into `after`; false when a change needs the document API. */
function spliceMap(
	source: string,
	map: YAMLMap,
	before: Record<string, unknown>,
	after: Record<string, unknown>,
	edits: Edit[],
	eol: string,
): boolean {
	// A mapping emptied by removals would be written as a bare null key, which reads back differently. An anchored
	// mapping is read through its aliases too, so a change inside it is written in full.
	if (map.flow || map.items.length === 0 || isAnchored(map) || !keyOrderKept(before, after)) return false;
	if (liveKeys(after).length === 0) return false;
	const first = map.items[0];
	if (!isScalar(first.key)) return false;
	const column = columnOf(source, first.key.range?.[0] ?? 0);

	const seen = new Set<string>();
	for (const pair of map.items) {
		if (!isScalar(pair.key)) return false;
		const key = String(pair.key.value);
		seen.add(key);
		const value = after[key];
		if (value === undefined) {
			// Removing an anchored node would leave the aliases that read it unresolved.
			if (hasAnchor(pair)) return false;
			edits.push(removePairLines(source, pair));
			continue;
		}
		if (sameValue(before[key], value)) continue;
		const node = pair.value;
		if (isScalar(node) && node.range) {
			// An empty value, a tagged or anchored value, or a block scalar has a range that the text cannot be spliced into.
			const [start, end] = node.range;
			const text = inlineText(value);
			if (text === undefined || node.tag !== undefined || hasAnchor(node) || end <= start) return false;
			if (/[\r\n]/.test(source.slice(start, end))) return false;
			edits.push({ start, end, text });
			continue;
		}
		if (isSeq(node) && Array.isArray(value)) {
			if (hasAnchor(node)) return false;
			const edit = sequenceEdit(source, node, value, eol);
			if (!edit) return false;
			edits.push(edit);
			continue;
		}
		if (isMap(node) && isRecord(value) && isRecord(before[key])) {
			if (!spliceMap(source, node, before[key], value, edits, eol)) return false;
			continue;
		}
		return false;
	}

	const added = liveKeys(after).filter(key => !seen.has(key));
	if (added.length === 0) return true;
	// New keys go after the last pair, so that pair must be a single-line plain value that is kept.
	const last = map.items[map.items.length - 1];
	const lastKey = isScalar(last.key) ? String(last.key.value) : undefined;
	const anchor = anchorOf(last);
	if (lastKey === undefined || after[lastKey] === undefined || anchor === undefined) return false;
	// A keep-chomped block scalar owns the blank lines after it, which the insertion would land in front of.
	if (hasBlockScalar(last.value)) return false;
	const lineEnd = source.indexOf("\n", contentEnd(source, anchor));
	// The insertion goes in front of a CRLF break, so the break that ends the last pair stays whole.
	const at = lineEnd === -1 ? source.length : lineEnd - (source[lineEnd - 1] === "\r" ? 1 : 0);
	// An edit inside the last pair (a removed nested key, say) would cover the insertion point.
	if (edits.some(edit => edit.end > at || (edit.start === at && edit.end === at))) return false;
	const text = blockText(after, added, " ".repeat(column), eol);
	edits.push({ start: at, end: at, text: `${eol}${text}${lineEnd === -1 ? eol : ""}` });
	return true;
}

/** Text that writes sequence `value` over the block text of `node`, or undefined when that text cannot hold it. */
function sequenceEdit(source: string, node: YAMLSeq, value: unknown[], eol: string): Edit | undefined {
	if (node.flow || !node.range) return undefined;
	const start = node.range[0];
	const stop = contentEnd(source, node.range[1]);
	// A comment inside the sequence's text would be replaced along with it.
	if (stop <= start || source.slice(start, stop).includes("#")) return undefined;
	const pad = " ".repeat(columnOf(source, start));
	// The first line starts at the sequence's own column, where the source text already stands.
	const text = blockLines(stringify(value, { lineWidth: 0 }), pad, eol).slice(pad.length);
	return { start, end: stop, text };
}

/** Rewrites the nodes of `map` that differ from `before` so that it reads back as `after`, keeping the rest. */
function reconcileMap(
	doc: Document,
	map: YAMLMap,
	before: Record<string, unknown>,
	after: Record<string, unknown>,
): void {
	for (const key of Object.keys(before)) {
		if (after[key] !== undefined) continue;
		// Every pair under the key goes: a key written twice reads back as its last value.
		for (let index = map.items.length - 1; index >= 0; index--) {
			if (keyIs(map.items[index], key)) map.items.splice(index, 1);
		}
	}
	for (const key of liveKeys(after)) {
		if (sameValue(before[key], after[key])) continue;
		const pairs = map.items.filter(candidate => keyIs(candidate, key));
		if (pairs.length === 0) {
			map.add(doc.createPair(key, after[key]));
			continue;
		}
		// A key written twice is replaced whole, since none of its pairs alone is the value that was read back.
		if (pairs.length > 1) {
			for (const pair of pairs) pair.value = doc.createNode(after[key]);
			continue;
		}
		const [pair] = pairs;
		const node = pair.value;
		if (isMap(node) && isRecord(before[key]) && isRecord(after[key])) {
			reconcileMap(doc, node, before[key], after[key]);
		} else if (isSeq(node) && Array.isArray(after[key])) {
			reconcileSeq(doc, node, after[key]);
		} else if (isScalar(node) && (typeof after[key] !== "object" || after[key] === null)) {
			// Keep the node so its trailing comment stays with the key; an explicit tag would outlive the value.
			node.value = after[key];
			node.tag = undefined;
		} else {
			pair.value = doc.createNode(after[key]);
		}
	}
	// Written pairs follow the order of `after`, which is the order the settings layer reads them in.
	const position = new Map(liveKeys(after).map((key, index) => [key, index]));
	map.items.sort((a, b) => (position.get(keyName(a)) ?? 0) - (position.get(keyName(b)) ?? 0));
}

/** Rewrites the items of `seq` in place, so an item's comment stays with the item that keeps its place. */
function reconcileSeq(doc: Document, seq: YAMLSeq, value: unknown[]): void {
	seq.items.splice(value.length);
	value.forEach((item, index) => {
		const node = seq.items[index];
		if (node === undefined) {
			seq.items.push(doc.createNode(item));
		} else if (isScalar(node) && (item === null || typeof item !== "object")) {
			node.value = item;
			node.tag = undefined;
		} else {
			seq.items[index] = doc.createNode(item);
		}
	});
}

/** A document whose only content is an empty scalar, such as a `---` marker, with the text around it being comments. */
function isMarkerOnly(source: string, node: unknown): boolean {
	if (!isScalar(node) || node.value !== null || !node.range) return false;
	return source.slice(node.range[0], node.range[1]).trim() === "";
}

function hasMultilineString(doc: Document): boolean {
	let found = false;
	visit(doc, {
		Scalar(_key, node) {
			if (typeof node.value === "string" && node.value.includes("\n")) {
				found = true;
				return visit.BREAK;
			}
		},
	});
	return found;
}

function keyName(pair: Pair): string {
	return isScalar(pair.key) ? String(pair.key.value) : "";
}

/** Whether the pair's key reads as `key`: YAML may store a numeric key, which the settings object names by string. */
function keyIs(pair: Pair, key: string): boolean {
	return keyName(pair) === key;
}

/**
 * Equal as the settings layer reads them: same keys and values, in the same order, since the order of some records
 * (model variants, prompt templates) is their precedence. A key whose value is undefined is absent. Cycles, which
 * aliases can make, compare as equal once they are entered on both sides.
 */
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

/** Whether `after` keeps `before`'s keys in their order, with new keys last: the only order a text edit writes. */
function keyOrderKept(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
	const surviving = liveKeys(before).filter(key => after[key] !== undefined);
	const added = liveKeys(after).filter(key => !Object.hasOwn(before, key));
	const expected = [...surviving, ...added];
	const kept = liveKeys(after);
	return kept.length === expected.length && kept.every((key, i) => key === expected[i]);
}

function hasAnchorsOrAliases(doc: Document): boolean {
	let found = false;
	visit(doc, {
		Node(_key, node) {
			if (isAlias(node) || isAnchored(node)) {
				found = true;
				return visit.BREAK;
			}
		},
	});
	return found;
}

function isAnchored(node: unknown): boolean {
	return (node as { anchor?: string } | null | undefined)?.anchor !== undefined;
}

/** Whether `node`, or any node under it, carries an anchor that an alias may read. */
function hasAnchor(node: unknown): boolean {
	if (node === null || typeof node !== "object") return false;
	if (isAnchored(node)) return true;
	if (isPair(node)) return hasAnchor(node.key) || hasAnchor(node.value);
	if (isMap(node) || isSeq(node)) return node.items.some(hasAnchor);
	return false;
}

/** Whether a block scalar (| or >) is in the node: its text runs past its last line, so a splice cannot end at it. */
function hasBlockScalar(node: unknown): boolean {
	if (isScalar(node)) return node.type === Scalar.BLOCK_LITERAL || node.type === Scalar.BLOCK_FOLDED;
	if (isMap(node) || isSeq(node)) {
		return node.items.some(item =>
			isPair(item) ? hasBlockScalar(item.key) || hasBlockScalar(item.value) : hasBlockScalar(item),
		);
	}
	return false;
}

/** Offset where the pair's text ends: its value, or its key when the value is empty. */
function anchorOf(pair: Pair): number | undefined {
	if (pair.value === null || pair.value === undefined) return isScalar(pair.key) ? pair.key.range?.[1] : undefined;
	return endOf(pair.value);
}

/** The offset where a parsed node's text ends, if the parser recorded its range. */
function endOf(node: unknown): number | undefined {
	return (node as { range?: number[] } | null | undefined)?.range?.[1];
}

/** The text of a scalar value on one line, or undefined when the value needs the document API. */
function inlineText(value: unknown): string | undefined {
	if (value !== null && typeof value === "object") return undefined;
	const text = stringify(value, { lineWidth: 0 }).trimEnd();
	return text.includes("\n") ? undefined : text;
}

/** Block text of `keys` from `record`, each line indented by `pad`, with no line break after its last line. */
function blockText(record: Record<string, unknown>, keys: string[], pad: string, eol: string): string {
	return blockLines(stringify(Object.fromEntries(keys.map(key => [key, record[key]])), { lineWidth: 0 }), pad, eol);
}

/**
 * Indents stringified YAML by `pad`. Only the line break stringify ends with is dropped: a keep-chomped block
 * scalar's blank lines are part of its value, so they stay.
 */
function blockLines(stringified: string, pad: string, eol: string): string {
	return stringified
		.slice(0, -1)
		.split("\n")
		.map(line => (line === "" ? line : pad + line))
		.join(eol);
}

/** Appends `record`'s keys as block text after `source`, which holds comments, blank lines or a document marker only. */
function appendKeys(source: string, eol: string, record: Record<string, unknown>): string {
	const lead = source.endsWith("\n") ? "" : eol;
	return `${source}${lead}${blockText(record, liveKeys(record), "", eol)}${eol}`;
}

function removePairLines(source: string, pair: Pair): Edit {
	const keyRange = isScalar(pair.key) ? pair.key.range : undefined;
	const lineStart = keyRange ? source.lastIndexOf("\n", keyRange[0] - 1) + 1 : 0;
	// The first line's text starts after a byte-order mark, which the file keeps.
	const start = lineStart === 0 && source.startsWith(BOM) ? BOM.length : lineStart;
	const valueEnd = endOf(pair.value) ?? keyRange?.[1] ?? start;
	const lineEnd = source.indexOf("\n", contentEnd(source, valueEnd));
	return { start, end: lineEnd === -1 ? source.length : lineEnd + 1, text: "" };
}

/** `offset` moved back over the whitespace before it: a collection's range can run on past its last newline. */
function contentEnd(source: string, offset: number): number {
	let end = offset;
	while (end > 0 && /\s/.test(source[end - 1] ?? "")) end--;
	return end;
}

/** The indentation of the text at `offset`; a byte-order mark at the start of the file is not indentation. */
function columnOf(source: string, offset: number): number {
	const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
	const bom = lineStart === 0 && source.startsWith(BOM) ? BOM.length : 0;
	return offset - lineStart - bom;
}

function applyEdits(source: string, edits: Edit[]): string {
	let text = source;
	for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
		text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
	}
	return text;
}
