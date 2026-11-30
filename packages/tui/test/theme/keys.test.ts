import { describe, expect, it } from "bun:test";
import DARK from "../../src/theme/data/dark.json" with { type: "json" };
import { formatKey, formatKeys } from "../../src/theme/keys";
import type { ThemeJson } from "../../src/theme/schema";
import { createTheme } from "../../src/theme/theme";

describe("key hints read the theme's symbols.overrides", () => {
	// Issue #20926: a theme's `key.esc` override must replace the preset glyph in key hints.
	it("draws a theme override of key.esc instead of the nerd preset glyph", () => {
		const theme = createTheme({
			...(DARK as ThemeJson),
			symbols: { preset: "nerd", overrides: { "key.esc": "\u238b " } },
		});
		const style = { preset: theme.symbols.preset, platform: "darwin" as const, overrides: theme.symbols.overrides };
		expect(formatKey("escape", style)).toBe("\u238b ");
		expect(formatKeys(["escape", "enter"], style)).toBe(
			`\u238b /${formatKey("enter", { preset: "nerd", platform: "darwin" })}`,
		);
	});

	it("keeps the preset glyph for a key the theme does not override", () => {
		const theme = createTheme({
			...(DARK as ThemeJson),
			symbols: { preset: "nerd", overrides: { "key.esc": "\u238b " } },
		});
		const style = { preset: theme.symbols.preset, platform: "darwin" as const, overrides: theme.symbols.overrides };
		expect(formatKey("enter", style)).toBe(formatKey("enter", { preset: "nerd", platform: "darwin" }));
	});
});
