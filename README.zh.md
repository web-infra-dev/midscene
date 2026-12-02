<p align="center">
  <img alt="Midscene.js" width="180" src="https://github.com/user-attachments/assets/f60de3c1-dd6f-4213-97a1-85bf7c6e79e4"><br />
  <strong>像用户一样使用界面<br />视觉驱动的自然语言 E2E 测试</strong><br />
  面向 Web、移动端和桌面应用的 GUI Agent 与 E2E 测试框架。
</p>

<p align="center">
  <a href="https://www.midscenejs.com/zh/get-started">开始使用</a> ·
  <a href="https://www.midscenejs.com/zh/get-started?scene=playground&platform=web">体验 Playground</a> ·
  <a href="https://www.midscenejs.com/zh/">官网</a> ·
  <a href="./README.md">English</a> / 简体中文
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@midscene/web"><img src="https://img.shields.io/npm/v/@midscene/web?style=flat-square&color=00a8f0" alt="npm version" /></a>
  <a href="https://npm-compare.com/@midscene/web/#timeRange=THREE_YEARS"><img src="https://img.shields.io/npm/dm/@midscene/web.svg?style=flat-square&color=00a8f0" alt="downloads" /></a>
  <a href="https://github.com/web-infra-dev/midscene/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square&color=00a8f0" alt="License" /></a>
  <a href="https://www.midscenejs.com/zh/"><img src="https://badge.midscenejs.com/by-midscene" alt="E2E by Midscene.js" /></a>
  <a href="https://trendshift.io/repositories/12524"><img src="https://img.shields.io/badge/GitHub_Trending-featured-00a8f0?style=flat-square&logo=github" alt="Featured on GitHub Trending" /></a>
</p>

## 还原用户使用路径，验证真实的产品体验

真实用户面对的是屏幕，而不是 DOM。当 AI 写代码和重构越来越快，E2E 测试真正关键的是**还原用户使用路径、验证真实的产品体验**——但多数 AI 测试工具和 Playwright MCP 仍在把意图翻译成选择器脚本，停留在 DOM 回放的思路里。

Midscene 跳过脚本翻译，直接让视觉模型像用户一样看屏幕、操作界面并验证真实结果：

![传统 Selector E2E vs. 视觉驱动 Midscene](./apps/site/docs/public/images/vision-vs-selector-zh.png)

### 模型选择与成本

Midscene 不绑定厂商，支持豆包 Seed、千问 Qwen、DeepSeek、Gemini、GPT、Kimi、MiMo 及任意 OpenAI 兼容或自托管端点（[选型](https://www.midscenejs.com/zh/model-selection) · [配置](https://www.midscenejs.com/zh/model-api-setup)）。基于截图无需发送庞大的 DOM 树，以下是常见模型在 `1280 × 720` / `720 × 1280` 分辨率下的估算用量：

| 模型 | 每 $1 界面定位次数 | 约合完整测试（按 10 步/次） |
| --- | --- | --- |
| `deepseek-v4.1-flash` | ≈ 20,164 | ≈ 2,016 次 |
| `gpt-6-luna` | ≈ 4,901 | ≈ 490 次 |
| `seed-2.0-mini` | ≈ 4,640 | ≈ 464 次 |
| `qwen3.8-flash` | ≈ 4,141 | ≈ 414 次 |
| `gemini-3.8-flash` | ≈ 729 | ≈ 72 次 |

根据截图像素数与公开参考单价估算。详见 35 个主流模型的[对比评测报告](https://www.midscenejs.com/zh/model-comparison)、公开评测结果（[AndroidWorld](https://www.midscenejs.com/zh/android-world-benchmark-report) 93.1% · [MobileWorld](https://www.midscenejs.com/zh/mobile-world-benchmark-report) 78.6% · [AppControlBench](https://www.midscenejs.com/zh/app-control-bench-report) 96.7%，60 项任务总计 $0.59）与[跨平台案例](https://www.midscenejs.com/zh/showcases)。

## 多种集成方式，适配你的工程

同一套视觉 Agent 既可以用 [Midscene Test](https://www.midscenejs.com/zh/midscene-test/use) 写成 YAML，也可以直接接入 [Playwright Test](https://www.midscenejs.com/zh/integrate-with-playwright)、[Rstest](https://www.midscenejs.com/zh/sdk/rstest) 或 [Vitest](https://www.midscenejs.com/zh/sdk/vitest)：

**YAML（Midscene Test）**

```yaml
beforeEach:
  - gotoUrl: https://your-shop.example

cases:
  - name: 筛选 100 美元以下的耳机
    steps:
      - aiAct: 搜索耳机，然后将结果筛选为价格低于 100 美元
      - aiWaitFor: 筛选后的搜索结果已显示
      - aiAssert: 搜索结果中有商品，且每件商品价格都低于 100 美元
```

**JavaScript（Playwright / Rstest / Vitest）**

```javascript
import { PlaywrightAgent } from '@midscene/web/playwright';

const agent = new PlaywrightAgent(page);

await agent.aiAct('搜索耳机，然后将结果筛选为价格低于 100 美元');
await agent.aiWaitFor('筛选后的搜索结果已显示');
await agent.aiAssert('搜索结果中有商品，且每件商品价格都低于 100 美元');
```

### 核心 API

在同一个用例里按需组合三类能力（完整文档见 [API 参考](https://www.midscenejs.com/zh/reference/#common)）：

| 类别 | API | 适用场景 |
| --- | --- | --- |
| 自主规划执行 | `aiAct` | 多步流程，自动处理滚动、分支或突发弹窗 |
| 单步精确交互 | `aiTap`、`aiInput`、`aiHover`、`aiScroll`、`aiKeyboardPress` | 明确的单步动作，更快、更省 Token、更确定 |
| 只读校验与提取 | `aiAssert`、`aiQuery`、`aiWaitFor`、`aiBoolean`、`aiString`、`aiNumber` | 视觉断言与结构化数据提取，不触发操作 |

### 一套 API，覆盖不同平台

| 平台 | 接入方式 |
| --- | --- |
| Web | [Playwright](https://www.midscenejs.com/zh/integrate-with-playwright)、[Puppeteer](https://www.midscenejs.com/zh/integrate-with-puppeteer) 或[桌面 Chrome](https://www.midscenejs.com/zh/bridge-mode) |
| Android | [通过 ADB 连接真机或模拟器](https://www.midscenejs.com/zh/platforms/android) |
| iOS | [通过 WebDriverAgent 连接真机或模拟器](https://www.midscenejs.com/zh/platforms/ios) |
| HarmonyOS | [通过 HDC 连接 HarmonyOS NEXT](https://www.midscenejs.com/zh/platforms/harmonyos) |
| 桌面 | [macOS、Windows、Linux，支持远程 RDP](https://www.midscenejs.com/zh/platforms/desktop) |
| 自定义界面 | [提供截图与操作能力，即可接入](https://www.midscenejs.com/zh/integrate-with-any-interface) |

## Midscene Test：面向 AI 的测试框架

除了 GUI Agent SDK，Midscene 还提供独立的 E2E 测试框架（`@midscene/test`）。如果你已有 Playwright 或 Vitest 套件，直接沿用 SDK 即可；如果希望从零搭建面向 AI 的测试工程，可以使用 [Midscene Test](https://www.midscenejs.com/zh/midscene-test/overview)：

- **YAML + TypeScript Node 分层**：用 YAML 表达测试意图，将测试数据准备、API 调用与清理封装为可复用的 TypeScript Node。
- **自动生成 Node Spec**：导出已注册 Node 与参数 Schema 为 Markdown，人和 AI Agent 无需阅读 TypeScript 实现即可编写用例。
- **执行与隔离底座**：支持多 Project 跨端编排、`maxConcurrentFiles` 并发与 `fileSetup` 隔离、中断兜底清理（含超时与 Ctrl+C）及失败重试。
- **可视化报告与 CI**：交互式 HTML 回放（`Plan` / `Locate` / 截图）、官方 `midscene-action`（含 `#runner-step=last-error` 直达链接），以及保存在 `midscene_run/` 中的 `summary.json` / `result.md`。

文档：[创建测试项目](https://www.midscenejs.com/zh/midscene-test/use) · [编写自定义 Node](https://www.midscenejs.com/zh/midscene-test/extend) · [生命周期与并发](https://www.midscenejs.com/zh/midscene-test/execution) · [产物目录](https://www.midscenejs.com/zh/midscene-test/running#统一产物根与迁移)

## 开始使用

- **交互式接入向导**：在[开始使用](https://www.midscenejs.com/zh/get-started)中回答几个问题，完成第一次运行。
- **编写测试前先体验**：[Web Playground（Chrome 插件）](https://www.midscenejs.com/zh/get-started?scene=playground&platform=web) 或[移动端、桌面端 Playground](https://www.midscenejs.com/zh/platforms)。
- **创建测试工程**：用 [Midscene Test](https://www.midscenejs.com/zh/midscene-test/use) 编写 YAML 用例。
- **通过代码编写测试**：Web 接入 [Playwright Test](https://www.midscenejs.com/zh/integrate-with-playwright)，移动端和桌面端接入 [Rstest](https://www.midscenejs.com/zh/sdk/rstest) / [Vitest](https://www.midscenejs.com/zh/sdk/vitest)。
- **运行独立脚本**：[JavaScript SDK](https://www.midscenejs.com/zh/sdk/standalone)。
- **让 AI 编程 Agent 操作界面**：[Midscene Skills](https://www.midscenejs.com/zh/skills)。

## 资源

* 文档：[https://www.midscenejs.com/zh](https://www.midscenejs.com/zh)
* 示例项目：[midscene-example](https://github.com/web-infra-dev/midscene-example)
* API 参考：[https://www.midscenejs.com/zh/reference/#common](https://www.midscenejs.com/zh/reference/#common)

## 社区

* [Discord](https://discord.gg/2JyBHxszE4)
* [关注 X](https://x.com/midscene_ai)
* [飞书交流群](https://applink.larkoffice.com/client/chat/chatter/add_by_link?link_token=693v0991-a6bb-4b44-b2e1-365ca0d199ba)

## Awesome Midscene

扩展 Midscene.js 能力的项目：

* [midscene-test-everything](https://github.com/web-infra-dev/midscene-test-everything) - 基于 `@midscene/connect` 的真实硬件与平台接入案例，包含 DOBOT MG400 机械臂操作物理触屏，以及蓝牙 HID（`ios-airlink`）免越狱驱动 iPhone 真机
* [midscene-ios](https://github.com/lhuanyu/midscene-ios) - 面向 Midscene 的 iOS Mirror 自动化支持
* [midscene-pc](https://github.com/Mofangbao/midscene-pc) - 适配 Windows、macOS、Linux 的 PC 操作设备
* [midscene-pc-docker](https://github.com/Mofangbao/midscene-pc-docker) - 预装 Midscene-PC 服务端的 Docker 镜像
* [Midscene-Python](https://github.com/Python51888/Midscene-Python) - Midscene 自动化 Python SDK
* [midscene-java](https://github.com/Master-Frank/midscene-java) by @Master-Frank - Midscene 自动化 Java SDK
* [midscene-java](https://github.com/alstafeev/midscene-java) by @alstafeev - Midscene 自动化 Java SDK

## 致谢

感谢以下项目：

- [Rsbuild](https://github.com/web-infra-dev/rsbuild) 与 [Rslib](https://github.com/web-infra-dev/rslib) 提供构建工具支持。
- [UI-TARS](https://github.com/bytedance/ui-tars) 提供开源 Agent 模型 UI-TARS。
- [Qwen-VL](https://github.com/QwenLM/Qwen-VL) 提供开源多模态模型 Qwen-VL。
- [scrcpy](https://github.com/Genymobile/scrcpy) 与 [yume-chan](https://github.com/yume-chan) 让我们能在浏览器中控制 Android 设备。
- [appium-adb](https://github.com/appium/appium-adb) 提供 ADB 的 JavaScript 桥接。
- [appium-webdriveragent](https://github.com/appium/WebDriverAgent) 提供 JavaScript 操作 XCTest 能力。
- [YADB](https://github.com/ysbing/YADB) 提供 yadb 工具以提升文本输入性能。
- [libnut-core](https://github.com/nut-tree/libnut-core) 提供跨平台原生键鼠控制。
- [Puppeteer](https://github.com/puppeteer/puppeteer) 提供浏览器自动化与控制能力。
- [Playwright](https://github.com/microsoft/playwright) 提供浏览器自动化、控制与测试能力。

## 引用

如果你在研究或项目中使用了 Midscene.js，请引用：

```bibtex
@software{Midscene.js,
  author = {Xiao Zhou, Tao Yu, YiBing Lin},
  title = {Midscene.js: GUI Agent for E2E Testing.},
  year = {2025},
  publisher = {GitHub},
  url = {https://github.com/web-infra-dev/midscene}
}
```

## 为 Midscene 点个 Star

如果 Midscene 对你有帮助，欢迎点个 Star。

[![Star History Chart](https://api.star-history.com/svg?repos=web-infra-dev/midscene&type=Date)](https://www.star-history.com/#web-infra-dev/midscene&Date)

## 许可协议

Midscene.js 代码采用 [MIT 许可证](https://github.com/web-infra-dev/midscene/blob/main/LICENSE)。独立发布的 Grounding Benchmark 题集 `@midscene/benchmark-grounding` 记录各直接来源发布方声明的许可证。详见[题集许可与归属声明](./packages/benchmark-grounding/LICENSE)。
