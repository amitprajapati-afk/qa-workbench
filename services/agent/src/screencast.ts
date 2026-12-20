import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";

/**
 * Attaches to the same Chromium that Playwright MCP is driving and streams
 * screencast frames for whichever page is currently in front. Playwright MCP
 * owns the browser; this class only watches.
 */
export class Screencast {
  private browser?: Browser;
  private session?: CDPSession;
  private page?: Page;
  private stopped = false;

  constructor(
    private cdpEndpoint: string,
    private onFrame: (jpegBase64: string) => void,
    private onLog: (msg: string) => void = () => {},
  ) {}

  async start() {
    this.browser = await chromium.connectOverCDP(this.cdpEndpoint);
    const attachToFront = async () => {
      const pages = this.browser!.contexts().flatMap((c) => c.pages());
      const front = pages[pages.length - 1];
      if (!front || front === this.page) return;
      await this.attach(front);
    };
    for (const ctx of this.browser.contexts()) {
      ctx.on("page", () => void attachToFront().catch((e) => this.onLog(String(e))));
    }
    // MCP may create its own context after we connect.
    const poll = setInterval(() => {
      if (this.stopped) return clearInterval(poll);
      attachToFront().catch((e) => this.onLog(String(e)));
    }, 1000);
  }

  private async attach(page: Page) {
    await this.detach();
    this.page = page;
    this.session = await page.context().newCDPSession(page);
    this.session.on("Page.screencastFrame", async (frame) => {
      this.onFrame(frame.data);
      try {
        await this.session?.send("Page.screencastFrameAck", { sessionId: frame.sessionId });
      } catch {
        /* session gone */
      }
    });
    await this.session.send("Page.startScreencast", {
      format: "jpeg",
      quality: 60,
      maxWidth: 1366,
      maxHeight: 850,
      everyNthFrame: 2,
    });
    this.onLog(`screencast attached: ${page.url()}`);
  }

  private async detach() {
    if (!this.session) return;
    try {
      await this.session.send("Page.stopScreencast");
      await this.session.detach();
    } catch {
      /* ignore */
    }
    this.session = undefined;
  }

  async stop() {
    this.stopped = true;
    await this.detach();
    // Do NOT close the browser — MCP owns it. Just drop our connection.
    await this.browser?.close().catch(() => {});
  }
}
