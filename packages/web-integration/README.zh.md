# @midscene/web

通过 AI 操作浏览器 UI、提取数据并进行断言。

- [Playwright 集成](https://www.midscenejs.com/zh/integrate-with-playwright.html)
- [Puppeteer 集成](https://www.midscenejs.com/zh/integrate-with-puppeteer.html)
- [Bridge 模式](https://www.midscenejs.com/zh/bridge-mode.html)

## Web 录制（实验性）

采集浏览器操作证据，供后续生成 YAML 或路书。录制器不执行回放，也不调用模型。
需要 Playwright 1.65 或更新版本（使用可移除的页面探针）及其自带的 Chromium：

```sh
pnpm add @midscene/web playwright@^1.65.0
pnpm exec playwright install chromium
pnpm exec midscene-record web --url https://todomvc.com/examples/react/dist/ --out ./midscene_run/recordings/todo
```

在浏览器中操作，按 Enter、Ctrl+C 或关闭录制窗口结束。非交互式调用可保持 stdin 打开并写入换行，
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
未观察到滚动前位置时，滚动事件省略 `from`；未知起点不能当作零，也不能据此推断方向。

[English](./README.md)

## 从录制生成 YAML

npm 包附带 [midscene-record-yaml Skill](./skills/midscene-record-yaml/SKILL.md)。
让编码 Agent 读取 `node_modules/@midscene/web/skills/midscene-record-yaml/SKILL.md`，
将完整录制目录转换成原生 Midscene Test 用例。npm 安装不会自动为 Agent 注册 Skill；
请显式引用该路径，或通过所用 Agent 的技能安装机制安装整个目录。

Skill 仅在开始录制后等待用户完成浏览器操作；录制结束后会自动展示业务意图大纲并
直接推进原生 YAML 与配置生成、每轮复位后用真实模型连续跑通三轮并保留报告（交付
XPath 加速时，纯 AI 和 XPath 两种模式各跑三轮），除非遇到阻塞或需要用户决策才暂停。
生成产物与摘要默认与用户常用语言保持一致，同时原样保留页面控件文案和实际输入值。没有录制时，也可使用实际浏览器探索证据。运行生成的测试需另外安装
`@midscene/test`。录制本身不需要模型配置，视觉验证需要。

CLI 默认使用自带的 Chromium；可用 `--browser chrome` 或 `--browser msedge` 选择已安装的浏览器，并默认采集祖先上下文。录制器会先在临时空白页检查探针能否移除，再操作用户标签页；其他集成仍支持较旧的 Playwright。启动前取消不会生成完整录制，初始化后失败会写入 `failure.json`。帧元数据保留原始 CDP 截屏数据，但不声明已验证的 CSS 到图片坐标映射。


看到 `Recording started` 后由用户操作浏览器。按 Enter、Ctrl+C 或关闭全部录制窗口可结束 CLI。
开始采集后的连接丢失也可带限制说明保存已收到的证据，但不代表用户主动关窗或业务步骤完整。
启动、页面崩溃、采集及写入失败仍标记为不完整。`lastObserved` 只是最后观察图，不是最终截图。

未处理的原生 alert、confirm 或 prompt 可能阻塞保存和探针清理。停止时遇到这类弹窗，
录制器会提示用户返回浏览器处理，之后继续保存。除非显式配置 `onDialog`，否则不会代替
用户回答。目前对未关闭弹窗的停止等待没有超时上限；再次按 Ctrl+C 也不会跳过它。

旧版因断连中断的录制可以恢复已落盘的引用，原始目录保持不变：

```sh
pnpm exec midscene-record recover --source ./interrupted --out ./recovered
```

恢复不会重新执行操作或推测缺失时间。写稿前要检查原始证据及恢复限制。
Skill 明确区分人工录制和自主探索，禁止读取被测应用源码或使用内部钩子；
交付 XPath 加速时，纯 AI（禁用定位缓存）和 XPath 两种模式各验证三轮。
