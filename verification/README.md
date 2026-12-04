# Command and lifecycle models

[中文](README.zh.md)

These TLA+ specifications describe 14 Midscene lifecycle protocols. TLC explores reachable states within each configuration and checks its invariants and temporal properties. The modules run independently. Implementation tests and code review are needed to establish how closely each TypeScript or C++ implementation follows the specification.

## Models and source

| Model | Entry point | Properties and bounds |
| --- | --- | --- |
| [PlanningLoop](PlanningLoop.tla) | [tasks.ts](../packages/core/src/agent/tasks.ts) | Final action errors and eventual termination under weak fairness. Six replans and five recoverable errors. |
| [TaskFlush](TaskFlush.tla) | [task-runner.ts](../packages/core/src/task-runner.ts) | Output belongs to the current flush. Observer failure releases the runner. Two tasks, one flush. |
| [RuntimeAdmission](RuntimeAdmission.tla) | [project-runtime.ts](../packages/core/src/test-runner/engine/project-runtime.ts) | Project and Document admission from setup through finish. One runtime and a single finish owner. |
| [Registration](Registration.tla) | [execution-session.ts](../packages/core/src/yaml/execution-session.ts) | Disposer ownership across two registrations. Also applies to progress listeners. |
| [ScopeCleanup](ScopeCleanup.tla) | [resource-operations.ts](../packages/core/src/test-runner/engine/resource-operations.ts) | Two operations, one resource, two destructors. Drain and release in reverse order; preserve the cutoff snapshot. |
| [FileAdmission](FileAdmission.tla) | [file-scheduler.ts](../packages/test/src/cli/file-scheduler.ts) | Three projects with two files each. Global, project and local capacity, including delayed releases. |
| [DocumentScheduler](DocumentScheduler.tla) | [scheduler.ts](../packages/core/src/test-runner/engine/scheduler.ts) | Four jobs, two workers, two retries. Check worker capacity, retry limits and stop admitting work after cutoff. |
| [ReportOwnership](ReportOwnership.tla) | [report-session.ts](../packages/core/src/dump/report-session.ts) | Directory acquisition, writer and callback admission, and idempotent empty-session cleanup. |
| [SingleFlight](SingleFlight.tla) | [single-flight.ts](../packages/playground-app/src/controller/single-flight.ts) | Two callers sharing an operation, including synchronous re-entry. The extension recorder uses the same protocol. |
| [BridgeEpoch](BridgeEpoch.tla) | [io-client.ts](../packages/web-integration/src/bridge-mode/io-client.ts) | Two socket generations. Timer and reply ownership must survive reconnect. Requests within a generation are grouped. |
| [DeviceAcquisition](DeviceAcquisition.tla) | [device.ts](../packages/android/src/device.ts) | Android and HarmonyOS client initialization. Probe success or failure, retry, and destroy while awaiting the probe. |
| [FrameSource](FrameSource.tla) | [mjpeg-frame-source.ts](../packages/ios/src/mjpeg-frame-source.ts) | Readiness and terminal stop with two frame IDs and one waiter. Network and JPEG contents are abstract. |
| [RecorderTimers](RecorderTimers.tla) | [recorder.ts](../packages/recorder/src/recorder.ts) | Initial navigation timers are scoped to a recording. Two recording generations. |
| [RdpDispatch](RdpDispatch.tla) | [main.cpp](../packages/computer/native/rdp/src/main.cpp) | Native command dispatch, argument validity, connection admission and duplicate connects. FreeRDP internals are external. |

## Run TLC

Run from the repository root with Python 3, a JDK and the tla2tools.jar from [TLA+ Tools v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4).

```sh
python3 verification/check.py --jar /path/to/tla2tools.jar \
  --logs midscene_run/verification/tlc --check-legacy
```

The 14 fixed configurations cover 7,884 distinct states summed across runs. The optional `--check-legacy` flag runs 16 negative controls and checks that each specified invariant fails under the corresponding older transition rules. Each run writes its own log.

## Locate other transitions

```sh
mkdir -p midscene_run/verification
node verification/inventory.mjs > midscene_run/verification/inventory.jsonl
node verification/inventory.mjs --fields > midscene_run/verification/fields.jsonl
```

With workspace dependencies installed, the indexer reads tracked JS/TS sources and reports branches, writes, calls and async boundaries per scope. The field view lists candidates that both change and participate in a decision. Follow cross-process messages, aliases, dynamic dispatch and external events manually. Agent caches, browser page management, the Studio updater and device transports contain additional unmodeled behavior.
