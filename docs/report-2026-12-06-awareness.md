# 提示词增强插件「工作区感知」迭代交付报告

## 0. 报告元信息

| 项目 | 说明 |
|---|---|
| **报告主题** | `prompt-enhance` 插件 v1.7 迭代：只读工作区感知、`/` 命令语义、参数化限制、语义级 diff、悬浮位置提示 |
| **用途** | 交付验收（证明能力与边界）+ 后续决策输入（是否发版、如何对外说明） |
| **目标读者** | 项目维护者（MEALSEA）、代码审阅者、后续接手该插件的工程师 |
| **内容范围** | 本轮两个提交（`46216af`、`766b3cc`）的能力、参数、只读/隐私边界、验证证据、过程与已知风险；不含市场 PR 评审与 npm 发版操作细节 |
| **格式** | 中文 Markdown，表格 + 短段落；证据可复跑（附录给命令） |
| **篇幅要求** | 约 3000 字 / 200 行；结论先行，细节放附录 |

> 一句话结论：**功能已全部落地并推送 `main`，双测 281/271 全绿；真机验证中发现并修复了一个"默认配置下真实代码文件永远进不来"的预算缺陷。**

---

## 1. 摘要

本轮把插件从「改写草稿」推进到「有上下文地改写」：

1. **只读工作区感知**：按草稿里的关键词取候选文件，读行窗口，随请求发给模型；**全程只读**，且每次读取都过工作区围栏。
2. **可审计**：面板逐行显示「文件 · 行数 · tokens」与预算/截断状态，用户能知道"这次读了什么、花了多少"。
3. **`/` 命令语义**：识别命令名（不猜本地化 token），把命令描述注入 system，并在面板标注描述来源。
4. **参数化**：感知默认关闭；开启后文件数/行数/token 三档可调，Host 侧再强制一次硬上限。
5. **语义级 diff + 悬浮位置**：token 级差异展示（新增高亮、删除删除线，超长退化行级）；预览里的符号可悬浮看到粗略位置，且**不进入写回文本**。

验收口径：能力可用、默认安全、失败可降级、只读可证明、测试可复跑。

---

## 2. 交付物与版本

仓库：`MEALSEA/dsh-prompt-enhance`，分支 `main`，工作区 clean。本轮两个提交（远端 sha 与本地一致）：

| commit | 时间（+08） | 说明 | 规模 |
|---|---|---|---|
| `46216af` | 12-06 13:53 | feat: 只读工作区感知、命令语义、语义 diff、悬浮位置 | 11 files，+4136/−55 |
| `766b3cc` | 12-06 14:00 | fix: 上下文按剩余 token 预算裁剪行前缀 | 6 files，+295/−44 |

`46216af` 的主要文件增量：`client.js` +730、`index.js` +767、`test/host.mjs` +405、`test/smoke.mjs` +263，新增设计证据 `docs/dev/context-facts.md`（643 行，API 调研）与 `docs/dev/awareness-contract.md`（1253 行，接口契约），`.gitignore` 增加 `.agent-teams/`。

当前规模（HEAD `766b3cc`）：`client.js` 2492 行、`index.js` 1188 行、`test/host.mjs` 943 行、`test/smoke.mjs` 857 行、`docs/DETAIL.md` 174 行。

**版本状态**：`package.json` 仍为 `1.0.1`（本轮未 bump）。npm `latest=1.0.1`、GitHub Packages 有 1.0.1 镜像；本轮能力**尚未**进入任何已发布制品。

---

## 3. 能力与参数

### 3.1 五项能力

| 能力 | 行为 | 失败时 |
|---|---|---|
| 工作区感知 | 关键词 → `workspaceFiles.search/list` 候选 → 行窗口读取 → 预算裁剪 | `context.skipped` 五值之一，改写照常 |
| 审计清单 | `ContextList`：文件名、起始行、行数、tokens、合计、`truncated` | 空列表 + 降级文案 |
| `/` 命令 | 命令名取 `InputState.claim.name`；描述由 Host `commands.list` 提供 | `source='fallback'` + 通用文案，兜底语义只进 system |
| 语义 diff | token 级 LCS，add 背景高亮 / del 删除线；>400 token 退化行级 | 大文本退化为整段 del + add |
| 悬浮位置 | `symbols` 整词包裹，`title="≈ file:line（附近 ±3 行）"` | 无命中则不包裹 |

### 3.2 默认值与硬上限

| 参数 | 默认 | 可选项 | Host 硬上限 |
|---|---|---|---|
| `awareness` | **off**（零文件读取） | on / off | — |
| `contextFiles` | 5 | 3 / 5 / 8 | 8 |
| `contextLines` | 80 | 40 / 80 / 160 | 160 |
| `contextTokens` | 800 | 400 / 800 / 1200 | 1200 |

其它常量：`estimateTokens = ceil(len/3.5)`、`MIN_CONTEXT_LINES = 8`、`CONTEXT_TIMEOUT_MS = 2500`、最多 6 条关键词提示、最多 16 个候选、`symbols` 上限 100。

### 3.3 关闭即安全

`awareness=off` 时：不发送 `sessionId`、不发起任何文件读取、响应中**不出现** `context` 字段（客户端以 `undefined` 判"未启用"）。这是为兼容旧宿主保留的零增量约定，不是遗漏。

---

## 4. 只读与隐私边界

| 约束 | 实现 |
|---|---|
| 读入口唯一 | 只用 `workspaceFiles.read/list/search/stat`；`fs` 仅 `resolve/contains` |
| 不可写 | `index.js` 全文无 `writeText/writeFile/patchText/editText/deleteFile/moveFile`，无 Node `fs` 导入 |
| 双重围栏 | 读前 `fs.resolve(workspaceRoot)` + `resolve(relPath)` + `contains`；读后按返回的 `absolutePath` 再 `contains` 一次 |
| 不猜会话 | 只走 live `sessions.get(id).header.cwd` → 非 live `sessionPersistence.stat(id)`；**禁止** `sessions.list()` 取"最近会话" |
| 命令名可信 | 只认 `claim.name`；禁止从 `claim.token` 猜（内建命令 token 是本地化词，如 `/目标`） |
| 发送内容 | 草稿正文 + 匹配文件片段 + 相对路径 + 命令名/语义；不发绝对路径、不发未命中的文件 |

`skipped` 取值固定五种：`no-session` / `no-workspace` / `search-failed` / `read-failed` / `budget-exhausted`。感知失败只写 `context.error`，HTTP 仍 200，改写照常返回。

---

## 5. 验证证据

### 5.1 自动化测试

| 命令 | 结果 |
|---|---|
| `node test/host.mjs` | ✅ **281 项断言** |
| `node test/smoke.mjs` | ✅ **271 项断言** |
| `node --check index.js` / `client.js` | 通过 |

关键断言（不止"总数"）：

- **只读白名单**：测试桩的 `workspaceFiles` 暴露 `write/remove/delete` 且调用即抛；末尾断言实际调用集合 ⊆ `{read,search,list}`，`fs` ⊆ `{resolve,contains}`。
- **围栏**：越界路径被预围栏拒绝；读后 `absolutePath` 复核仍不通过则丢弃并计入 `skippedFiles`。
- **预算不变量**（覆盖 20+ 个响应）：`totalTokens ≤ 上限`、`totalTokens === Σ files.tokens`、`files 非空 ⇒ 不得出现 budget-exhausted`。
- **本地化命令**：`/'目标'` token 不得被解析成命令名；只认 `claim.name='goal'`。
- **写回纯净**：写回字符串不含 `pe-sym`、`<span`、`[[` 等标记。

### 5.2 真机验证（重载插件后，真实会话 + 真实工作区）

| 请求 | 结果 |
|---|---|
| 无 `sessionId`，`awareness.on` | `200`，`text` 正常改写，`context.skipped='no-session'`（不猜会话） |
| 有 `sessionId`，`maxTokens=800` | `client.js` 1–71 行、**789 token**、`truncated=true`、22 个符号 |
| 有 `sessionId`，`maxTokens=400` | `client.js` 1–38 行、**394 token**、`truncated=true`、14 个符号 |

### 5.3 发现并修复的缺陷

**现象**：默认配置（800 token / 80 行）下，感知返回 `enabled=false, files=[], skipped='budget-exhausted'`，真实代码文件一个都进不来。

**根因**：采集器先按 80 行整页读取，再判断 `totalTokens + item.tokens > maxTokens` 就丢弃整页。`client.js` 前 80 行约 3125 字符 → `ceil(3125/3.5)=893 > 800`，第一个候选即被整页丢弃。

**修复**：改为"读取 + 预算"单遍——整页超剩余预算时按**完整行前缀**裁剪并重算行数/token，裁到 `MIN_CONTEXT_LINES=8` 仍放不下才跳过并继续下一个候选；`budget-exhausted` 只在 `files` 为空时出现。每个候选仍只读一次，默认值不变。

**对照**：修复前 `files=[]`；修复后 800 → 71 行/789 token，400 → 38 行/394 token。

---

## 6. 过程与协作

本轮由 AgentTeams 执行：6 名成员、10 个任务（调研 → 契约 → 双端并行实现 → 测试审计 → 文档 → 推送 → 修复 → 复验 → 再推送）。写作用域按文件隔离：`host-dev` 只碰 `index.js` + `test/host.mjs`，`client-dev` 只碰 `client.js` + `test/smoke.mjs`，`verifier` 只碰测试，`integrator` 只碰文档并负责提交。

**captain 三次纠偏，均是"事实优先于文档"**：

1. 调研文档断言"Client slot 拿不到 sessionId"，但运行中应用的 Slot Inspect 显示 `conversation.input.left` 的 standardProps **含** `sessionId`。契约随之改为直接取 slot prop，禁止"被动 input source 捕获"与"Host 取最近会话"（后者会读到别人的工作区）。
2. 调研漏了"`workspaceFiles.read` 服务层允许工作区外路径"，契约补上双重围栏要求。
3. 真机验证发现预算缺陷，未让测试通过掩盖问题，而是新开修复任务链（repair → 对抗性验证 → 文档与推送）。

两条**有意保留的行为**已写入 `docs/DETAIL.md`，避免后来者当 bug 改回去：感知关闭时不出现 `context` 字段；`command.source='fallback'` 时描述用通用文案。

---

## 7. 已知限制与风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 符号识别是启发式（`function`/`=>`/`class` 正则） | 复杂语言结构可能漏标或错标位置 | 只用于预览提示，不进入写回；错标不影响正确性 |
| 裁剪只做"行前缀" | 可能截断在函数中间 | 面板显示起止行；`truncated=true` 明示 |
| token 估算为 `len/3.5` | 与真实分词器有偏差（CJK/代码密度不同） | 三档预算留余量；Host 硬上限兜底 |
| 围栏依赖 `fs.contains` 的正确实现 | 若 API 语义变化可能越界 | 测试断言越界路径被拒；读后二次复核 |
| 默认关闭 | 用户可能不知道有该能力 | 设置页提供开关；README/DETAIL 说明 |
| Host 半需重载才能生效 | 改完不重载会以为"没生效" | 文档写明"禁用→启用插件"或重启 |
| 本轮未发版 | npm/market 用户拿不到 | 见下节建议 |

---

## 8. 后续建议

1. **发 1.1.0**：本次是新增能力（新增设置项、响应字段、UI 区块），按语义化版本应 minor bump；流程仍是 `npm stage publish` → 账号持有人 2FA `approve` → `verify`。
2. **更新 Release 说明**：在 `v1.1.0` 里写明"感知默认关闭、开启后才读文件、只读且可审计"，避免用户误解为"默认偷读代码"。
3. **market 条目**：仓库已满 1 天，可重跑 `regate.yml` 让 `Submission gate` 转绿；条目描述建议补一句"read-only, opt-in workspace awareness"。
4. **可选增强**：函数级裁剪（按符号边界截断）、感知结果缓存（同会话同文件复用）、diff 折叠开关。

---

## 9. 附录

### 9.1 可复跑命令

```bash
cd /d/prompt_enhance
node test/host.mjs
node test/smoke.mjs
git log --oneline -2
git status --short
```

真机验证（需先禁用→启用插件以重载 Host 半；端口取当前 GUI 地址）：

```bash
curl -s -X POST http://127.0.0.1:<port>/api/prompt-enhance/enhance \
  -H 'content-type: application/json' \
  -d '{"text":"检查 client.js 的 enhance 函数如何处理 awareness","locale":"zh",
       "sessionId":"<uuid>",
       "awareness":{"enabled":true,"maxFiles":5,"maxLinesPerFile":80,"maxTokens":800}}'
```

### 9.2 关键文件

| 文件 | 作用 |
|---|---|
| `client.js` | 入口芯片、面板、设置页、语义 diff、悬浮位置、HTTP 客户端 |
| `index.js` | Host 路由、模型调用、只读上下文采集、命令描述 |
| `docs/dev/context-facts.md` | 宿主侧 API 调研（带 asar 路径与行号证据） |
| `docs/dev/awareness-contract.md` | 接口契约（硬约束、请求/响应、逐行伪代码） |
| `docs/DETAIL.md` | 用户向能力说明与参数表 |
| `CHANGELOG.md` | Unreleased 记录 |

### 9.3 术语

- **感知（awareness）**：把工作区中与草稿相关的文件片段随请求发送给模型。
- **围栏（fence）**：用 `fs.contains` 保证读取路径位于工作区内。
- **`budget-exhausted`**：本次没有收录任何文件，且确有候选因预算被跳过。

---

*报告生成时间：2026-12-06 15:41（Asia/Shanghai）；对应提交 `766b3cc`。*
