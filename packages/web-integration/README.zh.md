# @midscene/web

通过 AI 操作浏览器 UI、提取数据并进行断言。

- [Playwright 集成](https://www.midscenejs.com/zh/integrate-with-playwright.html)
- [Puppeteer 集成](https://www.midscenejs.com/zh/integrate-with-puppeteer.html)
- [Bridge 模式](https://www.midscenejs.com/zh/bridge-mode.html)

## Web 录制（实验性）

采集浏览器操作证据，供后续生成 YAML 或路书。录制器不执行回放，也不调用模型。
需要 Playwright 1.65 或更新版本（使用可移除的页面探针）以及 Google Chrome：

```sh
pnpm add @midscene/web playwright@^1.65.0
pnpm exec midscene-record web --url https://todomvc.com/examples/react/dist/ --out ./midscene_run/recordings/todo
```

在浏览器中操作，按 Enter 或 Ctrl+C 结束。非交互式调用可保持 stdin 打开并写入换行，
或发送 SIGINT。输出目录本身必须不存在，防止覆盖已有证据；父目录会按需创建。

macOS 可启动保留登录态的专用浏览器：

```sh
pnpm exec midscene-record browser chrome --port 9222 --url https://example.com
# 手动登录，再连接对应标签页录制：
pnpm exec midscene-record web --url https://example.com/ --out ./midscene_run/recordings/example --cdp http://127.0.0.1:9222
```

CDP 连接要求 URL 完全匹配。多个标签页匹配时，错误会列出 target ID，使用 `--tab <target-id>`
选择。断开录制器不会关闭已有浏览器。专用启动器也支持 `msedge`，目前仅支持 macOS；
其他系统可手动启动 Chromium，并传入本地 CDP 地址。

对已有 Playwright Chromium 页面使用 SDK：

```ts
import { WebRecorder, readTrace } from '@midscene/web/recorder';

const recorder = new WebRecorder(page);
try {
  await recorder.start('./midscene_run/recordings/demo');
  // 等待用户完成页面操作。
  await waitForUserToFinish();
  const directory = await recorder.stop();
  const trace = readTrace(directory);
} finally {
  await recorder.dispose(); // 移除探针，不关闭浏览器。
}
```

输出包含 `trace.json`（状态与帧元信息）、`events.jsonl`、`frames/*.jpg` 和 `brief.md`
（中立证据索引）。事件和图片在录制期间写入；只有成功完成保存才标记为 `complete`。
`readTrace` 拒绝读取不完整录制。中断产物应保留诊断，不应修改原始录制来凑下游测试通过。

**数据提示：** 截图、输入文本（包括密码）、文件名和 URL 不打码，请只录制允许保留的数据。
后续视觉模型可能接收截图；录制过程本身不调用模型。

当前覆盖顶层页面的点击、按键、文本编辑、选择、滚动、悬停效果、弹窗回答、已选文件名、
导航和弹出页。不采集 iframe 内部操作或文件内容。弹窗默认由用户处理，SDK 显式传入回调时
才自动回答。图片记录物理尺寸和页面标识，但 CSS 到图片的坐标映射标记为 `unknown`，
窗口缩放后也不猜测映射。时间为 Unix 毫秒时间戳。缺失的操作前后截图保持缺失，
不以其他画面替代。可以录制的操作不代表都可以用标准 YAML 表达。

[English](./README.md)
