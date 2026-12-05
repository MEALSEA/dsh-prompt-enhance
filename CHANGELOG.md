# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### 变更

- 仓库更名为 `MEALSEA/dsh-prompt-enhance`（贴合 DSH 插件生态的 `dsh-` 前缀惯例；GitHub 旧链接 301 重定向）。npm 包名不变，仍为 `@mealsea/dsh-prompt-enhance`。
- 英文标题由 `Prompt improve` 改为 `Improve prompt`（`locale/en.json` 的 `meta.title` 与面板标题一致）。
- README / README.en 新增「效果」截图两枚：优化面板、插件设置页。
- 新增 （商店截图清单，catalog 自动读取，无需改 PR）与 180px 商店图标 ；catalog 条目补 。
- 新增 GitHub Packages 发布流水线（，release 发布时用  推送同一制品）；README 增加 npm 徽章与 GitHub Packages 说明。

## [1.0.1] - 2026-12-05

### 变更

- 同步仓库文档进 npm 包：`README` 安装段新增 `dsh plugin add @mealsea/dsh-prompt-enhance@1.0.1`，补充 `docs/RELEASE.md`（staged publishing 流程）与 `docs/AUDIT-1.0.0.md`（发布前检查）。
- 运行时文件与 1.0.0 完全一致（`client.js` / `index.js` / `locale` / `cordis.patch.yml` 无改动），仅文档与版本号变化。

## [1.0.0] - 2026-12-05

首个公开版本。

### 发布

- npm：`@mealsea/dsh-prompt-enhance@1.0.0`（2026-12-05 通过 staged publishing 发布并审批；`dist.integrity` 见 `docs/RELEASE.md`）。
- GitHub Release：`v1.0.0`（预构建 `prompt-enhance-1.0.0.tgz` / `.zip`）。

### 新增

- 输入框工具行的「✨ 优化提示词」芯片；点开先进入**确认态**（不调用模型、不产生 token），点「开始优化」才发起改写。
- 面板展示「原文 / 增强后」与改动说明；「应用修改」写回草稿，5 秒内可撤销。
- 模型选择器：面板右上角列出可用模型，首项「跟随默认」，选择存于 `localStorage`，切换不触发请求。
- Host 半同源路由（主 `/api/prompt-enhance/enhance`，备用 `/x-prompt-enhance/enhance`），内部用 `ctx.llm.stream` 调当前默认模型；失败自动降级为本地规则结果并标注原因。
- 跟随 DSH 外观（亮/暗、字号、控件尺寸）与语言；设置页可锁定 CN / EN。
- 插件设置页（齿轮入口），同一组件挂载到 DSH「设置」栏的 `settings.section`。
- 命令/引用前缀（`/goal`、开头的 `@文件`）下只改写正文，前缀原样保留。
- 写回使用 detect 坐标并带 revision CAS；冲突判定只比较正文，未改草稿不会误报。

### 修复

- 模型列表在打开选择器时被自身清理逻辑中止、永久停在「加载模型列表…」。
- 带前缀芯片时写回区间用 clipboard 坐标导致 `insertText` 静默失败、面板误报「草稿在你确认前被修改过」。
- 面板向下展开遮挡输入框；改为浮在输入卡片外侧（下方优先、空间不足翻上方）。
- 暗色下半透明菜单底导致的配色偏差；改用实色 `--dsw-specific-sidebar-fill`。

### 测试

- `node test/host.mjs`：56 项断言。
- `node test/smoke.mjs`：201 项断言。
