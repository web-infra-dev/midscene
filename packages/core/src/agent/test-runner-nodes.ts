import { dirname, resolve } from 'node:path';
import {
  AGENT_AI_CONTEXT_KEYS,
  AI_API_NAMES,
  API_NAMES,
  apiName,
} from '@midscene/shared/agent-tools/agent-context';
import { z } from 'zod/v4';
import type { TUserPrompt } from '../common';
import { inputStrategies } from '../device/input-strategy';
import { NodeExecutionError } from '../test-runner/errors';
import type { NodeReportCollector } from '../test-runner/node/types';
import type { LocateOption, ScrollParam } from '../yaml';
import { buildDetailedLocateParam } from '../yaml/utils';
import type { Agent } from './agent';
import { executeObserve } from './observe-node';

export interface AgentTestRunnerNodeResult<TData = unknown> {
  summary?: string;
  data?: TData;
}

export interface AgentTestRunnerNodeExecutionContext {
  /** Absolute path of the workflow that defined this step, when file-backed. */
  sourceFile?: string;
  signal: AbortSignal;
  /** Optional when the caller runs this Node outside the Test Runner. */
  report?: Pick<
    NodeReportCollector,
    'deadlineAt' | 'setFailureAnalysis' | 'addWarning'
  >;
  /** The registered spelling used by a built-in Node alias. */
  nodeName?: string;
}

/** Agent-owned Node description consumed by Test Runner adapters. */
export interface AgentTestRunnerNodeDefinition<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TData = unknown,
> {
  name: string;
  /** Canonical name for display. The original name still selects the implementation. */
  aliasFor?: string;
  title?: string;
  description?: string;
  /** Node input field populated by YAML string shorthand; omit to disable. */
  stringInputKey?: string | false;
  inputSchema: z.ZodObject;
  outputSchema?: z.ZodType;
  outputDescription?: string;
  execute(
    agent: unknown,
    input: TInput,
    context: AgentTestRunnerNodeExecutionContext,
  ):
    | Promise<AgentTestRunnerNodeResult<TData> | undefined>
    | AgentTestRunnerNodeResult<TData>
    | undefined;
}

/** Static capability implemented by Agent classes that expose Runner Nodes. */
export interface AgentTestRunnerNodeProvider {
  getTestRunnerNodeDefinitions(): readonly AgentTestRunnerNodeDefinition[];
}

type AnyAgentMethod = (...args: any[]) => unknown;
type AgentMethodName<TAgent extends object> = {
  [TKey in keyof TAgent]-?: TAgent[TKey] extends AnyAgentMethod ? TKey : never;
}[keyof TAgent] &
  string;
type AgentMethod<
  TAgent extends object,
  TMethod extends AgentMethodName<TAgent>,
> = Extract<TAgent[TMethod], AnyAgentMethod>;

export interface DefineAgentTestRunnerNodeOptions<
  TAgent extends object,
  TMethod extends AgentMethodName<TAgent>,
  TSchema extends z.ZodObject,
  TData = unknown,
> extends Pick<
    AgentTestRunnerNodeDefinition,
    'outputSchema' | 'outputDescription'
  > {
  method: TMethod;
  name?: string;
  title?: string;
  description?: string;
  stringInputKey?: (keyof z.output<TSchema> & string) | false;
  inputSchema: TSchema;
  toArgs(
    input: z.output<TSchema>,
    context: AgentTestRunnerNodeExecutionContext,
  ): Parameters<AgentMethod<TAgent, TMethod>>;
  toResult?(
    result: Awaited<ReturnType<AgentMethod<TAgent, TMethod>>>,
    input: z.output<TSchema>,
  ): AgentTestRunnerNodeResult<TData> | undefined;
}

const shortNodeNames = new Map<string, string>([
  ...AI_API_NAMES.map((name) => [name, apiName(name)] as const),
  ['aiDragAndDrop', 'dragAndDrop'],
]);

/** Create a Node factory whose adapters are checked against an Agent API. */
export const createAgentTestRunnerNodeDefinition =
  <TAgent extends object>(agentLabel = 'an Agent') =>
  <
    TMethod extends AgentMethodName<TAgent>,
    TSchema extends z.ZodObject,
    TData = unknown,
  >(
    definition: DefineAgentTestRunnerNodeOptions<
      TAgent,
      TMethod,
      TSchema,
      TData
    >,
  ): AgentTestRunnerNodeDefinition => ({
    name: definition.name ?? definition.method,
    ...(definition.title === undefined ? {} : { title: definition.title }),
    ...(definition.description === undefined
      ? {}
      : { description: definition.description }),
    ...(definition.stringInputKey === undefined
      ? {}
      : { stringInputKey: definition.stringInputKey }),
    inputSchema: definition.inputSchema,
    outputSchema: definition.outputSchema,
    outputDescription: definition.outputDescription,
    async execute(agent, input, context) {
      const nodeName = context.nodeName ?? definition.name ?? definition.method;
      const methods = agent as Record<string, unknown> | null;
      // Only built-in aliases may select a different method. Old providers
      // can implement just the prefixed API, including for short YAML steps.
      const methodName =
        shortNodeNames.get(definition.method) === nodeName &&
        typeof methods?.[nodeName] === 'function'
          ? nodeName
          : definition.method;
      if (
        typeof agent !== 'object' ||
        typeof methods?.[methodName] !== 'function'
      ) {
        throw new TypeError(
          `getAgent() must return ${agentLabel} with ${shortNodeNames.get(definition.method) ?? definition.method}().`,
        );
      }
      const typedAgent = agent as TAgent;
      const method = methods[methodName] as AgentMethod<TAgent, TMethod>;
      const typedInput = input as z.output<TSchema>;
      const result = (await method.apply(
        typedAgent,
        definition.toArgs(typedInput, context),
      )) as Awaited<ReturnType<AgentMethod<TAgent, TMethod>>>;
      return definition.toResult?.(result, typedInput);
    },
  });

const nonBlankText = (description: string) =>
  z
    .string()
    .regex(/\S/, 'value must contain a non-whitespace character')
    .describe(description);

export const promptImageInputSchema = z.strictObject({
  name: nonBlankText('The name used to identify this reference image.'),
  url: nonBlankText('The URL, data URL, or file path of this reference image.'),
});

export const structuredUserPromptInputSchema = z.strictObject({
  prompt: nonBlankText('The natural-language prompt.'),
  images: z.array(promptImageInputSchema).min(1).optional(),
  convertHttpImage2Base64: z
    .boolean()
    .optional()
    .describe('Whether HTTP reference images are converted to base64 first.'),
});

export const userPromptInputSchema = z.union([
  nonBlankText('The natural-language prompt.'),
  structuredUserPromptInputSchema,
]);

/** A single action and assertion over its recorded screenshot window. */
export const observeInputSchema = z.strictObject({
  act: userPromptInputSchema.describe(
    'Action to perform inside the observation window.',
  ),
  assert: userPromptInputSchema.describe(
    'Condition to verify against the recorded screenshot sequence.',
  ),
  settleMs: z
    .number()
    .int()
    .nonnegative()
    .max(2_147_483_647)
    .default(0)
    .describe('Additional observation time after the action, in milliseconds.'),
});

export type ObserveNodeInput = z.input<typeof observeInputSchema>;

export const aiActOptionsInputSchema = z.strictObject({
  effort: z
    .enum(['fast', 'balance', 'deepThink'])
    .optional()
    .describe('Action planning effort: fast, balanced, or deeper reasoning.'),
  cacheable: z
    .boolean()
    .optional()
    .describe('Whether this action may use the Midscene cache.'),
  fileChooserAccept: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe('Accepted file types for a file chooser.'),
  fileChooserAllowedDir: z
    .string()
    .optional()
    .describe('Directory allowed for prompt-driven file uploads.'),
  deepThink: z
    .union([z.literal('unset'), z.boolean()])
    .optional()
    .describe('Whether to enable deep thinking for this action.'),
  deepLocate: z
    .boolean()
    .optional()
    .describe('Whether to use deep element location.'),
  context: z
    .string()
    .optional()
    .describe(
      'Additional facts, rules, constraints, or output requirements for this AI call. Overrides inherited aiContexts; an empty string disables inherited user context.',
    ),
});

export const setAIContextInputSchema = z.strictObject({
  target: z
    .enum(AGENT_AI_CONTEXT_KEYS)
    // Accept legacy targets at runtime but advertise only current names.
    .meta({ enum: ['default', ...API_NAMES] })
    .describe(
      'The AI API to configure, e.g. act or assert. Use default as the shared fallback for all AI APIs when neither the call nor the API has its own context.',
    ),
  context: z
    .string()
    .optional()
    .describe(
      'Agent-level guidance. Omit to remove the selected context; an empty string disables inherited context.',
    ),
});

export const aiActInputSchema = z.strictObject({
  prompt: userPromptInputSchema,
  options: aiActOptionsInputSchema.optional(),
});

export const insightOptionsInputSchema = z.strictObject({
  domIncluded: z
    .union([z.boolean(), z.literal('visible-only')])
    .optional()
    .describe('How DOM information is included.'),
  screenshotIncluded: z
    .boolean()
    .optional()
    .describe('Whether the request includes a screenshot.'),
  context: z
    .string()
    .optional()
    .describe(
      'Additional facts, rules, constraints, or output requirements for this AI call. Overrides inherited aiContexts; an empty string disables inherited user context.',
    ),
});

export const aiAssertOptionsInputSchema = insightOptionsInputSchema.extend({
  keepRawResponse: z
    .boolean()
    .optional()
    .describe('Whether the Agent returns the structured assertion result.'),
});

export const aiAssertInputSchema = z.strictObject({
  prompt: userPromptInputSchema,
  message: z.string().optional().describe('The assertion failure message.'),
  options: aiAssertOptionsInputSchema.optional(),
});

export const locateOptionsInputSchema = z.strictObject({
  context: z
    .string()
    .optional()
    .describe(
      'Additional facts, rules, constraints, or output requirements for this AI call. Overrides inherited aiContexts; an empty string disables inherited user context.',
    ),
  deepLocate: z
    .boolean()
    .optional()
    .describe('Whether to use deep element location.'),
  deepThink: z
    .boolean()
    .optional()
    .describe('Deprecated alias for deepLocate.'),
  cacheable: z
    .boolean()
    .optional()
    .describe('Whether this location may use the Midscene cache.'),
  xpath: z.string().optional().describe('A web XPath location hint.'),
  fileChooserAccept: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe('Files accepted when tapping opens a file chooser.'),
});

export const aiTapInputSchema = z.strictObject({
  prompt: userPromptInputSchema,
  options: locateOptionsInputSchema.optional(),
});

export const aiInputInputSchema = z.strictObject({
  prompt: userPromptInputSchema,
  value: z.union([z.string(), z.number()]),
  options: locateOptionsInputSchema
    .extend({
      mode: z.enum(['replace', 'clear', 'typeOnly', 'append']).optional(),
      autoDismissKeyboard: z.boolean().optional(),
      keyboardTypeDelay: z.number().nonnegative().optional(),
      inputStrategy: z.enum(inputStrategies).optional(),
    })
    .optional(),
});

export const aiKeyboardPressInputSchema = z.strictObject({
  prompt: userPromptInputSchema.optional(),
  keyName: nonBlankText('The key or key combination to press.'),
  options: locateOptionsInputSchema.optional(),
});

export const aiScrollInputSchema = z.strictObject({
  prompt: userPromptInputSchema
    .optional()
    .describe(
      'Optional locator for a currently visible scrollable container, such as "the product list". Omit for page scrolling. Describe the container, not a scrolling instruction or an off-screen target to find. Set direction, distance, and scrollType in options.',
    ),
  options: locateOptionsInputSchema
    .extend({
      direction: z.enum(['down', 'up', 'right', 'left']).optional(),
      scrollType: z
        .enum([
          'singleAction',
          'scrollToBottom',
          'scrollToTop',
          'scrollToRight',
          'scrollToLeft',
          'once',
          'untilBottom',
          'untilTop',
          'untilRight',
          'untilLeft',
        ])
        .optional(),
      distance: z.number().nullable().optional(),
    })
    .optional(),
});

export const aiPinchInputSchema = z.strictObject({
  prompt: userPromptInputSchema.optional(),
  direction: z.enum(['in', 'out']),
  options: locateOptionsInputSchema
    .extend({
      distance: z.number().optional(),
      duration: z.number().nonnegative().optional(),
    })
    .optional(),
});

export const aiLongPressInputSchema = z.strictObject({
  prompt: userPromptInputSchema,
  options: locateOptionsInputSchema
    .extend({ duration: z.number().nonnegative().optional() })
    .optional(),
});

export const aiDragAndDropInputSchema = z.strictObject({
  from: userPromptInputSchema,
  to: userPromptInputSchema,
  options: locateOptionsInputSchema.optional(),
});

export const aiQueryInputSchema = z.strictObject({
  prompt: z.union([
    nonBlankText('The extraction request.'),
    z.record(z.string(), z.string()),
  ]),
  options: insightOptionsInputSchema.optional(),
});

export const aiWaitForOptionsInputSchema = insightOptionsInputSchema
  .extend({
    timeoutMs: z.number().positive().optional(),
    checkIntervalMs: z.number().positive().optional(),
  })
  .superRefine((input, context) => {
    if ((input.checkIntervalMs ?? 3000) > (input.timeoutMs ?? 15000)) {
      context.addIssue({
        code: 'custom',
        path: ['checkIntervalMs'],
        message: 'checkIntervalMs must not exceed timeoutMs',
      });
    }
  });

export const aiWaitForInputSchema = z.strictObject({
  prompt: userPromptInputSchema,
  options: aiWaitForOptionsInputSchema.optional(),
});

export type AiWaitForNodeOptions = z.infer<typeof aiWaitForOptionsInputSchema>;

export const javascriptInputSchema = z.strictObject({
  script: nonBlankText('JavaScript to evaluate through the current interface.'),
});

export const runGherkinScenarioInputSchema = z.strictObject({
  scenario: nonBlankText('The Gherkin scenario to execute.'),
  options: aiActOptionsInputSchema.optional(),
});

export const replayOptionsInputSchema = z.strictObject({
  selfHealing: z
    .union([z.enum(['step', 'task']), z.literal(false)])
    .optional()
    .describe(
      'AI self-healing mode when a replay step cannot be matched: "step" (default) recovers the failed step and continues replay, "task" hands over the remaining steps to AI planning, or false disables AI self-healing.',
    ),
  selfHealingLimit: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Maximum number of AI self-healing recoveries allowed during this replay.',
    ),
  context: z
    .string()
    .optional()
    .describe(
      'Additional facts, rules, or constraints for AI self-healing calls during this replay. Overrides inherited aiContexts; an empty string disables inherited user context.',
    ),
});

export const replayInputSchema = z.strictObject({
  file: nonBlankText(
    'Path to a ReplayBook YAML file (.replay.yaml or .replay.yml), relative to the workflow YAML file.',
  ),
  options: replayOptionsInputSchema.optional(),
});

export const actionInputSchema = z.strictObject({
  name: nonBlankText('The ActionSpace action name, for example DragAndDrop.'),
  params: z.unknown().optional(),
});

export const insightInputSchema = z.strictObject({
  prompt: userPromptInputSchema,
  options: insightOptionsInputSchema.optional(),
});

export const reportScreenshotInputSchema = z.strictObject({
  base64: z.string().min(1).describe('A base64-encoded screenshot.'),
  description: z.string().optional().describe('What the screenshot shows.'),
});

export const recordToReportOptionsInputSchema = z
  .strictObject({
    content: z.string().optional().describe('The report text content.'),
    screenshotBase64: z
      .string()
      .optional()
      .describe('One base64-encoded screenshot.'),
    screenshots: z
      .array(reportScreenshotInputSchema)
      .min(1)
      .optional()
      .describe('Screenshots attached to the report section.'),
  })
  .superRefine((input, context) => {
    if (
      input.screenshotBase64 !== undefined &&
      input.screenshots !== undefined
    ) {
      context.addIssue({
        code: 'custom',
        message: 'screenshotBase64 and screenshots are mutually exclusive',
      });
    }
  });

export const recordToReportInputSchema = z.strictObject({
  title: z.string().optional().describe('The report section title.'),
  options: recordToReportOptionsInputSchema.optional(),
});

export type UserPromptNodeInput = z.infer<typeof userPromptInputSchema>;
export type SetAIContextNodeInput = z.infer<typeof setAIContextInputSchema>;
export type AiActNodeOptions = z.infer<typeof aiActOptionsInputSchema>;
export type AiActNodeInput = z.infer<typeof aiActInputSchema>;
export type AiAssertNodeOptions = z.infer<typeof aiAssertOptionsInputSchema>;
export type AiAssertNodeInput = z.infer<typeof aiAssertInputSchema>;
export type AiTapNodeOptions = z.infer<typeof locateOptionsInputSchema>;
export type AiTapNodeInput = z.infer<typeof aiTapInputSchema>;
export type AiInputNodeInput = z.infer<typeof aiInputInputSchema>;
export type AiKeyboardPressNodeInput = z.infer<
  typeof aiKeyboardPressInputSchema
>;
export type AiScrollNodeInput = z.infer<typeof aiScrollInputSchema>;
export type AiPinchNodeInput = z.infer<typeof aiPinchInputSchema>;
export type AiLongPressNodeInput = z.infer<typeof aiLongPressInputSchema>;
export type AiDragAndDropNodeInput = z.infer<typeof aiDragAndDropInputSchema>;
export type AiQueryNodeInput = z.infer<typeof aiQueryInputSchema>;
export type AiWaitForNodeInput = z.infer<typeof aiWaitForInputSchema>;
export type JavascriptNodeInput = z.infer<typeof javascriptInputSchema>;
export type RunGherkinScenarioNodeInput = z.infer<
  typeof runGherkinScenarioInputSchema
>;
export type ReplayNodeOptions = z.infer<typeof replayOptionsInputSchema>;
export type ReplayNodeInput = z.infer<typeof replayInputSchema>;
export type ActionNodeInput = z.infer<typeof actionInputSchema>;
export type InsightNodeOptions = z.infer<typeof insightOptionsInputSchema>;
export type InsightNodeInput = z.infer<typeof insightInputSchema>;
export type RecordToReportNodeOptions = z.infer<
  typeof recordToReportOptionsInputSchema
>;
export type RecordToReportNodeInput = z.infer<typeof recordToReportInputSchema>;

export type CommonAgentTestRunnerApi = Pick<
  Agent,
  | 'aiAct'
  | 'aiTap'
  | 'aiAssert'
  | 'aiBoolean'
  | 'aiNumber'
  | 'aiString'
  | 'aiAsk'
  | 'recordToReport'
>;

const defineCommonAgentNode =
  createAgentTestRunnerNodeDefinition<CommonAgentTestRunnerApi>('an Agent');

// Select the current overloads without expanding the minimum API required by
// existing getAgent() providers. Each Node checks its own method at execution.
type AgentActionNodeApi = Pick<
  Agent,
  | 'sleep'
  | 'setAIContext'
  | 'aiHover'
  | 'aiDoubleClick'
  | 'aiRightClick'
  | 'aiMiddleClick'
  | 'aiLongPress'
  | 'aiClearInput'
  | 'aiPinch'
  | 'aiLocate'
  | 'aiQuery'
  | 'aiWaitFor'
  | 'evaluateJavaScript'
  | 'runGherkinScenario'
  | '_replay'
  | 'callActionInActionSpace'
> & {
  aiInput(
    prompt: TUserPrompt,
    options: NonNullable<Parameters<Agent['aiInput']>[2]> & {
      value: string | number;
    },
  ): Promise<void>;
  aiKeyboardPress(
    prompt: TUserPrompt | undefined,
    options: LocateOption & { keyName: string },
  ): Promise<void>;
  aiScroll(
    prompt: TUserPrompt | undefined,
    options: LocateOption & ScrollParam,
  ): Promise<void>;
};

const defineAgentActionNode =
  createAgentTestRunnerNodeDefinition<AgentActionNodeApi>('an Agent');

const promptText = (prompt: UserPromptNodeInput): string =>
  typeof prompt === 'string' ? prompt : prompt.prompt;

const valueResult = (
  value: unknown,
): AgentTestRunnerNodeResult | undefined => ({ data: value });

const aiActNode = defineCommonAgentNode({
  method: 'aiAct',
  description: 'Perform a natural-language task with a Midscene UI Agent.',
  stringInputKey: 'prompt',
  inputSchema: aiActInputSchema,
  toArgs(input, context) {
    return [
      input.prompt,
      {
        ...input.options,
        abortSignal: context.signal,
      },
    ];
  },
  toResult(output) {
    return output === undefined ? undefined : { summary: output };
  },
});

const aiTapNode = defineCommonAgentNode({
  method: 'aiTap',
  description: 'Locate and tap an element with a Midscene UI Agent.',
  stringInputKey: 'prompt',
  inputSchema: aiTapInputSchema,
  toArgs(input) {
    return [input.prompt, input.options];
  },
  toResult(_output, input) {
    return { summary: `Tapped: ${promptText(input.prompt)}` };
  },
});

const aiAssertNode = defineCommonAgentNode({
  method: 'aiAssert',
  outputSchema: z.strictObject({
    pass: z.boolean(),
    thought: z.string().optional(),
    message: z.string().optional(),
  }),
  description: 'Assert a natural-language condition with a Midscene UI Agent.',
  stringInputKey: 'prompt',
  inputSchema: aiAssertInputSchema,
  toArgs(input, context) {
    return [
      input.prompt,
      input.message,
      {
        keepRawResponse: true,
        ...input.options,
        abortSignal: context.signal,
      },
    ];
  },
  toResult(output, input) {
    const result = {
      summary: `Assertion ${output?.pass === false ? 'failed' : 'passed'}: ${promptText(input.prompt)}`,
      ...(output === undefined
        ? {}
        : {
            data: {
              pass: output.pass,
              ...(output.thought === undefined
                ? {}
                : { thought: output.thought }),
              ...(output.message === undefined
                ? {}
                : { message: output.message }),
            },
          }),
    };
    if (output?.pass === false)
      throw new NodeExecutionError(
        'assert',
        new Error(
          output.message ||
            input.message ||
            output.thought ||
            `Assertion failed: ${promptText(input.prompt)}`,
        ),
        result,
      );
    return result;
  },
});

const locateActionNode = (
  method:
    | 'aiHover'
    | 'aiDoubleClick'
    | 'aiRightClick'
    | 'aiMiddleClick'
    | 'aiClearInput',
) =>
  defineAgentActionNode({
    method,
    description: {
      aiHover: 'Locate and hover over an element with a Midscene UI Agent.',
      aiDoubleClick:
        'Locate and double-click an element with a Midscene UI Agent.',
      aiMiddleClick:
        'Locate and middle-click an element with a Midscene UI Agent.',
      aiRightClick:
        'Locate and right-click an element with a Midscene UI Agent.',
      aiClearInput:
        'Locate an input element and clear its value with a Midscene UI Agent.',
    }[method],
    stringInputKey: 'prompt',
    inputSchema: aiTapInputSchema,
    toArgs: (input) => [input.prompt, input.options],
    toResult: (_output, input) => ({
      summary: `${apiName(method)}: ${promptText(input.prompt)}`,
    }),
  });

const additionalAgentNodes: readonly AgentTestRunnerNodeDefinition[] = [
  defineAgentActionNode({
    method: 'setAIContext',
    description:
      'Set or remove Agent-level AI guidance for subsequent calls on the same Agent.',
    inputSchema: setAIContextInputSchema,
    toArgs: (input) => [input.target, input.context],
  }),
  locateActionNode('aiHover'),
  locateActionNode('aiDoubleClick'),
  locateActionNode('aiRightClick'),
  locateActionNode('aiMiddleClick'),
  locateActionNode('aiClearInput'),
  defineAgentActionNode({
    method: 'aiInput',
    description:
      'Locate an input element and enter a value with a Midscene UI Agent.',
    inputSchema: aiInputInputSchema,
    toArgs: (input) => [input.prompt, { ...input.options, value: input.value }],
  }),
  defineAgentActionNode({
    method: 'aiKeyboardPress',
    description:
      'Press a key or key combination, optionally targeting a located element.',
    stringInputKey: 'keyName',
    inputSchema: aiKeyboardPressInputSchema,
    toArgs: (input) => [
      input.prompt,
      { ...input.options, keyName: input.keyName },
    ],
  }),
  defineAgentActionNode({
    method: 'aiScroll',
    description:
      'Scroll the page or a located region with a Midscene UI Agent.',
    stringInputKey: 'prompt',
    inputSchema: aiScrollInputSchema,
    toArgs: (input) => [input.prompt, { ...input.options }],
  }),
  defineAgentActionNode({
    method: 'aiPinch',
    description:
      'Perform a pinch-in or pinch-out gesture with a Midscene UI Agent.',
    inputSchema: aiPinchInputSchema,
    toArgs: (input) => [
      input.prompt,
      { ...input.options, direction: input.direction },
    ],
  }),
  defineAgentActionNode({
    method: 'aiLongPress',
    description: 'Locate and long-press an element with a Midscene UI Agent.',
    stringInputKey: 'prompt',
    inputSchema: aiLongPressInputSchema,
    toArgs: (input) => [input.prompt, input.options],
  }),
  defineAgentActionNode({
    method: 'callActionInActionSpace',
    name: 'aiDragAndDrop',
    description:
      'Locate source and destination elements, then drag the source to the destination.',
    inputSchema: aiDragAndDropInputSchema,
    toArgs: (input) => [
      'DragAndDrop',
      {
        from: buildDetailedLocateParam(input.from, input.options),
        to: buildDetailedLocateParam(input.to, input.options),
      },
    ],
  }),
  defineAgentActionNode({
    method: 'aiLocate',
    outputDescription: 'Located element coordinates and bounding rectangle.',
    description:
      'Locate an element from a natural-language description and store the result.',
    stringInputKey: 'prompt',
    inputSchema: aiTapInputSchema,
    toArgs: (input, context) => [
      input.prompt,
      { ...input.options, abortSignal: context.signal },
    ],
    toResult: valueResult,
  }),
  defineAgentActionNode({
    method: 'aiQuery',
    outputDescription: 'Structured JSON data matching the extraction prompt.',
    description:
      'Extract structured data from the current interface and store the result.',
    stringInputKey: 'prompt',
    inputSchema: aiQueryInputSchema,
    toArgs: (input, context) => [
      input.prompt,
      { ...input.options, abortSignal: context.signal },
    ],
    toResult: valueResult,
  }),
  defineAgentActionNode({
    method: 'aiWaitFor',
    description: 'Wait until a natural-language condition is satisfied.',
    stringInputKey: 'prompt',
    inputSchema: aiWaitForInputSchema,
    toArgs: (input, context) => [
      input.prompt,
      { ...input.options, abortSignal: context.signal },
    ],
  }),
  defineAgentActionNode({
    method: 'evaluateJavaScript',
    name: 'javascript',
    outputDescription: 'Return value of the evaluated JavaScript expression.',
    description:
      'Evaluate JavaScript in the current interface and store the result.',
    stringInputKey: 'script',
    inputSchema: javascriptInputSchema,
    toArgs: (input) => [input.script],
    toResult: valueResult,
  }),
  defineAgentActionNode({
    method: 'runGherkinScenario',
    description:
      'Execute a Gherkin scenario with the current Midscene UI Agent.',
    stringInputKey: 'scenario',
    inputSchema: runGherkinScenarioInputSchema,
    toArgs: (input, context) => [
      input.scenario,
      { ...input.options, abortSignal: context.signal },
    ],
  }),
  defineAgentActionNode({
    method: '_replay',
    description:
      'Replay a recorded ReplayBook YAML file with the current Midscene UI Agent.',
    stringInputKey: 'file',
    inputSchema: replayInputSchema,
    toArgs(input, { signal, sourceFile }) {
      signal.throwIfAborted();
      const base = sourceFile ? dirname(sourceFile) : process.cwd();
      return [
        resolve(base, input.file),
        {
          ...input.options,
          abortSignal: signal,
        },
      ];
    },
    toResult(_output, input) {
      return { summary: `Replayed: ${input.file}` };
    },
  }),
  defineAgentActionNode({
    method: 'callActionInActionSpace',
    name: 'action',
    outputDescription: 'Return value of the action, if any.',
    description:
      'Call a platform or custom action. Its ActionSpace schema validates params when the action executes.',
    inputSchema: actionInputSchema,
    toArgs: (input) => [input.name, input.params],
    toResult: (value) => (value === undefined ? undefined : valueResult(value)),
  }),
];

const insightNode = (
  method: 'aiBoolean' | 'aiNumber' | 'aiString' | 'aiAsk',
  valueSchema: z.ZodType,
) =>
  defineCommonAgentNode({
    method,
    description: `Run ${method} with a Midscene UI Agent and store its value.`,
    stringInputKey: 'prompt',
    inputSchema: insightInputSchema,
    outputSchema: z.strictObject({ value: valueSchema }),
    toArgs: (input, context) => [
      input.prompt,
      { ...input.options, abortSignal: context.signal },
    ],
    toResult: (value) => ({
      summary: `${apiName(method)} returned ${
        method === 'aiString' || method === 'aiAsk'
          ? JSON.stringify(value)
          : value
      }`,
      data: { value },
    }),
  });

const recordToReportNode = defineCommonAgentNode({
  method: 'recordToReport',
  description: 'Add text or screenshots to the current Midscene report.',
  stringInputKey: 'title',
  inputSchema: recordToReportInputSchema,
  toArgs(input) {
    return [input.title, input.options];
  },
  toResult(_output, input) {
    return { summary: `Recorded to report: ${input.title ?? 'untitled'}` };
  },
});

const agentNodes: readonly AgentTestRunnerNodeDefinition[] = [
  defineAgentActionNode({
    method: 'sleep',
    description:
      'Wait for a fixed number of milliseconds, recording standard UI snapshots and honoring cancellation.',
    inputSchema: z.strictObject({ ms: z.number().positive() }),
    toArgs(input, { signal }) {
      signal.throwIfAborted();
      return [input.ms, { abortSignal: signal }];
    },
  }),
  {
    name: 'observe',
    description:
      'Observe one AI action and assert against its screenshot sequence, including transient states.',
    stringInputKey: false,
    inputSchema: observeInputSchema,
    execute(agent, input, { signal }) {
      return executeObserve(agent, observeInputSchema.parse(input), signal);
    },
  },
  aiActNode,
  aiTapNode,
  aiAssertNode,
  insightNode('aiBoolean', z.boolean()),
  insightNode('aiNumber', z.number()),
  insightNode('aiString', z.string()),
  insightNode('aiAsk', z.string()),
  recordToReportNode,
  ...additionalAgentNodes,
];

// Both spellings share the same schemas, result conversion and cancellation.
export const commonAgentTestRunnerNodeDefinitions: readonly AgentTestRunnerNodeDefinition[] =
  agentNodes.flatMap((node) => {
    const name = shortNodeNames.get(node.name);
    if (!name) return [node];
    const shortNode: AgentTestRunnerNodeDefinition = {
      ...node,
      name,
      description: node.description?.replace(node.name, name),
      execute(agent, input, context) {
        return node.execute(agent, input, { ...context, nodeName: name });
      },
    };
    return [
      shortNode,
      {
        ...node,
        aliasFor: name,
        description: shortNode.description,
      },
    ];
  });

export {
  aiActOptionsInputSchema as actOptionsInputSchema,
  aiActInputSchema as actInputSchema,
  aiAssertOptionsInputSchema as assertOptionsInputSchema,
  aiAssertInputSchema as assertInputSchema,
  aiTapInputSchema as tapInputSchema,
  aiInputInputSchema as inputInputSchema,
  aiKeyboardPressInputSchema as keyboardPressInputSchema,
  aiScrollInputSchema as scrollInputSchema,
  aiPinchInputSchema as pinchInputSchema,
  aiLongPressInputSchema as longPressInputSchema,
  aiDragAndDropInputSchema as dragAndDropInputSchema,
  aiQueryInputSchema as queryInputSchema,
  aiWaitForOptionsInputSchema as waitForOptionsInputSchema,
  aiWaitForInputSchema as waitForInputSchema,
};
export type {
  AiWaitForNodeOptions as WaitForNodeOptions,
  AiActNodeOptions as ActNodeOptions,
  AiActNodeInput as ActNodeInput,
  AiAssertNodeOptions as AssertNodeOptions,
  AiAssertNodeInput as AssertNodeInput,
  AiTapNodeOptions as TapNodeOptions,
  AiTapNodeInput as TapNodeInput,
  AiInputNodeInput as InputNodeInput,
  AiKeyboardPressNodeInput as KeyboardPressNodeInput,
  AiScrollNodeInput as ScrollNodeInput,
  AiPinchNodeInput as PinchNodeInput,
  AiLongPressNodeInput as LongPressNodeInput,
  AiDragAndDropNodeInput as DragAndDropNodeInput,
  AiQueryNodeInput as QueryNodeInput,
  AiWaitForNodeInput as WaitForNodeInput,
};
