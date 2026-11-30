import {
  type AgentBehaviorInitArgs,
  agentBehaviorInitArgShape,
  extractAgentBehaviorInitArgs,
  getAgentInitArgsSignature,
  shouldRebuildAgentForInitArgs,
} from '@midscene/shared/agent-tools/agent-behavior-init-args';
import {
  BaseMidsceneTools,
  type InitArgSpec,
} from '@midscene/shared/agent-tools/base-tools';
import type { ToolDefinition } from '@midscene/shared/agent-tools/types';
import { reportCLIError, runToolsCLI } from '@midscene/shared/cli';
import { getDebug } from '@midscene/shared/logger';
import type { z } from 'zod';
import { Agent } from '../agent/agent';
import type { AbstractInterface } from '../device';
import { createReportCliCommands } from '../report-cli';
import type { AgentOpt } from '../types';

const debug = getDebug('skill:tools');

type SkillInitArgs = AgentBehaviorInitArgs & Record<string, unknown>;
type DeviceClass = new (...args: any[]) => AbstractInterface;
type RunnerOptions = NonNullable<Parameters<typeof runToolsCLI>[2]>;
export interface SkillCLIOptions extends RunnerOptions {
  scriptName: string;
  DeviceClass?: DeviceClass;
  /** Extra CLI initialization arguments (bare flags, namespaced internally). */
  args?: Record<string, z.ZodTypeAny>;
  createAgent?: (args: SkillInitArgs, agentOptions: AgentOpt) => Promise<Agent>;
  /** Lists actions without opening another device connection. */
  actionSpaceDevice?: Pick<AbstractInterface, 'actionSpace'>;
}

/** CLI tools generated from the action space of a served device. */
class SkillMidsceneTools extends BaseMidsceneTools<Agent, SkillInitArgs> {
  private lastInitArgsSignature?: string;

  protected readonly initArgSpec: InitArgSpec<SkillInitArgs>;

  constructor(private readonly options: SkillCLIOptions) {
    super();
    this.initArgSpec = {
      namespace: 'device',
      shape: { ...options.args, ...agentBehaviorInitArgShape },
      cli: { preferBareKeys: true },
    };
  }

  protected getCliReportSessionName() {
    return this.options.scriptName;
  }

  protected createTemporaryDevice() {
    if (this.options.actionSpaceDevice)
      return {
        actionSpace: () => this.options.actionSpaceDevice!.actionSpace(),
      };
    if (this.options.DeviceClass) return new this.options.DeviceClass();
    return { actionSpace: () => [] };
  }

  protected async ensureAgent(initArgs?: SkillInitArgs) {
    const signature = getAgentInitArgsSignature(initArgs);
    if (
      this.agent &&
      shouldRebuildAgentForInitArgs(this.lastInitArgsSignature, signature)
    ) {
      await this.agent
        .destroy()
        .catch((error) => debug('destroy failed:', error));
      this.agent = undefined;
    }
    if (this.agent) return this.agent;
    const agentOptions: AgentOpt = {
      ...(extractAgentBehaviorInitArgs(initArgs) ?? {}),
      ...(this.readCliReportAgentOptions() ?? {}),
    };
    if (this.options.createAgent) {
      this.agent = await this.options.createAgent(initArgs ?? {}, agentOptions);
    } else {
      if (!this.options.DeviceClass)
        throw new Error('runSkillCLI requires DeviceClass or createAgent');
      this.agent = new Agent(new this.options.DeviceClass(), agentOptions);
    }
    this.lastInitArgsSignature = signature;
    return this.agent;
  }

  protected preparePlatformTools(): ToolDefinition[] {
    return [
      {
        name: 'connect',
        description: 'Check the served device and start a new report session',
        schema: this.getAgentInitArgSchema(),
        cli: this.getAgentInitArgCliMetadata(),
        handler: async (args: Record<string, unknown>) => {
          const initArgs = this.extractAgentInitParam(args);
          this.commitCliReportSession(
            this.createNewCliReportSession('default'),
          );
          if (this.agent) {
            await this.agent
              .destroy()
              .catch((error) => debug('destroy failed:', error));
            this.agent = undefined;
            this.lastInitArgsSignature = undefined;
          }
          const agent = await this.ensureAgent(initArgs);
          const screenshot = await agent.interface.screenshotBase64();
          return {
            content: [
              {
                type: 'text',
                text: `Connected to ${agent.interface.describe?.() ?? agent.interface.interfaceType}`,
              },
              ...this.buildScreenshotContent(screenshot),
            ],
            isError: false,
          };
        },
      },
    ];
  }
}

/** Generate a CLI for a device class or asynchronous Agent factory. */
export function runSkillCLI(options: SkillCLIOptions): Promise<void> {
  if (!options.DeviceClass && !options.createAgent)
    throw new Error('runSkillCLI requires DeviceClass or createAgent');
  return runToolsCLI(new SkillMidsceneTools(options), options.scriptName, {
    ...options,
    extraCommands: options.extraCommands ?? createReportCliCommands(),
  }).catch((error) => {
    process.exit(reportCLIError(error));
  });
}
