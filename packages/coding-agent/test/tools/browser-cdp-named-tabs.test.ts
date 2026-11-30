/**
 * Two named tabs opened through one `app.cdp_url` endpoint keep their own pages (issue #15256): the second open
 * must not navigate or adopt the page the first tab drives.
 */

import { describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/sdk";
import { createBrowserPrelude } from "@oh-my-pi/pi-coding-agent/tools/browser";
import { findFreeCdpPort, gracefulKillTreeOnce, waitForCdp } from "@oh-my-pi/pi-coding-agent/tools/browser/attach";
import { ensureChromiumExecutable, RENDERER_PRIORITY_ARGS } from "@oh-my-pi/pi-coding-agent/tools/browser/launch";
import { getTab } from "@oh-my-pi/pi-coding-agent/tools/browser/tab-supervisor";
import { TempDir } from "@oh-my-pi/pi-utils";
import { chromiumAvailable } from "./chromium-probe";

const CHROMIUM_AVAILABLE = await chromiumAvailable();

// Explicit profiles keep the real OS keystore, so bypass it here or macOS blocks each spawn on a keychain dialog.
const CHROME_FLAGS = [
	"--headless=new",
	"--no-sandbox",
	"--no-first-run",
	"--no-default-browser-check",
	"--use-mock-keychain",
	"--password-store=basic",
	...RENDERER_PRIORITY_ARGS,
];
const TITLE = "return await tab.title();";

function makeSession(): ToolSession {
	return {
		cwd: process.cwd(),
		hasUI: false,
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
		settings: Settings.isolated({
			"browser.webkit": false,
			"browser.enabled": true,
			"browser.headless": true,
		}),
	};
}

/** The browser prelude on a fresh session; disposing it closes every tab it opened. */
function makePrelude(toolCallId: string) {
	const session = makeSession();
	const prelude = createBrowserPrelude(session);
	const opened = new Set<string>();
	const invoke = (parameters: { action: string; name?: string; [key: string]: unknown }, signal?: AbortSignal) => {
		if (parameters.action === "open" && parameters.name) opened.add(parameters.name);
		return prelude.invoke(parameters, { session, toolCallId, signal });
	};
	const run = async (name: string, code: string) => (await invoke({ action: "run", name, code })).details;
	const dispose = async () => {
		for (const name of opened) await invoke({ action: "close", name, kill: true }).catch(() => {});
	};
	return { invoke, run, [Symbol.asyncDispose]: dispose };
}

const uniqueName = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

/** Real headless Chromium on a free CDP port with its own profile, killed and removed on dispose. */
async function spawnChromium(prefix: string) {
	const exe = await ensureChromiumExecutable();
	if (!exe) throw new Error("Expected a Chromium executable");
	const root = await TempDir.create(`@${prefix}`);
	const profile = root.join("profile");
	const port = await findFreeCdpPort();
	const child = Bun.spawn([exe, ...CHROME_FLAGS, `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`], {
		stdin: "ignore",
		stdout: "ignore",
		stderr: "ignore",
	});
	const dispose = async () => {
		await gracefulKillTreeOnce(child.pid);
		await child.exited;
		await root.remove();
	};
	const cdpUrl = `http://127.0.0.1:${port}`;
	await waitForCdp(cdpUrl, 15_000).catch(async error => {
		await dispose();
		throw error;
	});
	return { cdpUrl, [Symbol.asyncDispose]: dispose };
}

describe("named tabs on a shared app.cdp_url endpoint", () => {
	test.skipIf(!CHROMIUM_AVAILABLE)(
		"a second named tab opens its own page and leaves the first tab's page alone",
		async () => {
			await using chromium = await spawnChromium("omp-cdp-named-tabs-");
			await using prelude = makePrelude("cdp-named-tabs");
			const app = chromium.cdpUrl;
			const first = uniqueName("login");
			const second = uniqueName("code");
			await prelude.invoke({
				action: "open",
				name: first,
				url: "data:text/html,<title>first-named-tab</title>",
				timeout: 15,
				app,
			});
			await prelude.invoke({
				action: "open",
				name: second,
				url: "data:text/html,<title>second-named-tab</title>",
				timeout: 15,
				app,
			});
			expect(await prelude.run(first, TITLE)).toMatchObject({ value: "first-named-tab" });
			expect(await prelude.run(second, TITLE)).toMatchObject({ value: "second-named-tab" });
			expect(getTab(first)?.targetId).toBeDefined();
			expect(getTab(second)?.targetId).not.toBe(getTab(first)?.targetId);
		},
		60_000,
	);
});
