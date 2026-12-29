export interface HighlightBox {
  left: number;
  top: number;
  width: number;
  height: number;
  nearTop?: boolean;
  dashed?: boolean;
  label?: string;
}

export interface PlaybookStep {
  n: number;
  pagePath: string;
  title: string;
  verb: string;
  target: string;
  outcome: string;
  shortOutcome: string;
  optionalNote?: string;
  beforeShot: string;
  afterShot: string;
  beforeRect: HighlightBox;
  afterRect: HighlightBox;
  locator: string;
}

export interface PlaybookDoc {
  fileName: string;
  title: string;
  replayCmd: string;
  startUrl: string;
  steps: PlaybookStep[];
}

export const PLAYBOOK: PlaybookDoc = {
  fileName: 'nebula-approval.roadbook.md',
  title: '审批扩容单 B、耗材单 A 并签发核验章',
  replayCmd: 'midscene replay ./nebula-approval.roadbook.md',
  startUrl: 'http://127.0.0.1:4173/',
  steps: [
    {
      n: 1,
      pagePath: '/',
      title: '进入审批中心',
      verb: '点击',
      target: '顶部导航「审批中心」',
      outcome: '进入 /approval，显示待审批采购单列表',
      shortOutcome: '进入审批列表并弹出通知',
      beforeShot: './screenshots/step-01-open-approval.jpg',
      afterShot: './screenshots/step-02-dismiss-notice.jpg',
      beforeRect: {
        left: 25.19,
        top: 1.67,
        width: 5.85,
        height: 5.2,
        nearTop: true,
        label: '点击 01',
      },
      afterRect: {
        left: 30.1,
        top: 31.2,
        width: 33.4,
        height: 49.0,
        label: '弹出系统通知',
      },
      locator: "//a[normalize-space(.)='审批中心']",
    },
    {
      n: 2,
      pagePath: '/approval',
      title: '关闭系统通知弹窗',
      verb: '点击',
      target: '弹窗右下角「我知道了」',
      outcome: '通知遮罩收起，列表恢复可点击',
      shortOutcome: '遮罩收起，列表解锁',
      optionalNote: '弹窗出现时',
      beforeShot: './screenshots/step-02-dismiss-notice.jpg',
      afterShot: './screenshots/step-02-after.jpg',
      beforeRect: {
        left: 55.73,
        top: 72.68,
        width: 6.14,
        height: 5.36,
        label: '点击 02',
      },
      afterRect: {
        left: 1.8,
        top: 50.2,
        width: 64.5,
        height: 35.0,
        label: '遮罩收起 · 列表解锁',
      },
      locator:
        "//div[@aria-label='系统通知']//button[normalize-space(.)='我知道了']",
    },
    {
      n: 3,
      pagePath: '/approval',
      title: '放行扩容单 ORD-2026-B',
      verb: '点击',
      target: 'ORD-2026-B 卡片「同意放行」',
      outcome: 'B 单状态变为「已入账」',
      shortOutcome: 'B 单变为「已入账」',
      beforeShot: './screenshots/step-03-approve-order-b.jpg',
      afterShot: './screenshots/step-03-after.jpg',
      beforeRect: {
        left: 57.13,
        top: 57.5,
        width: 7.55,
        height: 5.36,
        label: '点击 03',
      },
      afterRect: {
        left: 3.1,
        top: 43.0,
        width: 62.8,
        height: 22.4,
        label: 'ORD-2026-B 已入账',
      },
      locator:
        "//section[contains(.,'ORD-2026-B')]//button[normalize-space(.)='同意放行']",
    },
    {
      n: 4,
      pagePath: '/approval',
      title: '放行耗材单 ORD-2026-A',
      verb: '点击',
      target: 'ORD-2026-A 卡片「同意放行」',
      outcome: 'A 单与 B 单均为「已入账」，C 单保持待审批',
      shortOutcome: 'A 单变为「已入账」',
      beforeShot: './screenshots/step-04-approve-order-a.jpg',
      afterShot: './screenshots/step-04-after.jpg',
      beforeRect: {
        left: 57.13,
        top: 33.35,
        width: 7.55,
        height: 5.36,
        label: '点击 04',
      },
      afterRect: {
        left: 3.1,
        top: 18.8,
        width: 62.8,
        height: 22.4,
        label: 'ORD-2026-A 已入账',
      },
      locator:
        "//section[contains(.,'ORD-2026-A')]//button[normalize-space(.)='同意放行']",
    },
    {
      n: 5,
      pagePath: '/approval',
      title: '关闭左下角推广浮层',
      verb: '点击',
      target: '推广卡片右上角「×」',
      outcome: '左下角浮层移除，避免遮挡后续点击',
      shortOutcome: '左下角浮层移除',
      optionalNote: '浮层出现时',
      beforeShot: './screenshots/step-05-dismiss-promo.jpg',
      afterShot: './screenshots/step-05-after.jpg',
      beforeRect: {
        left: 18.71,
        top: 88.31,
        width: 1.63,
        height: 3.42,
        label: '点击 05',
      },
      afterRect: {
        left: 1.6,
        top: 84.0,
        width: 20.0,
        height: 14.5,
        dashed: true,
        label: '浮层已移除',
      },
      locator: "//button[@aria-label='关闭推广卡片']",
    },
    {
      n: 6,
      pagePath: '/approval',
      title: '切换到印章核验页',
      verb: '点击',
      target: '顶部导航「印章核验」',
      outcome: '进入 /audit，左侧自动加载 ORD-2026-B 待签发凭证',
      shortOutcome: '载入 B 单待签发凭证',
      beforeShot: './screenshots/step-06-open-audit.jpg',
      afterShot: './screenshots/step-07-issue-stamp.jpg',
      beforeRect: {
        left: 38.46,
        top: 1.67,
        width: 5.85,
        height: 5.2,
        nearTop: true,
        label: '点击 06',
      },
      afterRect: {
        left: 1.8,
        top: 23.2,
        width: 26.8,
        height: 52.5,
        label: '载入 ORD-2026-B 凭证',
      },
      locator: "//a[normalize-space(.)='印章核验']",
    },
    {
      n: 7,
      pagePath: '/audit',
      title: '签发电子核验章',
      verb: '点击',
      target: '左侧「签发核验章」按钮',
      outcome: '右侧预览画布盖上绿色圆形「核验通过 · PASS」印章',
      shortOutcome: '盖上绿色 PASS 核验章',
      beforeShot: './screenshots/step-07-issue-stamp.jpg',
      afterShot: './screenshots/step-07-pass-stamp.jpg',
      beforeRect: {
        left: 3.37,
        top: 66.77,
        width: 23.82,
        height: 6.29,
        label: '点击 07',
      },
      afterRect: {
        left: 48.2,
        top: 33.8,
        width: 32.0,
        height: 34.5,
        label: '核验通过 · PASS',
      },
      locator: "//button[normalize-space(.)='签发核验章']",
    },
  ],
};

export function buildHeaderMdLines(doc: PlaybookDoc = PLAYBOOK): string[] {
  return [
    `# ${doc.title}`,
    '',
    '> 录制路书：回放时按以下步骤顺序执行。',
    '',
    `- Start URL: \`${doc.startUrl}\``,
    `- Steps: ${doc.steps.length}`,
    `- Replay: \`${doc.replayCmd}\``,
  ];
}

export function buildStepMdLines(step: PlaybookStep): string[] {
  return [
    `## ${step.n}. ${step.title}${step.optionalNote ? ' (optional)' : ''}`,
    `- Page: \`${step.pagePath}\``,
    `- Action: ${step.verb} ${step.target}`,
    `- After: ${step.outcome}`,
    `- Shots: \`${step.beforeShot}\` → \`${step.afterShot}\``,
    `- Locator: \`${step.locator}\``,
  ];
}

export function buildFullMarkdown(doc: PlaybookDoc = PLAYBOOK): string {
  const blocks: string[] = [...buildHeaderMdLines(doc), ''];
  doc.steps.forEach((step: PlaybookStep, idx: number) => {
    blocks.push(...buildStepMdLines(step));
    if (idx < doc.steps.length - 1) {
      blocks.push('');
    }
  });
  return blocks.join('\n');
}
