# Local E2E pages

[中文](README.zh.md)

The suites start a loopback HTTP server on a free port and stop it after the tests. Keep page assets under `site/`. Use `registerSite(test)` in Playwright or `useSite()` in Rstest. Resolve the returned URL function during setup or a test. AI steps still call the configured model.

Android uses ADB reverse forwarding by default. Its emulator workflow can provide `MIDSCENE_ANDROID_TODO_URL`. HarmonyOS uses HDC reverse forwarding. The iOS simulator shares host loopback. For physical iOS, a remote Bridge browser, or HarmonyOS without forwarding, set `MIDSCENE_FIXTURE_HOST` to a specific host IPv4 address reachable from the device. This exposes the fixture server on that interface while it runs.

To run a standalone YAML file containing `MIDSCENE_FIXTURE_URL`, run `node scripts/e2e/site-server.js` at the repository root and copy its export command into the CLI shell. Keep the trailing slash. Use a reachable host address for physical devices. Stop the server with Ctrl+C.
