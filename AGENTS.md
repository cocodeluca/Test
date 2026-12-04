# Live app inspection

## Development server

- This checkout runs Vite with `npm.cmd run dev` at `http://localhost:5173/` (`package.json` sets `host: localhost`, `port: 5173`, and `strictPort: true`).
- Check the URL with `Invoke-WebRequest -Uri 'http://localhost:5173' -UseBasicParsing` before starting the server. Reuse it when it returns HTTP 200; if it is down, inspect the port owner before restarting anything.
- In this managed Windows environment, Vite may fail inside the sandbox while loading `vite.config.ts` with an esbuild access-denied error. Do not change Vite configuration to work around that restriction; use an authorized outside-sandbox launch when needed.

## Browser workflow

- Prefer Codex's integrated browser when `cua.listBrowsers()` reports one. Open `http://localhost:5173/` in that browser and use its current page for navigation and inspection.
- If the browser host is unavailable, use `cua.getState()` to find the running Chrome window, bind it with `cua.getApp({ windowId })`, then navigate with `pressKey("CTRL+L")`, `typeText("http://localhost:5173/")`, and `pressKey("ENTER")`.
- Use the browser/app accessibility state to inspect page content and controls. Use `getScreenshot()` for visual review and `getAXState()` after navigation or UI actions to confirm the current page.
- To inspect runtime console errors in Chrome, open DevTools with F12, select Console, reload the local page, and review errors associated with the app. Do not treat unrelated browser-extension messages as app errors without checking their source.

## Playwright and data safety

- Playwright is not currently declared in `package.json` or installed in this checkout. Do not add it just for visual inspection; use the available browser controls. Recheck dependency state before choosing automation in a future session.
- Before any UI action that saves or otherwise changes app data, use a dedicated test/demo account or isolated test data and confirm the active account/environment. Never use real portfolio records, bank connections, or credentials for test operations.
- Existing `tmp-cdp-*.mjs` files are focused legacy smoke scripts and target the old `127.0.0.1:8081` URL; do not assume they match the current Vite URL or use them as a general browser harness.
