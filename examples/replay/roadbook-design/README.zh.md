# Replay 操作路书 · 设计草案

[English](./README.md)

这份交互稿用一个七步审批流程，展示如何在回放前核对操作和预期变化。页面只读取本地示例数据和截图，不会执行审批。页面里的回放命令、起始地址和 Markdown 格式均为设计示意。

## 本地预览

从仓库根目录进入示例目录，单独安装依赖。

```sh
cd examples/replay/roadbook-design
pnpm --ignore-workspace install --frozen-lockfile
pnpm run dev
```

打开 Vite 输出的地址。要查看静态构建结果，在同一目录依次运行 `pnpm run build` 和 `pnpm run preview`。

## 逐步对照

点击第 03 步。左栏列出动作和预期结果，右栏并排展示操作前后的截图。编号标出点击位置，绿框标出预期变化。点击截图可以放大并切换操作前后，按 Esc 退出大图，用 ↑ 和 ↓ 切换步骤。

![浅色对照视图中的第 03 步](./previews/compare.png)

## 浏览整个流程

切换到「网格」可以一起查看七组截图。右上角图标切换深浅色，数字键 1–3 分别选择 Report 官方蓝、单色控制台钴蓝和蓝调石墨。默认使用蓝调石墨。

![深色网格视图中的七步流程](./previews/grid.png)

## 评审时可以试试

- 不放大截图，能否分辨第 03、04 步各自放行了哪张单据？
- 能否一眼看出第 02、05 步只在弹窗或浮层出现时执行？
- 回到「对照」，勾选 Markdown 查看原文。导出的文件只含文本，如需在本地解析截图路径，把 [screenshots 文件夹](./public/screenshots/) 复制到导出文件旁。

可以修改[示例数据与 Markdown 输出](./src/playbookData.ts)或[配色方案](./src/skins/midscene-palettes.css)来对比不同设计。
