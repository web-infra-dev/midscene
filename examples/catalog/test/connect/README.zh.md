# {{PROJECT_NAME}}

这是用于接入 `@midscene/connect` 设备的 Midscene Test 项目。

如果创建时跳过安装，执行 `{{INSTALL_COMMAND}}`。安装后会自动生成 `midscene-node-spec.connect.md`；若禁用了安装脚本，手动执行 `{{RUN_NODES_COMMAND}}`。复制 `.env.example` 为 `.env`，按[模型配置指南](https://www.midscenejs.com/model-api-setup.html)配置模型。

配置后，在项目目录执行 `{{VERIFY_MODEL_COMMAND}}`，检查模型连接和 Midscene 兼容性。这一步不需要启动设备服务；若检查失败，请先参考[模型调试与可观测性](https://www.midscenejs.com/model-debugging-observability.html)排查，再运行测试。

按照[接入任意界面](https://www.midscenejs.com/midscene-connect.html)先启动设备服务（例如 `npx @midscene/connect serve ./your-device.mjs`），并在 `.env` 中配置 `MIDSCENE_CONNECT_URL`（默认 `http://127.0.0.1:5820`）；如果服务端启用了鉴权，再配置 `MIDSCENE_CONNECT_TOKEN`。

`cases/smoke.yaml` 包含一个基础的 `aiAssert` 和 `aiAsk` 屏幕检查用例，你可以直接替换或扩展为自己的业务测试。设备上定义的自定义动作既可以直接由 `aiAct` 调用，也可以通过内置的 `action` Node（`action: { name, params }`）显式调用，或在 `midscene.config.ts` 中用 `defineNode` 封装为独立 Node。

执行 `{{TEST_COMMAND}}` 运行测试。Node 列表见 `midscene-node-spec.connect.md`；修改配置中的 Node 后执行 `{{RUN_NODES_COMMAND}}` 刷新。用例串行运行，首次失败即停止后续用例（`test.bail: 1`）；失败时仍会保存报告并释放客户端连接，设备服务本身继续运行。报告位于 `midscene_run/report/`，结构化结果与诊断记录位于 `midscene_run/test-results/<runId>/`。可通过 `MIDSCENE_RUN_DIR` 修改产物根。

每份测试文件通过 `fileSetup` 创建独立 Agent，结束后释放。此模板连接一台设备服务，因此 Project 的 `maxConcurrentFiles` 固定为 1；提高此上限前，需要通过资源分配脚本为并发文件提供独立的 Connect 服务地址。
