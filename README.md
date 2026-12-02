<p align="center">
  <img alt="Midscene.js" width="180" src="https://github.com/user-attachments/assets/f60de3c1-dd6f-4213-97a1-85bf7c6e79e4"><br />
  <strong>Use the UI like a user<br />Vision-driven E2E testing in natural language</strong><br />
  A GUI Agent and E2E testing framework for web, mobile, and desktop.
</p>

<p align="center">
  <a href="https://www.midscenejs.com/get-started">Get started</a> ·
  <a href="https://www.midscenejs.com/get-started?scene=playground&platform=web">Try the Playground</a> ·
  <a href="https://www.midscenejs.com/">Website</a> ·
  English / <a href="./README.zh.md">简体中文</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@midscene/web"><img src="https://img.shields.io/npm/v/@midscene/web?style=flat-square&color=00a8f0" alt="npm version" /></a>
  <a href="https://npm-compare.com/@midscene/web/#timeRange=THREE_YEARS"><img src="https://img.shields.io/npm/dm/@midscene/web.svg?style=flat-square&color=00a8f0" alt="downloads" /></a>
  <a href="https://github.com/web-infra-dev/midscene/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square&color=00a8f0" alt="License" /></a>
  <a href="https://www.midscenejs.com/"><img src="https://badge.midscenejs.com/by-midscene" alt="E2E by Midscene.js" /></a>
  <a href="https://trendshift.io/repositories/12524"><img src="https://img.shields.io/badge/GitHub_Trending-featured-00a8f0?style=flat-square&logo=github" alt="Featured on GitHub Trending" /></a>
</p>

## Recreate user journeys to verify real experience

Real users interact with what's on the screen, not your DOM. As AI writes and refactors code faster than ever, what matters most in E2E testing is **recreating real user journeys to verify the actual experience**—yet most AI testing tools and Playwright MCP still translate intent into selector scripts, stuck in DOM replay.

Midscene skips script translation, using vision models to look at the screen, act on what's visible, and verify the rendered result directly:

![Selector-based E2E vs. Vision-driven Midscene](./apps/site/docs/public/images/vision-vs-selector-en.png)

### Models and cost

Midscene is model-agnostic — bring Doubao Seed, Qwen, DeepSeek, Gemini, GPT, Kimi, MiMo, or any OpenAI-compatible / self-hosted endpoint ([selection](https://www.midscenejs.com/model-selection) · [setup](https://www.midscenejs.com/model-api-setup)). Because screenshot-based actions avoid sending large DOM trees, everyday E2E runs cost fractions of a cent per step (`1280 × 720` / `720 × 1280` screenshots):

| Model | UI grounding steps / $1 | Est. test runs / $1 (10 steps/run) |
| --- | --- | --- |
| `deepseek-v4.1-flash` | ≈ 20,164 | ≈ 2,016 |
| `gpt-6-luna` | ≈ 4,901 | ≈ 490 |
| `seed-2.0-mini` | ≈ 4,640 | ≈ 464 |
| `qwen3.8-flash` | ≈ 4,141 | ≈ 414 |
| `gemini-3.8-flash` | ≈ 729 | ≈ 72 |

Estimated from screenshot pixel count and published reference prices. See the 35-model [model comparison report](https://www.midscenejs.com/model-comparison), public benchmark reports ([AndroidWorld](https://www.midscenejs.com/android-world-benchmark-report) 93.1% · [MobileWorld](https://www.midscenejs.com/mobile-world-benchmark-report) 78.6% · [AppControlBench](https://www.midscenejs.com/app-control-bench-report) 96.7%, $0.59 / 60 tasks), and [cross-platform showcases](https://www.midscenejs.com/showcases).

## Integrate with your workflow

Use the same visual Agent in YAML with [Midscene Test](https://www.midscenejs.com/midscene-test/use), or directly in [Playwright Test](https://www.midscenejs.com/integrate-with-playwright), [Rstest](https://www.midscenejs.com/sdk/rstest), or [Vitest](https://www.midscenejs.com/sdk/vitest):

**YAML (Midscene Test)**

```yaml
beforeEach:
  - gotoUrl: https://your-shop.example

cases:
  - name: Find headphones under $100
    steps:
      - aiAct: Search for headphones and filter the results to prices under $100
      - aiWaitFor: The filtered search results are visible
      - aiAssert: There are products in the search results, and each costs less than $100
```

**JavaScript (Playwright / Rstest / Vitest)**

```javascript
import { PlaywrightAgent } from '@midscene/web/playwright';

const agent = new PlaywrightAgent(page);

await agent.aiAct('Search for headphones and filter the results to prices under $100');
await agent.aiWaitFor('The filtered search results are visible');
await agent.aiAssert('There are products in the search results, and each costs less than $100');
```

### Core APIs

Mix three levels of control in the same test ([API reference](https://www.midscenejs.com/reference/#common)):

| Category | APIs | Use case |
| --- | --- | --- |
| Autonomous goal | `aiAct` | Multi-step flows with scrolling, branches, or popups |
| Precise single action | `aiTap`, `aiInput`, `aiHover`, `aiScroll`, `aiKeyboardPress` | Single fixed action — faster, lower cost, more predictable |
| Read-only insight | `aiAssert`, `aiQuery`, `aiWaitFor`, `aiBoolean`, `aiString`, `aiNumber` | Visual assertions and structured data extraction |

### One API, across platforms

| Platform | Integration |
| --- | --- |
| Web | [Playwright](https://www.midscenejs.com/integrate-with-playwright), [Puppeteer](https://www.midscenejs.com/integrate-with-puppeteer), or [desktop Chrome](https://www.midscenejs.com/bridge-mode) |
| Android | [Devices and emulators through ADB](https://www.midscenejs.com/platforms/android) |
| iOS | [Devices and simulators through WebDriverAgent](https://www.midscenejs.com/platforms/ios) |
| HarmonyOS | [HarmonyOS NEXT through HDC](https://www.midscenejs.com/platforms/harmonyos) |
| Desktop | [macOS, Windows, and Linux, with remote RDP support](https://www.midscenejs.com/platforms/desktop) |
| Custom interfaces | [Provide screenshots and action capabilities](https://www.midscenejs.com/integrate-with-any-interface) |

## Midscene Test: a testing framework built for AI

Beyond the GUI Agent SDK, Midscene provides a standalone E2E testing framework (`@midscene/test`). Stick with the SDK if you already have Playwright or Vitest suites; use [Midscene Test](https://www.midscenejs.com/midscene-test/overview) if you want a dedicated AI-native test project:

- **YAML + TypeScript Nodes:** keep test intent in YAML and encapsulate deterministic business logic (test data, APIs, cleanup) as reusable TypeScript Nodes.
- **Auto-generated Node Spec:** export registered Nodes and input schemas to Markdown so engineers and AI agents can author cases without reading TypeScript.
- **Execution & isolation:** multi-project orchestration (`--project`, tags), `maxConcurrentFiles` concurrency with per-file `fileSetup` isolation, reverse-order lifecycle cleanup (even on timeout or Ctrl+C), and retries.
- **Visual reports & CI:** interactive HTML replay (`Plan`, `Locate`, screenshots), official `midscene-action` with `#runner-step=last-error` deep links, and `summary.json` / `result.md` outputs in `midscene_run/`.

Docs: [Create a test project](https://www.midscenejs.com/midscene-test/use) · [Develop custom Nodes](https://www.midscenejs.com/midscene-test/extend) · [Lifecycle and concurrency](https://www.midscenejs.com/midscene-test/execution) · [Artifacts](https://www.midscenejs.com/midscene-test/running#unified-artifact-root-and-migration)

## Get started

- **Interactive setup guide** — answer a few questions in [Get started](https://www.midscenejs.com/get-started) to complete your first run.
- **Try it before writing tests** — [Web Playground (Chrome extension)](https://www.midscenejs.com/get-started?scene=playground&platform=web) or [mobile / desktop Playground](https://www.midscenejs.com/platforms).
- **Create a test project** — write YAML cases with [Midscene Test](https://www.midscenejs.com/midscene-test/use).
- **Write tests with code** — [Playwright Test](https://www.midscenejs.com/integrate-with-playwright) for web, [Rstest](https://www.midscenejs.com/sdk/rstest) / [Vitest](https://www.midscenejs.com/sdk/vitest) for mobile and desktop.
- **Run standalone scripts** — [JavaScript SDK](https://www.midscenejs.com/sdk/standalone).
- **Let AI coding agents operate your UI** — [Midscene Skills](https://www.midscenejs.com/skills).

## Resources

* Documentation: [https://www.midscenejs.com](https://www.midscenejs.com/)
* Sample projects: [midscene-example](https://github.com/web-infra-dev/midscene-example)
* API reference: [https://www.midscenejs.com/reference/#common](https://www.midscenejs.com/reference/#common)

## Community

* [Discord](https://discord.gg/2JyBHxszE4)
* [Follow us on X](https://x.com/midscene_ai)
* [Lark Group (飞书交流群)](https://applink.larkoffice.com/client/chat/chatter/add_by_link?link_token=693v0991-a6bb-4b44-b2e1-365ca0d199ba)

## Awesome Midscene

Projects that extend Midscene.js capabilities:

* [midscene-test-everything](https://github.com/web-infra-dev/midscene-test-everything) - Real-world hardware and platform integrations built on `@midscene/connect`, including a DOBOT MG400 robot arm for physical touchscreens and Bluetooth HID control (`ios-airlink`) for physical iPhones
* [midscene-ios](https://github.com/lhuanyu/midscene-ios) - iOS Mirror automation support for Midscene
* [midscene-pc](https://github.com/Mofangbao/midscene-pc) - PC operation device for Windows, macOS, and Linux
* [midscene-pc-docker](https://github.com/Mofangbao/midscene-pc-docker) - Docker image with Midscene-PC server pre-installed
* [Midscene-Python](https://github.com/Python51888/Midscene-Python) - Python SDK for Midscene automation
* [midscene-java](https://github.com/Master-Frank/midscene-java) by @Master-Frank - Java SDK for Midscene automation
* [midscene-java](https://github.com/alstafeev/midscene-java) by @alstafeev - Java SDK for Midscene automation

## Credits

We would like to thank the following projects:

- [Rsbuild](https://github.com/web-infra-dev/rsbuild) and [Rslib](https://github.com/web-infra-dev/rslib) for the build tools.
- [UI-TARS](https://github.com/bytedance/ui-tars) for the open-source agent model UI-TARS.
- [Qwen-VL](https://github.com/QwenLM/Qwen-VL) for the open-source multimodal model Qwen-VL.
- [scrcpy](https://github.com/Genymobile/scrcpy) and [yume-chan](https://github.com/yume-chan) for browser-based Android device control.
- [appium-adb](https://github.com/appium/appium-adb) for its JavaScript bridge to ADB.
- [appium-webdriveragent](https://github.com/appium/WebDriverAgent) for controlling XCTest from JavaScript.
- [YADB](https://github.com/ysbing/YADB) for improving text input performance.
- [libnut-core](https://github.com/nut-tree/libnut-core) for cross-platform native keyboard and mouse control.
- [Puppeteer](https://github.com/puppeteer/puppeteer) for browser automation and control.
- [Playwright](https://github.com/microsoft/playwright) for browser automation, control, and testing.

## Citation

If you use Midscene.js in your research or project, please cite:

```bibtex
@software{Midscene.js,
  author = {Xiao Zhou, Tao Yu, YiBing Lin},
  title = {Midscene.js: GUI Agent for E2E Testing.},
  year = {2025},
  publisher = {GitHub},
  url = {https://github.com/web-infra-dev/midscene}
}
```

## Star Midscene

If Midscene is useful to you, please give it a star.

[![Star History Chart](https://api.star-history.com/svg?repos=web-infra-dev/midscene&type=Date)](https://www.star-history.com/#web-infra-dev/midscene&Date)

## License

Midscene.js code is [MIT licensed](https://github.com/web-infra-dev/midscene/blob/main/LICENSE). The separately published `@midscene/benchmark-grounding` test set documents the licenses declared by its direct sources. See the [test set license and attribution](./packages/benchmark-grounding/LICENSE).
