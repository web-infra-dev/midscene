export const EN_US = {
  // Homepage chapters
  chapterAgent: 'GUI AGENT',
  chapterFramework: 'MIDSCENE TEST',
  agentChapterHeading: 'A GUI Agent built for vision-driven testing',
  agentChapterDesc:
    'E2E testing should use the interface the way a user does, without relying on DOM trees or selectors. Midscene uses vision to observe, act, and check results — integrate through APIs or let AI coding agents use it through Skills.',
  frameworkChapterHeading:
    'What an E2E framework looks like when tests are pure intent',
  frameworkChapterDesc:
    'Once vision models handle UI interaction and verification, what remains in a test case is pure intent. Midscene Test rethinks the AI-native E2E framework around that premise: expressing intent in YAML, encapsulating deterministic business logic in TypeScript Nodes, and managing lifecycle, isolation, retries, and replay for visual agents.',
  exampleDesc:
    'Describe what a user wants to do and what they should see. Express the same intent in YAML or in your existing JavaScript tests.',
  agentIntegrationDesc:
    'Use the GUI Agent directly without adopting Midscene Test. Connect it to your workflow through APIs, Playwright, Puppeteer, or Skills.',
  executionEyebrow: 'TEST EXECUTION',
  executionHeading: 'Test framework capabilities',
  executionLifecycleHref: '/midscene-test/execution#project-lifecycle',
  executionLifecycleTitle: 'Lifecycle hooks and cleanup',
  executionLifecycleDesc:
    'Prepare and clean up resources at the project, file, and case level with setup, fileSetup, beforeAll, beforeEach, and their counterparts. Cleanup still runs after failures, timeouts, or Ctrl+C.',
  executionLifecycleLink: 'Project lifecycle',
  executionScopeProject: 'Project',
  executionInterrupted: 'Timeout or Ctrl+C',
  executionCleanupRuns: 'Cleanup still runs',
  executionRetryHref: '/midscene-test/execution#handling-failures',
  executionRetryTitle: 'Retries and timeouts',
  executionRetryDesc:
    'Retry failed cases; each attempt reruns beforeEach, steps, and afterEach. Set step timeouts, keep going after a failed step with continue-on-error, and stop early with bail.',
  executionRetryLink: 'Handling failures',
  executionAttempt1: 'Attempt 1',
  executionAttempt2: 'Attempt 2',
  executionAttemptTimeout: 'aiAssert timed out after 120 s',
  executionAttemptPassed: 'All steps passed',
  executionRetryAfterCleanup: 'Retry after cleanup',
  executionConcurrencyHref:
    '/midscene-test/execution#concurrency-and-isolation',
  executionConcurrencyTitle: 'Concurrency and isolation',
  executionConcurrencyDesc:
    'Run YAML files concurrently with maxConcurrentFiles. fileSetup gives each file its own page, Agent, or device, so concurrent files do not share state.',
  executionConcurrencyLink: 'Concurrency and isolation',
  executionConcurrencyRunning: 'Running',
  executionConcurrencyEnv: 'Own page + Agent',
  executionConcurrencyQueued: 'Queued',
  executionProjectsHref: '/midscene-test/configuration',
  executionProjectsTitle: 'Multi-project orchestration',
  executionProjectsDesc:
    'Run web, Android, iOS, and desktop suites from one config with --project and tag filtering.',
  executionCiHref: '/midscene-test/running#run-in-github-actions',
  executionCiTitle: 'CI & GitHub Actions',
  executionCiDesc:
    'Official midscene-action with PR summaries, #runner-step=last-error deep links, and live badges.',
  executionAiOutputHref: '/midscene-test/running#output-and-exit-codes',
  executionAiOutputTitle: 'AI-readable outputs & diagnostics',
  executionAiOutputDesc:
    'Emit summary.json and result.md for scripts and AI agents, with model verify and token tracking.',
  executionLifecycleShortDesc:
    'Project, file, and case hooks with reverse-order cleanup that still runs on timeout or Ctrl+C.',
  executionRetryShortDesc:
    'Rerun failed cases after cleanup, with step timeouts, continue-on-error, and bail.',
  executionConcurrencyShortDesc:
    'Run YAML files in parallel via maxConcurrentFiles, each with its own isolated page, Agent, or device.',
  executionReportHref: '/midscene-test/running#output-and-exit-codes',
  executionReportTitle: 'Step-level reports',
  executionReportDesc:
    'The HTML report records screenshots, inputs, outputs, errors, and Agent replay for every step. A #runner-step=last-error link opens the latest failed step from CI notifications or PR comments, and summary.json and result.md are written for scripts and AI agents.',
  executionReportLink: 'Output and reports',
  executionReportSkipped: 'Not run',
  executionReportScreenshot: 'Screenshot',
  executionReportReplay: 'Agent replay',
  executionReportError: 'Error',
  executionReportMachine: 'For scripts and AI agents',

  // Report replay schematic
  reportReplayCase: 'Find headphones under $100',
  reportReplayActShort: 'Search for headphones',
  reportReplayWaitShort: 'Filtered results visible',
  reportReplayAssertShort: 'Each item costs < $100',
  reportReplayPrompt: 'Type "headphones" in the search box and click Search',
  reportReplayQuery: 'headphones',
  reportReplayIdle: 'Ready to search',
  reportReplayFiltered: 'Showing 1 matching product',
  reportReplayPageTitle: 'Midscene Shop',
  reportReplayPlaceholder: 'Search products',
  reportReplaySearchBtn: 'Search',
  reportReplayItemName: 'Wireless Headphones',
  reportReplayAddCart: 'Add to cart',

  // Banner - Title
  heroTitle:
    'Use the UI like a user\nVision-driven E2E testing in natural language',
  heroSubtitle:
    'A GUI Agent and E2E testing framework for web, mobile, and desktop.',

  openSource: 'Fully open source',

  // Banner - Stats
  githubStars: 'Github Stars',
  activeUsers: 'No.2 in Github trending',

  // Banner - CTA Buttons
  introduction: 'Documentation',
  whatsNew: 'Showcases',
  benchmark: 'Pass@1',
  completion: 'Completion',

  // Natural-language test example
  exampleSetupOmitted: 'Model configuration, page setup, and cleanup omitted',
  exampleEyebrow: 'WRITE A TEST',
  exampleHeading: 'Describe steps and expectations in natural language',
  exampleCase: 'Find headphones under $100',
  exampleAct:
    'Search for headphones and filter the results to prices under $100',
  exampleWait: 'The filtered search results are visible',
  exampleAssert:
    'There are products in the search results, and each costs less than $100',

  // Platforms
  platformGuide: 'Get started',
  clientsTitle: 'PLATFORMS',
  clientsHeading: 'One API, across platforms',
  platformWeb: 'Web',
  platformDesktop: 'Desktop',
  platformsApiLabel: 'Same API',
  platformsApiPrompt: 'Search for headphones',
  platformsVisionContract: 'Screenshot → Vision → Action',
  platformsConnectBridge: 'HTTP · @midscene/connect',
  platformsConnectTitle: 'Extend to any screen or physical device',
  platformsConnectDesc:
    'Only screenshots and actions over HTTP—no DOM or accessibility tree.',
  platformsConnectGuide: 'Guide',
  platformTargetRobot: 'Robotic arms (DOBOT MG400)',
  platformTargetHid: 'Bluetooth HID (ios-airlink)',
  platformTargetCar: 'Car & embedded screens',
  platformTargetCustom: 'Custom tools & live preview',
  visionStepObserve: 'Plan',
  visionStepObserveDesc: 'Read screenshots and decide the next step',
  visionStepAct: 'Locate & Act',
  visionStepActDesc: 'Locate targets on screen and perform the UI action',
  visionStepVerify: 'Verify',
  visionStepVerifyDesc: 'Assert on what users actually see',
  visionShowcaseLink: 'See real-world examples',
  visionFeaturePlanTitle: 'Plan & adapt',
  visionFeaturePlanDesc:
    'Reads the screen like a user and decides the next step across multi-step flows, scrolling, or unexpected popups.',
  visionFeaturePlanTag: 'aiAct · multi-step',
  visionFeatureActTitle: 'Pinpoint & act',
  visionFeatureActDesc:
    'Locates exact (x, y) coordinates visually without DOM or selectors — including banner artwork and canvas elements.',
  visionFeatureActTag: 'exact (x, y) point',
  visionFeatureVerifyTitle: 'Verify visually',
  visionFeatureVerifyDesc:
    'Asserts on what users actually see on screen — content, color, layout, and state — not just whether a DOM node exists.',
  visionFeatureVerifyTag: 'aiAssert · rendered UI',
  visionCompareTabVisual: 'Visual content',
  visionCompareTabPopup: 'Popup blocker',
  visionCompareTabCanvas: 'Canvas / Missing accessibility',
  visionComparePromptLabel: 'Intent',
  visionComparePromptText:
    'Tap the red headphones in the banner and check it is selected',
  visionCompareDomTitle: 'Traditional selector-based E2E',
  visionCompareDomBadge: 'Selector replay',
  visionCompareDomPhase0: 'Selector bound',
  visionCompareDomPhase1: 'False positive',
  visionCompareVisualPhase0Label: 'V1 Original',
  visionCompareVisualPhase1Label: 'V2 Swapped',
  visionCompareScrollPhase0Label: '1 Below fold',
  visionCompareScrollPhase1Label: '2 Result',
  visionComparePopupPhase0Label: '1 Popup blocks',
  visionComparePopupPhase1Label: '2 Result',
  visionCompareRedHeadphones: 'Red Edition',
  visionCompareDomStep0:
    'Saves a positional selector (.banner > img) tied to the DOM',
  visionCompareDomStep1:
    'Same <img> swaps to "Sold Out" — selector still matches',
  visionCompareDomCaption0: "click('.banner > img') · matched node",
  visionCompareDomCaption1:
    'Node still exists — clicked "SOLD OUT" & false-passed',
  visionCompareVisionTitle: 'Vision-driven Midscene',
  visionCompareVisionBadge: 'Vision-driven',
  visionCompareVisionPhase0: 'Pinpoint & act',
  visionCompareVisionPhase1: 'Diff caught',
  visionCompareVisionStep0:
    'Locates the red headphones visually and clicks exact point (328, 118)',
  visionCompareVisionStep1:
    'Spots "Sold Out" on screen and catches the intent mismatch',
  visionCompareVisionCaption0: 'Saw red headphones · tapped (328, 118)',
  visionCompareVisionCaption1:
    'No red headphones on screen · regression caught',
  visionCompareSoldOut: 'SOLD OUT',
  visionCompareFalsePositiveLabel: 'False Positive · wrong click',
  visionCompareCaughtLabel: 'No red headphones · caught',
  // Scenario 2: Viewport & scroll
  visionCompareScrollPrompt:
    'Tap "Confirm payment" at the bottom and verify payment succeeds',
  visionCompareScrollDomPhase0: 'Below fold',
  visionCompareScrollDomPhase1: 'Replay failed',
  visionCompareScrollDomStep0:
    'Layout height grows and pushes #pay-btn outside the viewport',
  visionCompareScrollDomStep1:
    'Cached replay fails — requires manual scroll code for new heights',
  visionCompareScrollDomCaption0: '#pay-btn pushed below visible fold',
  visionCompareScrollDomCaption1: 'No scroll step — replay fails off-screen',
  visionCompareScrollVisionPhase0: 'Auto scroll',
  visionCompareScrollVisionPhase1: 'Scrolled & passed',
  visionCompareScrollVisionStep0:
    'Sees the button is off-screen and scrolls down automatically',
  visionCompareScrollVisionStep1:
    'Clicks exact point (246, 128) and verifies payment with zero edits',
  visionCompareScrollVisionCaption0:
    'Target off-screen · scrolling down automatically',
  visionCompareScrollVisionCaption1: 'Scrolled & tapped (246, 128) · verified',
  visionCompareScrollPromo: 'Free express shipping unlocked',
  visionCompareScrollBtn: 'Confirm payment',
  // Scenario 3: Popup blocker
  visionComparePopupPrompt: 'Click "Checkout" to place the order',
  visionComparePopupDomPhase0: 'Click blocked',
  visionComparePopupDomPhase1: 'Replay failed',
  visionComparePopupDomStep0:
    'Promo modal covers #checkout and intercepts the cached click',
  visionComparePopupDomStep1:
    'Fails until dismissal logic is hardcoded for each new popup',
  visionComparePopupDomCaption0:
    '#checkout covered by modal — click intercepted',
  visionComparePopupDomCaption1: 'Fails until popup dismissal is hardcoded',
  visionComparePopupVisionPhase0: 'Dismiss popup',
  visionComparePopupVisionPhase1: 'Dismissed & passed',
  visionComparePopupVisionStep0:
    'Spots the blocking modal and taps × at (318, 38) first',
  visionComparePopupVisionStep1:
    'Taps "Checkout" at (284, 118) once clear and verifies on screen',
  visionComparePopupVisionCaption0:
    'Spots blocking modal · taps × at (318, 38)',
  visionComparePopupVisionCaption1:
    'Modal closed · tapped "Checkout" at (284, 118)',
  visionComparePopupModalTitle: '20% OFF Today',
  visionComparePopupCheckout: 'Checkout',
  visionComparePopupStep1: '1. Tap ×',
  visionComparePopupStep2: '2. Checkout',
  visionCompareVisualDomSummary:
    'Goal "Red headphones": image swaps to "SOLD OUT", yet selector still false-passes.',
  visionCompareVisualVisionSummary:
    'Goal "Red headphones": sees "SOLD OUT" on screen and catches the regression.',
  visionCompareScrollDomSummary:
    'Goal "Confirm payment": button falls below fold; selector fails without scrolling.',
  visionCompareScrollVisionSummary:
    'Goal "Confirm payment": sees it off-screen, scrolls down, clicks, and verifies.',
  visionComparePopupDomSummary:
    'Goal "Checkout": promo modal blocks #checkout; selector fails on occlusion.',
  visionComparePopupVisionSummary:
    'Goal "Checkout": spots the modal, clicks × to dismiss it, then clicks Checkout.',
  visionCompareCanvasDomPhase1: 'No accessible nodes',
  visionCompareCanvasVisionPhase1: 'Direct visual tap',
  visionCompareCanvasDomSummary:
    'Goal "Start Game": Canvas and incomplete accessibility trees lack semantic nodes for selectors.',
  visionCompareCanvasVisionSummary:
    'Goal "Start Game": reads pixels directly and taps exact coordinates without relying on DOM or a11y trees.',
  visionCompareCanvasStartBtn: 'Start Game',
  visionCompareCanvasNoDom: 'no semantic nodes · incomplete a11y tree',
  visionCompareHint: 'Click any phase to pause and inspect',
  platformCustom: 'Connect any UI',
  platformCustomDoc: 'Extension guide',
  platformBridgeDoc: 'Bridge Mode',

  // Feature Sections - MODELS
  modelsTitle: 'VISION MODELS & STRATEGY',
  modelsHeading: 'Understand interfaces, verify outcomes',

  // Model Cards
  modelVisionName: 'Locate and act from screenshots',
  modelVisionDesc:
    'Locate elements and operate interfaces from screenshots, without maintaining selectors or annotations. Works with custom interfaces such as Canvas.',
  modelVisionMetric: 'Screenshot → Locate → Act',
  modelAssertName: 'Verify what users see',
  modelAssertDesc:
    'Describe expected colors, layouts, and states in natural language. Visual assertions check what the interface actually shows.',
  modelAssertMetric: 'Colors · Layouts · States',
  modelSupportedLink: 'View model configuration',
  modelSupportedDesc:
    'Test with any model you already use—Doubao, Qwen, DeepSeek, Gemini, GPT, Kimi, MiMo, or your own OpenAI-compatible endpoint.',
  groundingShowcaseModels: 'Estimate cost for your model',
  groundingShowcaseDesc:
    'Pick a model you already have access to and check its token usage and grounding cost.',
  groundingShowcaseFeatured: 'Popular',
  groundingShowcaseByFamily: 'By model family',
  groundingShowcaseAllModels: 'By model family',
  groundingShowcaseRoles:
    'Supports OpenAI-compatible APIs and mixing models by role (Planning / Locate / Insight).',
  groundingShowcaseProviderSetup: 'setup guide',
  groundingShowcaseTitle: 'Cost calculator',
  groundingShowcasePlatform: 'Platform',
  groundingShowcaseResolution: 'UI screenshot resolution',
  groundingShowcaseLocates: 'UI grounding steps / $1',
  groundingShowcaseApiCreditLabel: '{amount} API credit',
  groundingShowcaseApiCreditLocates:
    'UI grounding steps / {amount} in API credits',
  groundingShowcaseApiCreditNote:
    'Eligible ChatGPT Pro 100 subscribers can claim monthly credits. Use a project API key from the linked API organization. The first grant is prorated.',
  groundingShowcaseApiCreditGuide: 'Claim API credits',
  groundingShowcaseTests: 'Estimated test runs',
  groundingShowcaseTestUnit: 'runs',
  groundingShowcaseTestAssumption: ' (~{steps} steps each)',
  groundingShowcaseTokens: 'Estimated tokens per grounding step',
  groundingShowcaseInputTokens: 'in',
  groundingShowcaseOutputTokens: 'out',
  groundingShowcaseNote:
    'Input and output tokens are estimated from screenshot pixel count. Costs use published reference prices.',
  groundingShowcaseSource: 'View the test report',

  // Test framework
  frameworkHeading: 'Interactive and business operations\nin one YAML file',
  frameworkDesc:
    'Each YAML step calls a Node: an interactive UI operation, a platform operation, or a custom business operation. Compose these Nodes into test cases that people and AI agents can read, write, and review.',
  frameworkAiTag: 'Interactive',
  frameworkNodeTag: 'Business',
  frameworkLegendLabel: 'Step types',
  frameworkAiTitle: 'Interactive operations',
  frameworkAiDesc:
    'APIs such as aiAct and aiAssert read the screen and follow natural-language instructions.',
  frameworkNodeTitle: 'Business operations',
  frameworkNodeDesc:
    'Custom Nodes use TypeScript to prepare test data, check APIs, and clean up resources.',
  frameworkStartLink: 'Create a test project',
  frameworkLink: 'Explore the framework design',
  frameworkCaseName: 'A paid order supports a full refund',
  frameworkCaseAct: 'Apply for a full refund and submit',
  frameworkCaseAssert: 'The page shows that the refund was submitted',

  // Test project
  projectEyebrow: 'TEST PROJECT',
  projectHeading: 'Customize your test project',
  projectDesc:
    'Extend Midscene Test with TypeScript Nodes for your business operations. Register them to make them callable from YAML, then generate a Markdown Node Spec describing all Nodes registered for the current execution project, including AI, platform, and custom business operations and their inputs. People and AI agents can use the Spec to reference these Nodes in test cases.',
  projectNodesRole: 'Define your operations',
  projectNodesDesc:
    'Implement business logic and declare its inputs in TypeScript.',
  projectSpecOperation: 'Registered Node names',
  projectSpecInputs: 'Descriptions and input parameters',
  projectSpecUsage: 'Reference for writing test cases',
  projectCaseSetup: 'Reference a custom Node',
  projectCaseAction: 'Supply its input parameters',
  projectCaseCheck: 'Combine it with AI actions and assertions',
  projectOutputsDesc:
    'Generate a Markdown description of the test project’s capabilities, then reference the registered Nodes in YAML cases.',
  projectSpecRole: 'Generated by midscene-test nodes',
  projectSpecDesc: 'Lists every registered Node and its input schema.',
  projectCasesRole: 'QA engineers · AI Agents',
  projectCasesDesc:
    'Compose cases from the Nodes in the spec, without reading the TypeScript.',
  projectLink: 'Develop custom Nodes',
  projectNodeDescription: 'Create a test order',
  projectCaseName: 'Full refund',
  projectCaseAct: 'Refund the order',
  projectCaseAssert: 'The refund is submitted',

  // Testing toolkit
  debuggingTitle: 'AGENT TOOLKIT',
  debuggingHeading: 'Integrate, replay, and debug',
  toolkitFrameworkTitle: 'An AI-native E2E testing framework',
  toolkitFrameworkDesc:
    'Write tests in YAML and natural language. Extend them with TypeScript Nodes to combine AI actions with business logic.',
  toolkitYaml: 'Test flows & expectations',
  toolkitTs: 'Custom business Nodes',
  toolkitEngineering:
    'Scaffolding, platform presets, lifecycle hooks, retries, isolation, and concurrency.',
  toolkitNodeDocs:
    'Generate Node references so people and AI agents can maintain tests together.',
  toolkitFrameworkLink: 'Explore Midscene Test',
  toolkitApiMetric: 'Actions · Assertions · Data extraction',
  toolkitSkillsTitle: 'Let AI coding agents operate your UI',
  toolkitSkillsDesc:
    'Give AI coding agents Midscene Skills to operate apps, verify interfaces, and inspect execution results.',
  toolkitApiTitle: 'Rich, flexible APIs',
  toolkitApiDesc:
    'Bring autonomous flows, precise actions, visual assertions, and data extraction into your existing test stack.',
  toolkitPlan: 'Autonomous flows',
  toolkitAction: 'Precise actions',
  toolkitAssert: 'Visual assertions',
  toolkitQuery: 'Data extraction',
  toolkitIntegration:
    'Integrate with Playwright, Puppeteer, or JavaScript. AI coding agents can also operate interfaces through Skills.',
  toolkitApiLink: 'Explore APIs',
  toolkitSkillsLink: 'Skills',
  toolkitReportTitle: 'Replay runs, debug interactively',
  toolkitReportDesc:
    'Review screenshots, AI decisions, and execution results in reports. Try and refine instructions in the Playground.',
  toolkitPlaygroundDesc:
    'Investigate failures with runtime logs. Try and refine instructions in the Playground.',
  toolkitReportAlt:
    'Midscene HTML report with an action list, execution timeline, and interface replay',
  toolkitReportLink: 'Explore reporting',
  toolkitPlaygroundLink: 'Try the Playground',

  // Feature Sections - BENCHMARKS
  benchmarksTitle: 'EVALUATION',
  benchmarksHeading: 'Benchmarks',
  benchmarkAppControlCostNote: 'for 60 tasks',

  // Feature Cards
  featureRichAPIs: 'Rich APIs',
  featureRichAPIsDesc:
    'Auto-planning for whole flows, plus atomic APIs like aiTap and aiAssert for precise tests.',
  featureSkills: 'Skills',
  featureSkillsDesc:
    'Drop-in Skills let AI coding agents test your UI through Midscene CLIs.',
  featureReportsPlayground: 'Reports & Playground',
  featureReportsPlaygroundDesc:
    'Replay every step in a visual report, and try ideas fast in the playground.',
  featureFlexibleIntegration: 'Flexible Integration',
  featureFlexibleIntegrationDesc:
    'Write tests in YAML with Midscene Test and extend them with custom TypeScript Nodes.',
  featureRichAPIsLink: '/reference/',
  featureSkillsLink: '/skills',
  featureReportsPlaygroundLink: '/get-started?scene=playground&platform=web',
  featureFlexibleIntegrationLink: '/midscene-test/overview',
  featureBenchmarkLink: '/android-world-benchmark-report',
  featureMobileWorldBenchmarkLink: '/mobile-world-benchmark-report',
  featureAppControlBenchLink: '/app-control-bench-report',

  // Grounding Benchmark Footer inside Model Showcase
  groundingCardTitle: 'Find a balanced model for your tests',
  groundingCardDesc:
    'See how 35 vision models perform across accuracy, speed, and cost in our 200-case E2E grounding benchmark report.',
  groundingCardCta: 'View benchmark report',

  // View All APIs
  apiMoreLink: 'View All APIs',
  apiMoreDesc:
    'Explore the complete API documentation for more automation capabilities.',

  // Three categories of instructions
  instructionPlanTitle: 'Autonomous goal',
  instructionPlanDesc:
    'Observes the screen, plans steps, locates targets, and adapts to popups or branches until the goal is met.',
  instructionPlanExample:
    'Complete the checkout form and stop before placing the order',
  instructionInstantTitle: 'Precise single action',
  instructionInstantDesc:
    'Skips multi-step planning to locate one target and run a fixed action — faster, lower token cost, and more predictable.',
  instructionInstantExample:
    'The "Save changes" button in the top-right corner',
  instructionInsightTitle: 'Read-only insight',
  instructionInsightDesc:
    'Reads the current screenshot to assert UI state or extract structured data without triggering any interaction.',
  instructionInsightExample:
    'The order confirmation banner shows status "Paid"',
  instructionMoreNote:
    'Also includes aiHover, aiKeyboardPress, domIncluded, and deepThink / deepLocate options.',
  instructionApiLink: 'API reference',

  // Who is Using
  whoIsUsingEyebrow: 'USERS',
  whoIsUsingTitle: 'Who is using Midscene',
  userVolcengine: 'Volcengine',
  userDouyin: 'Douyin',
  userAlibaba: 'Alibaba',
  userCtrip: 'Ctrip',
  userXiaomi: 'Xiaomi',
  userIqiyi: 'iQIYI',
  userLark: 'Lark',
  userSodaMusic: 'Soda Music',
  userBilibili: 'Bilibili',
  userBilibiliLogo: '/images/users/bilibili-color.svg',
  userBilibiliLogoWidth: '90',
  userDoubao: 'Doubao',
  userDongchedi: 'Dongchedi',

  // Bottom CTA and Footer
  bottomCtaTitle: 'Write your first E2E test in natural language',
  bottomCtaStart: 'Get started',
  bottomCtaExamples: 'Explore examples',
  licenseNotice:
    'Midscene is free and open source software released under the MIT license.',
  copyrightNotice: '© 2024-present ByteDance Inc. and its affiliates.',
} as const;
