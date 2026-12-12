# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [1.1.2] - 2026-12-12

### 修复

- **放宽 DSH 版本基线**：`engines.dsh` 从 `>=0.2.3` 改为 **`>=0.2.2-rc.5`**。`connection.requestRejection` 在 `0.2.2-rc.5` 已提供（实时 Inspect + 401/403 实测确认），旧声明会把当前可用的宿主误挡在安装/激活之外。
- 新增 `docs/COMPATIBILITY.md`：记录支持范围（DSH 版本、Host/Client 服务依赖、降级行为、实测记录），并在 README / README.en / `docs/DETAIL.md` 的版本要求处链接。

### 说明

- 运行时逻辑无变化；`1.1.0` 起的能力、默认值与上限保持不变。

## [1.1.1] - 2026-12-12

### 修复

- HTTP 路由接入宿主准入：改写与模型清单两条本地 HTTP 路由现在先问 composition 的 `connection` 服务（`requestRejection`），由 DSH 的 Host/Origin 围栏与浏览器登录态统一裁决，替换原先只比较 `Origin` 的本地检查；拿不到该服务的旧宿主仍回退到本地 Origin 检查。拒绝时分别返回 `401 unauthorized` / `403 forbidden`。
- `engines.dsh` 限定为 `>=0.2.3`：声明插件依赖的 DSH 能力基线（`connection.requestRejection`）。

### 文档

- README / DETAIL 补充「路由经宿主准入」的说明；这也是市场条目移除「HTTP 路由无权限校验」提示所需的改动。


## [1.1.0] - 2026-12-06

### 新增

- 工作区/文件感知（只读、默认关闭）：设置页可打开「读取工作区上下文」，Host 半按草稿里的路径与关键词在**当前会话工作区**内搜索并读取文本片段（最多文件数、每文件行数、总 token 三层预算）；读取经 `fs.resolve` + `fs.contains` 读前/读后双重围栏，只调用 `workspaceFiles.read/search/list`，不写入、不修改工作区。默认关闭时对文件系统零调用。
- 审计清单：预览/冲突态在结果下方展示实际读取的文件、每个文件的行数与 tokens、总量、工作区根、来源（当前/历史会话）、截断与跳过/错误原因，所有读取可核对。
- `/` 命令语义感知：草稿以 `/goal`、`/plan` 等命令开头时，从命令注册表读取描述并注入 system 提示词；命令前缀仍原样保留。
- 语义级 diff：增强后按 token 级 LCS 标出新增/删除（输出时压缩空白、中文按字切分、超 400 token 自动降级为行级），带「新增 / 删除 / 未变」图例与删除线/背景高亮。
- 悬浮位置提示：增强结果中来自工作区文件的函数/类/变量名整词匹配并加下划线，悬浮显示 `≈ 文件:行（附近 ±3 行）`；提示只影响渲染，写回与撤销仍使用纯文本。
- 设置新增工作区上下文参数：`awareness` 默认 `off`；`contextTokens` 默认 800（400 / 800 / 1200）；`contextLines` 默认 80（40 / 80 / 160）；`contextFiles` 默认 5（3 / 5 / 8）。旧设置读取时自动补齐默认值，`localStorage` 键不变。

### 修复

- 修复：默认 800 token 预算下，体积正常的真实代码文件会被**整页丢弃**（如 `client.js` 前 80 行约 894 tokens，直接导致 `files=[]`、`skipped='budget-exhausted'`，模型收不到任何上下文）。现在每个候选只读取一次，整页超预算时按**完整行前缀**裁剪到剩余预算内（`MIN_CONTEXT_LINES=8`，至少保留 8 行，并重算 `lines` / `endLine` / `tokens`）；裁到 8 行仍放不下才跳过该文件并继续下一个候选。发生裁剪或因预算跳过文件时置 `truncated=true`；仅当没有任何文件被收录、且确有候选因预算被跳过时，才返回 `skipped='budget-exhausted'`。只读边界与请求字段均未变。

### 变更

- 仓库更名为 `MEALSEA/dsh-prompt-enhance`（贴合 DSH 插件生态的 `dsh-` 前缀惯例；GitHub 旧链接 301 重定向）。npm 包名不变，仍为 `@mealsea/dsh-prompt-enhance`。
- 英文标题由 `Prompt improve` 改为 `Improve prompt`（`locale/en.json` 的 `meta.title` 与面板标题一致）。
- README / README.en 新增「效果」截图两枚：优化面板、插件设置页。
- 新增 （商店截图清单，catalog 自动读取，无需改 PR）与 180px 商店图标 ；catalog 条目补 。
- 新增 GitHub Packages 发布流水线（，release 发布时用  推送同一制品）；README 增加 npm 徽章与 GitHub Packages 说明。
- README / README.en / `docs/DETAIL.md` 增补工作区感知、审计清单、`/` 命令语义、语义 diff、悬浮位置提示与隐私边界说明；`docs/DETAIL.md` 新增「设计取舍」一节，引用 `docs/dev/context-facts.md` 与 `docs/dev/awareness-contract.md`（两份已定稿文档未改动）。

### 说明（已裁定行为）

- 感知关闭时，Host 响应里**不出现** `context` 字段，客户端以 `context === undefined` 判定「未启用感知」；开启开关但未匹配到文件时，才返回 `context.enabled=false` 的审计对象。
- 命令描述取不到命令注册表时，`command.source='fallback'` 且 `description` 使用通用文案「命令说明不可用」/“Command description unavailable”；本地兜底表只用于向 system 注入命令语义，不作为面板描述展示。

### 测试

- `node test/host.mjs`：281 项断言。
- `node test/smoke.mjs`：271 项断言。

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
