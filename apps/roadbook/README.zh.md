# Midscene 路书查看器

本工程负责路书页面、样式、JSON 调试视图、截图预览，以及 HTML 模板构建。它是私有工作区应用，不作为运行时包发布。

在仓库根目录执行 `pnpm exec nx build @midscene/roadbook`，生成 `apps/roadbook/dist/template.html` 并同步更新 Core 的独立 CJS 和 ESM 模板模块。Core 可以独立构建。查看器模板缺失或无效时，Core 会保留占位模块，已有路书仍可重放，生成新路书 HTML 前需要构建查看器。

修改展示时编辑 `viewer/index.html` 和 `viewer/json-view.mjs`。协议、校验、HTML 数据封装和重放位于 `packages/core/src/agent/`。

Core 构建后也会从现有 HTML 同步模板。两个模板模块由本应用声明为 Nx 输出，Core 的缓存排除它们；Report 采用相同的模块封装与校验规则。可执行 `pnpm --filter @midscene/core sync-roadbook-template` 单独修复模板，或执行 `node scripts/validate-core-roadbook-template.mjs` 核对构建一致性。已启动的 Node 进程仍使用其已加载的模块，更新后需重启进程。

## 生成和重放路书

执行 `pnpm exec nx run-many -t build -p @midscene/core @midscene/roadbook` 构建 Core 和路书查看器，配置 Midscene 模型后，在仓库根目录运行实验性生成器。

```sh
node apps/roadbook/scripts/generate-roadbook.mjs <report.html> [executionId]
```

请使用可信的本地报告。如果报告包含多次 aiAct 执行，先省略 ID 运行命令即可查看可选 ID。生成器复用实际操作点、动作和截图，将原始指令、动作日志、定位描述和参数（含输入原值）一次发送给模型，生成步骤描述。路书写入报告同目录下的 `<report>.story.html`，不会覆盖已有文件。建议重放前审核步骤描述。

即使设置了 `maxFallbacks: 0`，也需要同时配置默认模型和独立的 Replay 模型。可以使用环境变量，也可以将两者一起传入 Agent 的 `modelConfig`。传入后，该 Agent 只读取这个对象。Replay 不会使用默认模型进行路书匹配。

| 配置项 | 说明 |
| --- | --- |
| `MIDSCENE_REPLAY_MODEL_NAME` | 必填，Echo 部署的模型名 |
| `MIDSCENE_REPLAY_MODEL_BASE_URL` | 必填，服务地址，SDK 会追加 `/chat/completions` |
| `MIDSCENE_REPLAY_MODEL_FAMILY` | 必填，设置为 `echo` |
| `MIDSCENE_REPLAY_MODEL_API_KEY` | 服务要求鉴权时填写 |
| `MIDSCENE_REPLAY_MODEL_TIMEOUT` | 单次请求超时，默认 60000 毫秒，0 关闭超时 |
| `MIDSCENE_REPLAY_MODEL_RETRY_COUNT` | 默认重试一次，0 禁用重试 |
| `MIDSCENE_REPLAY_MODEL_RETRY_INTERVAL` | 重试间隔，默认 2000 毫秒 |

使用 Puppeteer 或 Playwright Agent 打开起始页面，传入路书的绝对路径。

```ts
await agent.replay(absoluteRoadbookPath, {
  fallbackStrategy: 'path-first',
  maxFallbacks: 2,
});
```

默认的 `path-first` 策略让 AI 完成中断的步骤，从下一步恢复路书重放。`goal-first` 策略让 AI 接管剩余任务。省略 `maxFallbacks` 表示不限接管次数，设为 `0` 表示一旦需要接管就报错。
