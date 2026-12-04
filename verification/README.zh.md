# 指令与状态转换模型

[English](README.md)

这些 TLA+ 规约描述 Midscene 的 14 个生命周期协议。TLC 在各自的配置内穷举可达状态，并检查列出的不变量与时序性质。每份规约都单独运行。规约与 TypeScript 或 C++ 实现的一致性仍需通过实现测试和代码审查确认。

## 模型与源码

| 模型 | 入口 | 性质与范围 |
| --- | --- | --- |
| [PlanningLoop](PlanningLoop.tla) | [tasks.ts](../packages/core/src/agent/tasks.ts) | 末批动作错误和弱公平调度下的终止性。实例允许 6 次重规划、5 次可恢复错误。 |
| [TaskFlush](TaskFlush.tla) | [task-runner.ts](../packages/core/src/task-runner.ts) | 输出属于当前 flush，观察者失败后释放执行状态。两个任务、一次 flush。 |
| [RuntimeAdmission](RuntimeAdmission.tla) | [project-runtime.ts](../packages/core/src/test-runner/engine/project-runtime.ts) | Project 和 Document 从 setup 到 finish 的工作准入。单个 runtime，finish 只启动一次。 |
| [Registration](Registration.tla) | [execution-session.ts](../packages/core/src/yaml/execution-session.ts) | 先后两次注册时，释放函数只影响自己的注册。也用于进度监听器。 |
| [ScopeCleanup](ScopeCleanup.tla) | [resource-operations.ts](../packages/core/src/test-runner/engine/resource-operations.ts) | 两个操作、一个资源和两个清理函数。排空后逆序清理，保留截止时的快照。 |
| [FileAdmission](FileAdmission.tla) | [file-scheduler.ts](../packages/test/src/cli/file-scheduler.ts) | 三个 Project，各有两个文件。检查全局、Project 和单个 Project 的容量约束，含延迟释放。 |
| [DocumentScheduler](DocumentScheduler.tla) | [scheduler.ts](../packages/core/src/test-runner/engine/scheduler.ts) | 四个作业、两个 worker、两次重试。检查 worker 容量、重试上限和截止后的准入。 |
| [ReportOwnership](ReportOwnership.tla) | [report-session.ts](../packages/core/src/dump/report-session.ts) | 目录获取、writer 和回调准入，以及空会话的幂等清理。 |
| [SingleFlight](SingleFlight.tla) | [single-flight.ts](../packages/playground-app/src/controller/single-flight.ts) | 两个调用者共享同一操作，包含同步重入。扩展录制器也采用此协议。 |
| [BridgeEpoch](BridgeEpoch.tla) | [io-client.ts](../packages/web-integration/src/bridge-mode/io-client.ts) | 两代 socket，重连后计时器和回复仍归各自的连接。同代请求合并处理。 |
| [DeviceAcquisition](DeviceAcquisition.tla) | [device.ts](../packages/android/src/device.ts) | Android 和 HarmonyOS 初始化。检查探测成功、失败、重试以及等待期间的销毁。 |
| [FrameSource](FrameSource.tla) | [mjpeg-frame-source.ts](../packages/ios/src/mjpeg-frame-source.ts) | 两个帧标识和一个等待者，检查就绪状态和终止后的停机状态。网络和 JPEG 内容作抽象处理。 |
| [RecorderTimers](RecorderTimers.tla) | [recorder.ts](../packages/recorder/src/recorder.ts) | 初始导航计时器归属对应的录制会话，包含两代录制。 |
| [RdpDispatch](RdpDispatch.tla) | [main.cpp](../packages/computer/native/rdp/src/main.cpp) | 原生命令分发、参数有效性、连接准入和重复连接。FreeRDP 内部行为由环境提供。 |

## 运行 TLC

从仓库根目录运行。需要 Python 3、JDK 和 [TLA+ Tools v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4) 中的 tla2tools.jar。

```sh
python3 verification/check.py --jar /path/to/tla2tools.jar \
  --logs midscene_run/verification/tlc --check-legacy
```

14 个配置合计遍历 7,884 个不同状态，按配置分别计数。可选参数 `--check-legacy` 启用 16 个负对照，分别检查旧迁移规则是否破坏指定的不变量。每次运行的日志单独保存。

## 定位其他状态转换

```sh
mkdir -p midscene_run/verification
node verification/inventory.mjs > midscene_run/verification/inventory.jsonl
node verification/inventory.mjs --fields > midscene_run/verification/fields.jsonl
```

安装工作区依赖后，索引工具读取 Git 跟踪的 JS/TS 源码，为每个作用域列出分支、写入、调用和异步边界。字段视图列出同时被修改且出现在分支中的候选项。需要人工跟进跨进程通信、别名、动态分发和环境事件。Agent 缓存、浏览器页面管理、Studio 更新器及设备传输仍有未建模行为。
