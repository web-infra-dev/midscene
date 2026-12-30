# Replay roadbook viewer · Design draft

[中文](./README.zh.md)

This interactive draft explores how to review a recorded workflow before replay. It uses a seven-step approval example with Chinese labels and local screenshots. The displayed command, start URL and Markdown format are proposals. The viewer runs entirely on sample data and never executes the workflow.

## Run locally

From the repository root, install the example separately from the workspace.

```sh
cd examples/replay/roadbook-design
pnpm --ignore-workspace install --frozen-lockfile
pnpm run dev
```

Open the URL printed by Vite. For a static preview, run `pnpm run build` and then `pnpm run preview` in the same directory.

## Compare a step

Select step 03. The left panel describes the action and expected result. In the image pair, the numbered marker identifies the target and the green outline shows the expected change. Click a screenshot to inspect it, switch between before and after, or press Esc to close. Use ↑ and ↓ to move between steps.

![Step 03 in the light comparison view](./previews/compare.png)

## Scan the workflow

Choose 网格 (Grid) to review all seven pairs. Toggle light and dark with the icon at the top right. Use keys 1–3 to compare Report Blue, Console Blue and Graphite. Graphite is the default.

![Seven steps in the dark grid view](./previews/grid.png)

## Review the draft

- Can you tell which order changed in steps 03 and 04 without opening the full image?
- Are the conditional steps 02 and 05 easy to distinguish from required steps?
- Switch back to 对照 (Compare) and toggle Markdown. The export contains text only. To resolve its screenshot paths locally, save the file alongside a copy of [screenshots](./public/screenshots/).

Edit [the fixture and Markdown output](./src/playbookData.ts) or [the palettes](./src/skins/midscene-palettes.css) to try alternatives.
