import { chromium } from "playwright-core";
import type { Project } from "./projects.js";
import type { Step } from "./types.js";
import { browserActionAllowed, type HookContext } from "./stepGuard.js";
import { MIN_SECRET_LENGTH, redact } from "./redact.js";
import { availableSecretNames } from "./secretsPrompt.js";

/** Minimal slice of playwright's Browser that fill_secret needs (injectable for tests). */
export interface CdpBrowser {
  contexts(): Array<{ pages(): unknown[] }>;
  close(): Promise<void>;
}
export type CdpConnect = (endpoint: string) => Promise<CdpBrowser>;
interface FillablePage {
  getByLabel(t: string): Locator;
  getByPlaceholder(t: string): Locator;
}
interface Locator {
  count(): Promise<number>;
  first(): { fill(v: string): Promise<void> };
}

export const defaultConnect: CdpConnect = (endpoint) =>
  chromium.connectOverCDP(endpoint) as unknown as Promise<CdpBrowser>;

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: true };
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/**
 * Handler for the workbench `fill_secret` tool. The model only ever supplies a label and a secret
 * NAME; the value is resolved from the server's environment and never appears in any result.
 */
export function makeFillSecret(o: {
  project: Project | undefined;
  getSteps: () => readonly Step[];
  getCtx: () => HookContext;
  cdpEndpoint: string;
  env: NodeJS.ProcessEnv;
  connect?: CdpConnect;
}) {
  const connect = o.connect ?? defaultConnect;
  return async ({ label, secretName }: { label: string; secretName: string }): Promise<ToolResult> => {
    const guard = browserActionAllowed(o.getSteps(), o.getCtx());
    if (guard.deny) return err(guard.reason ?? "fill_secret is not allowed right now.");

    const varName = o.project?.credentials[secretName];
    if (!o.project) return err("No project is configured for this run, so there are no secrets to fill.");
    if (!varName) {
      const names = availableSecretNames(o.project, o.env);
      return err(
        `Unknown secret name "${secretName}" for this project. ${names.length ? `Valid secret names: ${names.join(", ")}.` : "No stored secrets are configured."}`,
      );
    }
    const value = o.env[varName];
    if (!value) return err(`Secret "${secretName}" is not configured on the server.`);
    // Redaction ignores short values, so filling one could leak it into snapshots/events: refuse.
    if (value.length < MIN_SECRET_LENGTH) {
      return err(`Secret "${secretName}" is too short to be redacted safely (minimum ${MIN_SECRET_LENGTH} characters) and cannot be used.`);
    }

    let browser: CdpBrowser | undefined;
    try {
      browser = await connect(o.cdpEndpoint);
      const pages = browser.contexts().flatMap((c) => c.pages());
      const page = pages[pages.length - 1] as FillablePage | undefined; // newest page, as screencast.ts
      if (!page) return err("No open page to fill.");
      let loc = page.getByLabel(label);
      if ((await loc.count()) === 0) loc = page.getByPlaceholder(label);
      await loc.first().fill(value);
      return { content: [{ type: "text", text: `Filled "${label}" with secret "${secretName}".` }] };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(`fill_secret failed: ${redact(msg, [value])}`);
    } finally {
      // For a connectOverCDP browser, close() only drops our connection; the browser keeps running.
      await browser?.close().catch(() => {});
    }
  };
}
