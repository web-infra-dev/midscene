import { generateStepDescriptions } from '@/ai-model/workflows/roadbook-generation';
rs.mock('@/ai-model/workflows/roadbook-generation', () => ({
  generateStepDescriptions: rs.fn(),
}));
rs.mock('@/roadbook/html-template', () => ({
  ROADBOOK_HTML_TEMPLATE:
    '<title><!-- STORY_TITLE --></title><h1><!-- STORY_TITLE --></h1><!-- STORY_DATA -->',
}));
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDumpScriptTag } from '@/dump/html-utils';
import { reportFileToRoadbook } from '@/roadbook/from-report';
import { parseRoadbookHtml } from '@/roadbook/schema';
import { afterEach, beforeEach, expect, it, rs } from '@rstest/core';

let root: string;
let report: string;
beforeEach(async () => {
  rs.mocked(generateStepDescriptions)
    .mockReset()
    .mockImplementation(async (_, actions) => ({
      steps: actions
        .map((a) => ({ id: a.id, desc: a.log ?? '按回车提交' }))
        .reverse(),
    }));
  root = await mkdtemp(join(tmpdir(), 'roadbook-export-'));
  report = join(root, 'report.html');
  await writeFile(
    join(root, 'shot.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=',
      'base64',
    ),
  );
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const shot = {
  type: 'midscene_screenshot_ref',
  mimeType: 'image/png',
  storage: 'file',
  path: 'shot.png',
  id: 'one',
  capturedAt: 1,
};
const plan = {
  type: 'Planning',
  subType: 'Plan',
  status: 'finished',
  param: { userInstruction: '填写表单' },
  output: { actions: [{}], log: '输入密码' },
};
const input = {
  type: 'Action Space',
  subType: 'Input',
  locateFields: ['locate'],
  status: 'finished',
  param: {
    value: '123456',
    locate: { center: [0, 0], description: 'password' },
  },
  uiContext: { screenshot: shot },
  recorder: [
    { timing: 'after-calling', screenshot: { ...shot, capturedAt: 2 } },
  ],
};
async function save(...tasks: unknown[][]) {
  const executions = tasks.map((tasks, i) => ({ id: String(i), tasks }));
  await writeFile(
    report,
    generateDumpScriptTag(JSON.stringify({ deviceType: 'ios', executions }), {
      'data-group-id': 'test',
    }),
  );
}
it('exports executed parameters, generated descriptions, and deduplicated snapshots', async () => {
  await save([
    plan,
    input,
    {
      ...input,
      subType: 'KeyboardPress',
      locateFields: [],
      param: { keyName: 'Enter' },
    },
  ]);
  const story = parseRoadbookHtml(await reportFileToRoadbook(report));
  expect(story.task.prompt).toBe('填写表单');
  expect(story.meta.platform).toBe('ios');
  expect(story.steps).toHaveLength(2);
  expect(story.steps[0]).toMatchObject({
    desc: '输入密码',
    before: { capturedAt: 1 },
    after: { capturedAt: 2 },
  });
  expect(story.steps[0].action.param).toEqual({
    value: '123456',
    locate: [0, 0],
  });
  expect(story.steps[1].desc).toBe('按回车提交');
  expect(generateStepDescriptions).toHaveBeenCalledTimes(1);
  expect(
    rs.mocked(generateStepDescriptions).mock.calls[0][1][0].targets,
  ).toEqual({ locate: 'password' });
  expect(story.steps[1].action.param).toEqual({ keyName: 'Enter' });
  expect(Object.keys(story.screenshots)).toHaveLength(1);
});
it('exports only declared targets for custom actions', async () => {
  const param = {
    icon: { center: [0, 0], description: 'button' },
    start: 'today',
    metadata: { center: [5, 6] },
  };
  await save([
    plan,
    { ...input, subType: 'CustomAction', locateFields: ['icon'], param },
  ]);
  const story = parseRoadbookHtml(await reportFileToRoadbook(report));
  expect(story.steps[0].action.param).toEqual({ ...param, icon: [0, 0] });
  expect(
    rs.mocked(generateStepDescriptions).mock.calls[0][1][0].targets,
  ).toEqual({ icon: 'button' });
});
it('requires an explicit choice among Acts and excludes Replay fallback plans', async () => {
  await save(
    [plan, input],
    [
      plan,
      {
        ...input,
        subType: 'Scroll',
        uiContext: { screenshot: shot, shrunkShotToLogicalRatio: 2 },
        param: { distance: 200 },
      },
    ],
    [{ ...plan, subType: 'Step' }, plan, input],
  );
  await expect(reportFileToRoadbook(report)).rejects.toThrow('0, 1');
  await expect(reportFileToRoadbook(report, '2')).rejects.toThrow('Select one');
  expect(
    parseRoadbookHtml(await reportFileToRoadbook(report, '1')).steps[0].action
      .param,
  ).toEqual({ distance: 100 });
});
it('reports incomplete actions and invalid targets without manufacturing data', async () => {
  for (const [patch, error] of [
    [{ status: 'failed' }, 'did not succeed'],
    [{ uiContext: {} }, 'Missing before'],
    [{ recorder: [] }, 'Missing after'],
    [{ locateFields: undefined }, 'Regenerate the report'],
    [{ param: { locate: { center: [1, 0] } } }, 'Invalid roadbook point'],
  ] as const) {
    await save([plan, { ...input, ...patch }]);
    await expect(reportFileToRoadbook(report)).rejects.toThrow(error);
  }
});

it('rejects a progress snapshot when the planner still expects another round', async () => {
  await save([
    { ...plan, output: { ...plan.output, shouldContinuePlanning: true } },
    input,
  ]);
  await expect(reportFileToRoadbook(report)).rejects.toThrow(
    'incomplete aiAct',
  );
});

it('refuses blank, missing, or duplicate descriptions', async () => {
  await save([plan, input, input]);
  for (const steps of [
    [],
    [
      { id: 1, desc: '1' },
      { id: 2, desc: ' ' },
    ],
    [
      { id: 1, desc: '1' },
      { id: 1, desc: '2' },
    ],
  ]) {
    rs.mocked(generateStepDescriptions).mockResolvedValueOnce({ steps });
    await expect(reportFileToRoadbook(report)).rejects.toThrow(/description/);
  }
});
