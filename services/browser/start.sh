#!/usr/bin/env bash
# One shared Chromium. Playwright MCP drives it over CDP; the agent service
# attaches a second CDP session purely to screencast frames to the UI.
CHROME=$(ls /ms-playwright/chromium-*/chrome-linux/chrome | head -1)
exec "$CHROME" \
  --headless=new \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --remote-debugging-address=0.0.0.0 \
  --remote-debugging-port=9222 \
  --window-size=1366,850 \
  about:blank
