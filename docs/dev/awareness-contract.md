# 工作区感知 / 命令感知 / 语义 diff / 悬浮位置 —— 实现契约

- 版本：1.0（2026-12-06）
- 适用仓库：`D:\prompt_enhance`
- 适用文件：`index.js`（Host 半）、`client.js`（Client 半）、`test/host.mjs`、`test/smoke.mjs`
- 本文是 host-dev 与 client-dev 的唯一接口来源。两人只凭本文即可并行编码，不需要再互相确认字段。
- 与 `docs/dev/context-facts.md` 冲突时：**以本文为准**。`context-facts.md` §4.4「Client slot 拿不到 sessionId」已被 live Cordis Inspect 纠正：`conversation.input.left` 的 standardProps 明确带 `sessionId: SessionId`，本契约直接使用该 prop，不做被动 input source、不做「最近会话」兜底。

---

## 0. 硬约束（先读这一节，违反即返工）

1. **只读**：Host 只允许调用 `workspaceFiles.read/list/search/stat` 与 `fs.resolve/contains`。禁止调用任何 `fs.writeText/editText/patchText/deleteFile/moveFile`，禁止任何 `workspaceFiles` 写操作（该服务本身也没有写方法）。不得为了「省事」用 Node `fs` 直接读文件。
2. **隐私围栏**：`workspaceFiles.read` 允许工作区外绝对路径，服务不围栏。每次读取前必须用 `fs.resolve(workspaceRoot)` + `fs.resolve(relativePath)` + `fs.contains(root, target)` 预围栏；读取后再用返回的 `absolutePath` 做一次 `fs.contains` 复核。越界 → 不读、计入 `context.skippedFiles`。**绝不**降级到其它会话的工作区。
3. **会话解析只有两条路**：`ctx.get('sessions').get(sessionId)?.header.cwd`（live）→ `await ctx.get('sessionPersistence').stat(sessionId)` 的 `header.cwd`（非 live）。两条都失败 → `context.enabled=false, context.skipped='no-workspace'`。**禁止**用 `sessions.list()` 取「最近会话」、禁止用 `sandboxPolicy.workspaceRoot` 猜当前会话根。
4. **sessionId 来源**：Client 直接使用 slot standard prop `sessionId`，随 `conversation.input.left` 的 slotProps 传入（`EnhanceTrigger` 已收到全部 slotProps）。开启感知时 `sessionId` 必须随请求发送；缺失时 Host 只能降级为 `no-session`，不能猜。
5. **预算双层**：Host 强制 `maxFiles / maxLinesPerFile / maxTokens` 三个上限；Client 只负责把设置值传下去并展示结果。任一上限触顶 → 立即停止，`context.truncated=true`。
6. **token 估算唯一公式**：`estimateTokens(text) = Math.ceil(String(text).length / 3.5)`。Host、测试、文档统一使用它，Client 不重新估算。
7. **命令名来源**：Client 只用 `InputState.claim.name`；**禁止**拆 `claim.token`（内建命令 token 是本地化词，例如 zh 的 `/目标`，字符串无法可靠还原）。Host 用 `ctx.get('commands').list(ctx.get('agents').get(sessionId))` 取描述；Client 不额外调 `remote.commands`。
8. **感知失败不阻断改写**：`awareness_denied` / `awareness_failed` 只写入 `context.error`，HTTP 仍为 200，照常返回 `{text}`。它们不加入 `ERROR_CODES`，不产生 `panel.error.*` 文案。
9. **悬浮提示不改变写回文本**：`SymbolText` 只用于预览渲染；`applyNow` / `undo` 仍然使用 `state.res.text` 纯字符串，任何 span 包装都不得进入写回内容。
10. **文件所有权**：host-dev 只改 `index.js` 与 `test/host.mjs`；client-dev 只改 `client.js` 与 `test/smoke.mjs`。除本文外不得互相改文件；`package.json`、`cordis.patch.yml`、`locale/*.json` 不变。

---

## 1. 常量与共享定义

### 1.1 Host 常量（`index.js` 顶部，模块作用域）

```js
const CONTEXT_DEFAULTS = Object.freeze({ maxFiles: 5, maxLinesPerFile: 80, maxTokens: 800 })
const CONTEXT_LIMITS = Object.freeze({ maxFiles: 8, maxLinesPerFile: 160, maxTokens: 1200 })
const CONTEXT_MAX_HINTS = 6              // 每次最多用 6 个提示词
const CONTEXT_MAX_READ_CANDIDATES = 16   // 最多预读 16 个候选文件
const CONTEXT_MAX_SYMBOLS = 100          // 响应中 symbols 上限
const CONTEXT_TIMEOUT_MS = 2500          // 感知采集独立预算，超时降级，不影响模型改写
const CONTEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.md',
  '.css', '.scss', '.html', '.vue', '.svelte',
  '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.cs',
  '.c', '.h', '.cpp', '.hpp', '.sh', '.yml', '.yaml', '.toml',
])
const CONTEXT_EXCLUDED_PREFIXES = [
  '.git/', 'node_modules/', 'dist/', 'build/', 'coverage/',
  '.next/', '.cache/', 'vendor/', '.agent-teams/',
]
```

`estimateTokens` 与 `contextFileScore` 必须是纯函数，便于单测。

```js
/** 唯一 token 估算公式；参数会被 String() 化。 */
function estimateTokens(text) {
  return Math.ceil(String(text == null ? '' : text).length / 3.5)
}
```

### 1.2 相对路径规范

所有对外路径 `path` 一律是 **工作区相对、POSIX 分隔、无前导 `./`**：

```js
function normalizeRelPath(path) {
  return String(path == null ? '' : path).replace(/\\/g, '/').replace(/^\.\//, '')
}
```

- `context.files[].path`、`symbols[].file`、`command` 里的路径全部使用该规范。
- `context.files[].absolutePath` 保留 Host 返回的原始绝对路径，仅用于审计展示。
- 绝对路径、以 `/` 开头的路径、包含 `..` 段的候选一律不进入读取（预围栏会再拒绝一次）。

---

## 2. A) 请求契约：`POST /api/prompt-enhance/enhance`

路由不变，仍为 `ROUTE_PATHS`（`/api/prompt-enhance/enhance` 与 `/x-prompt-enhance/enhance`）。请求体是 JSON，在现有字段上**只增不改**：

```jsonc
{
  // ---- 旧字段，语义完全不变 ----
  "text": "要改写的草稿正文（必填，trim 后非空，≤ 8000 字符）",
  "locale": "zh | en | zh-CN | en-US | ...（可选，缺省按 zh）",
  "provider": "deepseek（可选，必须与 model 同时出现）",
  "model": "deepseek-chat（可选，必须与 provider 同时出现）",

  // ---- 新字段，全部可选；旧 Client 不传时行为与当前完全一致 ----
  "sessionId": "当前会话 id；awareness.enabled=true 时必填",
  "awareness": {
    "enabled": true,          // 缺省 false；只有严格 true 才启用
    "maxFiles": 5,            // 缺省 5，夹到 [1, 8] 的整数
    "maxLinesPerFile": 80,    // 缺省 80，夹到 [1, 160] 的整数
    "maxTokens": 800          // 缺省 800，夹到 [1, 1200] 的整数
  },
  "commandName": "goal"        // 可选；无前导斜杠、小写、[a-z0-9][a-z0-9_-]{0,63}
}
```

### 2.1 Host 归一化规则（必须逐字实现）

```js
function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function normalizeAwarenessRequest(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: source.enabled === true,
    maxFiles: clampInt(source.maxFiles, CONTEXT_DEFAULTS.maxFiles, 1, CONTEXT_LIMITS.maxFiles),
    maxLinesPerFile: clampInt(source.maxLinesPerFile, CONTEXT_DEFAULTS.maxLinesPerFile, 1, CONTEXT_LIMITS.maxLinesPerFile),
    maxTokens: clampInt(source.maxTokens, CONTEXT_DEFAULTS.maxTokens, 1, CONTEXT_LIMITS.maxTokens),
  }
}

function normalizeCommandName(raw) {
  if (typeof raw !== 'string') return ''
  const name = raw.trim().replace(/^\/+/, '').toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) ? name : ''
}
```

- `awareness` 缺失、为 `null`、不是对象 → 等价于 `{ enabled: false }`。
- `enabled` 只认布尔 `true`；字符串 `"true"`、数字 `1` 都视为 false（防御性）。
- `sessionId`：`typeof === 'string'` 且 `trim()` 后非空且长度 ≤ 256 才有效；否则视为缺失（返回 `null`，不截断、不伪造）：
  ```js
  const sessionId = typeof payload.sessionId === 'string'
    && payload.sessionId.trim()
    && payload.sessionId.trim().length <= 256
    ? payload.sessionId.trim()
    : null
  ```
- `commandName` 归一化失败 → 视为未提供；不报错。
- 请求体仍是 64 KiB 上限；新字段很小，不会触发 `too_large`。

### 2.2 旧字段兼容性判定（Host 测试必须覆盖）

请求不含 `awareness` 时：

- 用户消息文本必须与当前实现**逐字节一致**（`rewrite` 收到的 `text` 就是原 `text`）；
- 响应不得出现 `context`、`symbols`；
- 其它行为（模型选择、错误码、超时、清洗）保持现状。

---

## 3. B) 响应契约

成功响应仍是 HTTP 200：

```jsonc
{
  "text": "改写后的正文",
  "notes": [],                       // 保留字段；Host 目前恒为空数组，Client 兼容缺省

  "context": { /* 3.1；仅当请求 awareness.enabled === true 时出现 */ },
  "symbols": [ /* 3.2；与 context 同时出现，context 不出现时也不出现 */ ],
  "command": { /* 3.3；仅当请求 commandName 有效时出现，与 awareness 无关 */ }
}
```

- `awareness.enabled !== true` → **不出现** `context` 与 `symbols`。这样旧 Client 完全不受影响。
- `commandName` 有效 → 即使 awareness 关闭也返回 `command`（命令感知独立于文件感知）。
- 模型改写失败仍走现有 502 / 499 / 503 错误响应；感知失败**不改变** HTTP 状态。

### 3.1 `context` 对象（字段全部唯一定义）

```ts
interface ContextFile {
  path: string           // 工作区相对 POSIX 路径
  absolutePath: string   // 审计用绝对路径（已通过 fs.contains 围栏）
  startLine: number      // 本次纳入的起始行，1 基；v1 恒为 1（读取 offset=1）
  endLine: number        // startLine + lines - 1
  lines: number          // 本次纳入的行数，等于 workspaceFiles.read 返回的 page.lines
  tokens: number         // estimateTokens(page.text)
  score: number          // 见 §4.6，整数
}

interface ContextBudget {
  maxFiles: number
  maxLinesPerFile: number
  maxTokens: number
}

interface ContextError {
  code: 'awareness_denied' | 'awareness_failed'
  message: string        // 可读诊断，截断到 200 字符
}

interface ContextResult {
  enabled: boolean       // 严格等于 files.length > 0
  skipped?: 'no-session' | 'no-workspace' | 'search-failed' | 'read-failed' | 'budget-exhausted'
  error?: ContextError
  sessionId: string | null       // 解析成功时是请求里的 sessionId，否则 null
  workspaceRoot: string | null   // 解析成功时是会话 cwd，否则 null
  source: 'live' | 'persisted' | 'none'
  skippedFiles: number   // 因越界、非文本、过大、读取异常而跳过的候选文件数（预算拒绝不计）
  truncated: boolean     // 任一上限触顶（见 §4.8）
  files: ContextFile[]   // 按 score 降序、path 升序
  totalFiles: number     // files.length
  totalLines: number     // sum(files[].lines)
  totalTokens: number    // sum(files[].tokens)
  budget: ContextBudget  // 回显归一化后的预算
}
```

字段存在性规则（必须严格）：

| 情况 | `enabled` | `skipped` | `error` | 其它 |
|---|---|---|---|---|
| awareness 未开启 | 不出现整个 `context` | — | — | 不出现 `symbols` |
| `sessionId` 缺失 | `false` | `'no-session'` | `{code:'awareness_denied', message:'sessionId required'}` | `sessionId=null`、`workspaceRoot=null`、`source='none'` |
| 会话存在但没有 cwd | `false` | `'no-workspace'` | `{code:'awareness_denied', message:'session workspace not found'}` | 同上 |
| 搜索/列表全部失败 | `false` | `'search-failed'` | `{code:'awareness_failed', message:...}` | `workspaceRoot/source` 保留已解析值 |
| 所有候选读取失败 | `false` | `'read-failed'` | `{code:'awareness_failed', message:...}` | 同上 |
| 预算装不下第一个文件 | `false` | `'budget-exhausted'` | 不出现 | `truncated=true`、`files=[]` |
| 草稿里没有可用提示词，或没有候选文件 | `false` | 不出现 | 不出现 | `files=[]`、`truncated=false`，Client 显示「无匹配文件」 |
| 至少纳入一个文件 | `true` | 不出现 | 部分搜索/读取异常时才有 `awareness_failed` | `truncated` 按 §4.8 |

- `skipped` 的取值集合**严格限定**为上表 5 个（不新增 `disabled`、`no-hints` 等值）；未开启时整个 `context` 不出现；无匹配文件时省略 `skipped`。
- `error.code` 与 `skipped` 的对应关系：
  - `no-session` / `no-workspace` → `awareness_denied`
  - `search-failed` / `read-failed` → `awareness_failed`
  - `budget-exhausted` → 无 error
- 部分成功（`files.length > 0`）但搜索或读取过程中抛过异常：`enabled=true`、`skipped` 不出现、`error={code:'awareness_failed'}`；每个被跳过的文件同时计入 `skippedFiles`。
- `context` 出现时，所有非可选字段必须出现（含 `sessionId/workspaceRoot/source/skippedFiles/truncated/totalFiles/totalLines/totalTokens/budget`），不得省略。

### 3.2 `symbols` 数组

```ts
interface SymbolRef {
  name: string                          // 标识符原文
  kind: 'function' | 'variable' | 'class'
  file: string                          // 与 context.files[].path 完全一致
  line: number                          // 1 基，文件内绝对行号
  endLine?: number                      // v1 永不输出；字段保留
}
```

- 仅当 `context` 出现时 `symbols` 才出现；`context.enabled=false` 时 `symbols=[]`。
- 最多 100 条。去重键 `file + '\0' + name`（保留首次出现的行）。
- 排序：`file` 字典升序 → `line` 升序 → `name` 字典升序。
- 提取规则见 §4.9。

### 3.3 `command` 对象

```ts
interface CommandInfo {
  name: string                          // 归一化后的命令名（无斜杠、小写）
  description: string                   // registry 描述，或本地化 fallback 文案
  source: 'registry' | 'fallback'
}
```

- 仅当 `normalizeCommandName(payload.commandName)` 非空时出现。
- `source='registry'`：`ctx.get('agents').get(sessionId)` 返回 Agent，且 `ctx.get('commands').list(agent)` 中存在 `name.toLowerCase() === 请求名` 的 descriptor，且 `description.trim()` 非空。
- 否则 `source='fallback'`，`description` 为：
  - `locale === 'zh'`：`'命令说明不可用'`
  - `locale === 'en'`：`'Command description unavailable'`
- `commands.list` 抛错、没有 Agent、`sessionId` 缺失，都只降级为 fallback，不产生 `context.error`。
- 名称以 descriptor 的 `name` 为准（保留大小写）；fallback 时用归一化后的请求名。

---

## 4. Host 实现规范（`index.js`）

### 4.1 导出与内部函数清单（名字固定，便于 review 与单测）

```js
// 纯函数 / 可单测
function estimateTokens(text)
function normalizeAwarenessRequest(raw)
function normalizeCommandName(raw)
function resolveWorkspace(ctx, sessionId, signal)          // async
function extractContextHints(text)
function contextFileScore(hint, relPath)
function countOccurrences(haystack, needle)
function extractSymbols(files, texts)                      // texts: Map<string,string>
function buildContextBlock(context, texts, locale)
function resolveCommand(ctx, sessionId, commandName, locale)
function collectContext(ctx, scope, prompt, budget, signal) // async，永不 throw；scope 可带 source

// 路由流程
async function handle(ctx, req, res)
async function rewrite(ctx, selection, text, locale, signal, contextBlock)
```

末尾新增测试出口（不影响 DSH 只读取 `inject` / `apply`）：

```js
export const __test__ = {
  estimateTokens,
  normalizeAwarenessRequest,
  normalizeCommandName,
  resolveWorkspace,
  extractContextHints,
  contextFileScore,
  countOccurrences,
  extractSymbols,
  buildContextBlock,
  resolveCommand,
  collectContext,
  CONTEXT_DEFAULTS,
  CONTEXT_LIMITS,
}
```

### 4.2 `resolveWorkspace(ctx, sessionId, signal)`

```ts
type ResolveOk = { ok: true, sessionId: string, workspaceRoot: string, source: 'live' | 'persisted' }
type ResolveFail = { ok: false, skipped: 'no-session' | 'no-workspace' }

async function resolveWorkspace(ctx, sessionId, signal): Promise<ResolveOk | ResolveFail>
```

精确逻辑：

```js
async function resolveWorkspace(ctx, sessionId, signal) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, skipped: 'no-session' }
  const id = sessionId.trim()
  let live
  try {
    const sessions = ctx.get('sessions')
    live = sessions && typeof sessions.get === 'function' ? sessions.get(id) : undefined
  } catch (err) {
    live = undefined
  }
  const liveCwd = live && live.header && typeof live.header.cwd === 'string' && live.header.cwd.trim()
    ? live.header.cwd
    : ''
  if (liveCwd) return { ok: true, sessionId: id, workspaceRoot: liveCwd, source: 'live' }

  let persistedCwd = ''
  try {
    const persistence = ctx.get('sessionPersistence')
    const snapshot = persistence && typeof persistence.stat === 'function'
      ? await persistence.stat(id, { signal })
      : undefined
    if (snapshot && snapshot.header && typeof snapshot.header.cwd === 'string' && snapshot.header.cwd.trim()) {
      persistedCwd = snapshot.header.cwd
    }
  } catch (err) {
    persistedCwd = ''
  }
  if (persistedCwd) return { ok: true, sessionId: id, workspaceRoot: persistedCwd, source: 'persisted' }
  return { ok: false, skipped: 'no-workspace' }
}
```

- 不读 `sessions.list()`，不读 `workspaceRegistry`，不读 `sandboxPolicy.workspaceRoot`。
- `signal.aborted` 时直接返回当前已解析结果；已解析到 cwd 仍可用。

### 4.3 `extractContextHints(text)`

返回 `Array<{ kind: 'path' | 'term', text: string, lower: string }>`，最多 6 条，顺序即搜索优先级。

```js
const HINT_STOPWORDS = new Set([
  'the','and','for','with','this','that','from','into','when','then','than','have','has','are','was','were',
  'will','would','should','could','please','help','make','sure','code','file','files','function','error','bug',
  'fix','use','using','need','want','issue','problem','test','change','update','add','remove','about','your',
  'you','our','their','there','here','what','why','how','not','but','all','any','can','may','just','like',
  'get','set','new','old','good','bad','more','less','only','also','very','some','such','each','other',
  'which','where','while','after','before','between','over','under','again','still','same','different',
  '帮我','一下','代码','这个','那个','文件','函数','怎么','可以','需要','使用','问题','修复','优化','修改',
  '增加','删除','看看','这段','下面','上面','然后','就是','还是','已经','没有','一个','我们','你们','他们',
  '什么','为什么','如何','这里','那里','现在','之前','之后','因为','所以','但是','如果','或者','以及','并且',
])
```

1. **路径提示**：用 `/[A-Za-z0-9_.@/\\-]+\.[A-Za-z0-9]{1,8}/g` 抽取；取最后一个 `.` 后的扩展名（小写）必须在 `CONTEXT_EXTENSIONS` 内；长度 3..240；拒绝以 `/` 开头或以盘符开头的绝对路径；`normalizeRelPath` 后去重。最多 6 条，先到先得。
2. **术语提示**：
   - ASCII 标识符：`/[A-Za-z_$][A-Za-z0-9_$]{2,}/g`；
   - 中文串：`/[\u3400-\u9FFF]{2,8}/g`；
   - 全部 `toLowerCase()`，去重，排除 `HINT_STOPWORDS`、纯数字、长度 < 3 的项；
   - 按「出现次数降序 → 长度降序 → 字典升序」排序，补足到总数 6 条。
3. 没有提示词 → 返回 `[]`；调用方据此得到「无匹配文件」状态（不写 `skipped`）。

### 4.4 候选发现（`workspaceFiles.search` / `workspaceFiles.list`）

`collectContext` 的入参 `scope` 可以带 `source`，但调用 `workspaceFiles` 时必须构造纯对象 `const wfScope = { sessionId: scope.sessionId, workspaceRoot: scope.workspaceRoot }`，不得把 `source` 等额外字段传给服务。`ctx.get('workspaceFiles')` 缺失 → `collectContext` 返回 `read-failed` 降级（v1 不做 `fs` 读降级，避免绕过围栏）。

对每条 hint 调：

```js
await workspaceFiles.search(wfScope, {
  query: hint.text,
  excludedPaths: [],
  includeHidden: false,
  respectGitignore: true,
}, signal)
```

返回值形状：`{ matches: Array<{ path: string, type: string }>, truncated: boolean, incomplete: boolean }`。

- 只保留 `type === 'file'` 的 `match.path`；`normalizeRelPath` 后去重；
- 客户端侧过滤（不依赖服务端）：
  - 命中 `CONTEXT_EXCLUDED_PREFIXES` 任意前缀 → 丢弃；
  - 扩展名不在 `CONTEXT_EXTENSIONS` → 丢弃；
  - basename 以 `.min.js` / `.min.css` 结尾 → 丢弃；
  - 含 `..` 段、以 `/` 开头 → 不直接丢弃，保留为候选但不读取；交给 §4.5 预围栏拒绝并计入 `skippedFiles`。
- 路径提示（`kind === 'path'`）本身直接作为候选加入（其路径分固定按 §4.6 的 150 分支计算），不依赖 `search` 是否返回；仍要经过扩展名/排除规则与预围栏。
- 搜索调用失败：计数 `searchFailures += 1`，继续其它 hint；全部 hint 都失败且没有任何候选 → `search-failed`。
- `search` 不存在时：用 `workspaceFiles.list(wfScope, '.', signal)` 兜底一次：
  - 只取 `entries[].type === 'file'`，`path = entry.name`；
  - 同样应用扩展名/排除规则；
  - `listing.truncated === true` → 最终 `truncated=true`；
  - `list` 也失败 → `search-failed`。
- 没有候选 → 返回「无匹配文件」状态（`enabled=false`、无 `skipped`、无 `error`、`files=[]`、`truncated=false`）。

### 4.5 预围栏（读取前）

```js
async function fence(ctx, workspaceRoot, relPath) {
  const fs = ctx.get('fs')
  if (!fs || typeof fs.resolve !== 'function' || typeof fs.contains !== 'function') return null
  const root = await fs.resolve(workspaceRoot)
  const target = await fs.resolve(relPath, { cwd: workspaceRoot })
  return fs.contains(root, target) ? target : undefined
}
```

- 返回 `null`：`fs` 不可用，无法安全围栏 → 整个采集降级为 `read-failed` / `awareness_failed`（`skippedFiles` 加上候选数），不做任何读取。
- 返回 `undefined`：越界 → 跳过该候选，`skippedFiles += 1`。
- 返回 `FsTarget`：继续读取；读取后再用 `page.absolutePath` 复核：

```js
const targetAfter = await fs.resolve(page.absolutePath)
if (!fs.contains(root, targetAfter)) { skippedFiles += 1; continue }
```

- Windows 大小写、8.3 短名、符号链接一律交给 `fs.resolve` + `fs.contains`，禁止自己写 `startsWith`。

### 4.6 读取、评分与排序

对每个候选：

```js
const page = await workspaceFiles.read(wfScope, relPath, {
  offset: 1,
  limit: budget.maxLinesPerFile,
}, signal)
```

`page` 形状：`{ absolutePath, version, bytes?, offset, text, lines, eof }`。

- `page.lines === 0` 或 `page.text` 非字符串 → 跳过（不计 `skippedFiles`；非字符串按读取异常处理，见下表）。
- `startLine = Number.isFinite(page.offset) ? page.offset : 1`。
- `tokens = estimateTokens(page.text)`。
- 内容命中分：对每条 hint 统计 `countOccurrences(page.text.toLowerCase(), hint.lower)`，单条最多计 20 次；`contentScore = Math.min(40, totalHits * 2)`。
- 路径分 `contextFileScore(hint, relPath)`：

| 条件（按顺序短路） | 分值 |
|---|---|
| `hint.kind === 'path'` 且 `relPath === hint.text` 或 `relPath.endsWith('/' + hint.text)` 或 `relPath.endsWith(hint.text)` | 150 |
| basename 去扩展名后 === `hint.lower` | 100 |
| basename 去扩展名后包含 `hint.lower` | 60 |
| 整个 `relPath.toLowerCase()` 包含 `hint.lower` | 25 |
| 其它（被 search 命中但路径不含 hint） | 5 |

- 一条候选的路径分 = 所有 hint 的 `contextFileScore` 之和。
- 预读候选：按路径分降序、path 升序取前 `min(CONTEXT_MAX_READ_CANDIDATES, budget.maxFiles * 2)` 个。
- 读取后最终 `score = 路径分 + contentScore`；按 `score` 降序、`path` 升序重排。

读取异常处理：

| 异常 code | 处理 |
|---|---|
| `workspace-file/not-text` / `workspace-file/not-regular-file` / `workspace-file/too-large` / `FS_NOT_TEXT` / `FS_TOO_LARGE` | `skippedFiles += 1`，继续下一个 |
| `workspace-file/outside-workspace` | `skippedFiles += 1`，继续 |
| 其它异常 | `skippedFiles += 1`，`readFailures += 1`，继续 |
| `signal.aborted` | 立即停止；按「已读到的文件」返回；若一个都没有 → `read-failed` |

- 只有「读取抛异常」（上表“其它异常”）才增加 `readFailures`；`not-text` / `too-large` / `outside-workspace` 只增加 `skippedFiles`。因此若所有候选都只是二进制/过大而被跳过，最终是「无匹配文件 + 跳过 N 个」而不是 `read-failed`。

### 4.7 预算执行（唯一循环）

按最终 `score` 降序遍历：

```js
const files = []
const texts = new Map()
let totalTokens = 0
let truncated = false

for (const candidate of ranked) {
  if (files.length >= budget.maxFiles) { truncated = true; break }
  if (totalTokens + candidate.tokens > budget.maxTokens) { truncated = true; break }
  if (candidate.eof === false) truncated = true
  files.push(candidate.file)
  texts.set(candidate.file.path, candidate.text)
  totalTokens += candidate.tokens
}
```

- `maxLinesPerFile` 由 `read` 的 `limit` 强制；`page.eof === false` 表示该文件被行数上限截断 → `truncated=true`，但文件仍纳入。
- `page.lines === 0`（空文件或无可读行）→ 视为候选不可用，直接 `continue`，不计 `readFailures`、不计 `skippedFiles`。
- `maxFiles` 触顶或 `maxTokens` 装不下下一个文件 → 停止，`truncated=true`。
- 预算拒绝的文件**不计入** `skippedFiles`。
- 若 `files.length === 0` 且原因是 token 预算装不下第一个文件（第一个候选 `tokens > maxTokens`）→ `skipped='budget-exhausted'`、`truncated=true`、`enabled=false`。
- `totalFiles = files.length`；`totalLines = sum(lines)`；`totalTokens = sum(tokens)`（不要用拼接后的整块文本重新估算）。

### 4.8 `truncated` 判定汇总

只有以下情况置 `true`：

1. `files.length` 达到 `budget.maxFiles` 且还有候选未处理；
2. `totalTokens + next.tokens > budget.maxTokens`；
3. 任一已纳入文件 `page.eof === false`；
4. 使用 `workspaceFiles.list` 兜底且 `listing.truncated === true`。

`search` 的 `truncated` / `incomplete` 不置 `context.truncated`（它表示发现阶段被截断，不代表纳入结果被预算截断）；但会在 `context.error` 的 message 中记录（如果同时有搜索异常）。

### 4.9 `extractSymbols(files, texts)`

逐文件、逐行扫描；每行按下列顺序命中第一条即停止：

```js
const SYMBOL_RULES = [
  { kind: 'class',    re: /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'function', re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
  { kind: 'function', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/ },
  { kind: 'function', re: /^\s*(?:static\s+)?(?:async\s+)?\*?\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/ },
  { kind: 'variable', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/ },
]
```

- `line = file.startLine + localLineIndex`（localLineIndex 从 0 开始）。
- 排除名字：`if, for, while, switch, catch, return, function, const, let, var, new, typeof, await, async, class, else`。
- 去重键 `file + '\0' + name`，保留首次（行号最小）。
- 排序：`file` 升序 → `line` 升序 → `name` 升序；截断到 `CONTEXT_MAX_SYMBOLS`。
- `endLine` 不输出。
- `context.enabled === false` → `symbols = []`。

### 4.10 `buildContextBlock(context, texts, locale)`

```js
const header = locale === 'en'
  ? 'Read-only context from the current workspace. Use it only to resolve references in the draft; do not modify these files and do not answer or repeat this content.'
  : '以下是当前工作区的只读上下文，仅用于理解草稿中的指代；不要修改这些文件，也不要回答或复述这些内容。'

const body = context.files.map((file) => {
  const text = String(texts.get(file.path) || '').replace(/\n$/, '')
  const path = file.path.replace(/"/g, '&quot;')
  return '<file path="' + path + '" lines="' + file.startLine + '-' + file.endLine + '">\n' + text + '\n</file>'
}).join('\n\n')

return '<workspace-context>\n' + header + '\n\n' + body + '\n</workspace-context>'
```

- `context.enabled === false` 时调用方不生成块，`contextBlock = ''`。
- 文件内容只进入模型请求，**不进入** HTTP 响应；响应只给路径、行数、token 与符号。

### 4.11 `rewrite` 的上下文注入

`rewrite` 签名扩展为：

```js
async function rewrite(ctx, selection, text, locale, signal, contextBlock)
```

用户消息文本：

```js
const userText = contextBlock
  ? contextBlock + '\n\n<draft>\n' + text + '\n</draft>'
  : text
```

- `contextBlock` 为空字符串时，`userText === text`（保证旧行为逐字节一致）。
- system prompt（`SYSTEM[locale]`）不变；`buildContextBlock` 的 header 已包含「不要回答/复述」约束。

### 4.12 `handle` 流程（顺序固定）

1. 方法 / Origin 检查（不变）。
2. 读 body + JSON 解析（不变）。
3. `text` 校验（不变）。
4. `resolveSelection`（不变）。
5. `const locale = localeOf(payload.locale)`。
6. `const awareness = normalizeAwarenessRequest(payload.awareness)`。
7. `const command = resolveCommand(ctx, sessionId, payload.commandName, locale)`（`sessionId` 先按 §2.1 归一化）。
8. 创建外层 `controller`（模型取消/超时）与 `CALL_TIMEOUT_MS` 计时器；同时声明 `let context, symbols = [], texts = new Map()`。
9. 若 `awareness.enabled`：
   - 建独立 `awarenessCtrl`，`setTimeout(() => awarenessCtrl.abort(), CONTEXT_TIMEOUT_MS)`；外层 `controller.signal` abort 时联动 abort `awarenessCtrl`。
   - `const resolved = await resolveWorkspace(ctx, sessionId, awarenessCtrl.signal)`。
   - 成功 → `const collected = await collectContext(ctx, { sessionId, workspaceRoot, source }, text, awareness, awarenessCtrl.signal)`；`collectContext` 契约上不 throw，但 handler 用 try/catch 兜底成 `read-failed`。
   - 失败 → 构造完整 `context`：
     ```js
     context = {
       enabled: false,
       skipped: resolved.skipped,
       error: {
         code: 'awareness_denied',
         message: resolved.skipped === 'no-session' ? 'sessionId required' : 'session workspace not found',
       },
       sessionId: resolved.skipped === 'no-session' ? null : sessionId,
       workspaceRoot: null,
       source: 'none',
       skippedFiles: 0,
       truncated: false,
       files: [],
       totalFiles: 0,
       totalLines: 0,
       totalTokens: 0,
       budget: awareness,
     }
     symbols = []
     texts = new Map()
     ```
   - `clearTimeout(awarenessTimer)`；解除外层联动。
10. `const contextBlock = context && context.enabled ? buildContextBlock(context, texts, locale) : ''`。
11. `const raw = await rewrite(ctx, selection, text, locale, controller.signal, contextBlock)`。
12. `send(res, 200, { text: output, notes: [], ...(context ? { context, symbols } : {}), ...(command ? { command } : {}) })`。
13. 现有 catch/finally 保持：499 / 502 等错误映射不变；清理两个计时器与监听。

- `collectContext` 内部对 abort 的处理：搜索阶段 abort → `search-failed`；读取阶段 abort → `read-failed`；已有文件则按部分结果返回（`enabled=true`、`error.awareness_failed`）。
- 任何情况下都不得因为感知问题返回 4xx/5xx。

### 4.13 `collectContext` 返回类型

```ts
interface CollectedContext {
  context: ContextResult
  symbols: SymbolRef[]
  texts: Map<string, string>   // path -> page.text，仅 Host 内部使用
}
```

- `texts` 不序列化，不写日志，不返回 Client。
- `collectContext` 必须在任何分支都返回完整 `context`（非可选字段齐全）。
- `collectContext` 内部第一件事：`const wfScope = { sessionId: scope.sessionId, workspaceRoot: scope.workspaceRoot }`；之后所有 `workspaceFiles.*` 调用只用 `wfScope`。
- 局部状态固定为 `let searchFailures = 0, readFailures = 0, skippedFiles = 0, truncated = false`。最终 `skipped` 的判定顺序（仅当 `files.length === 0` 时）：
  1. `readFailures > 0` → `'read-failed'`（已有候选但均读取失败）；
  2. 否则 `searchFailures > 0` → `'search-failed'`（没有候选且搜索/列表失败）；
  3. 否则预算装不下第一个文件 → `'budget-exhausted'`；
  4. 否则省略 `skipped`（无提示词 / 无候选 / 全是空文件）。
- `files.length > 0` 且 `searchFailures + readFailures > 0` → `error={code:'awareness_failed', message:'partial context'}`；`files.length > 0` 时绝不写 `skipped`。

---

## 5. C) 设置项（`client.js`）

### 5.1 默认值与白名单

```js
const DEFAULT_SETTINGS = {
  fontSize: 'follow',
  language: 'auto',
  mode: 'auto',
  timeoutSec: 20,
  debug: false,
  awareness: 'off',
  contextTokens: 800,
  contextLines: 80,
  contextFiles: 5,
}

const AWARENESS_MODES = new Set(['off', 'on'])
const CONTEXT_TOKENS = new Set([400, 800, 1200])
const CONTEXT_LINES = new Set([40, 80, 160])
const CONTEXT_FILES = new Set([3, 5, 8])
```

`SETTINGS_KEY` 保持 `'prompt-enhance:settings'`，**不新增、不改名**。

### 5.2 `normalizeSettings` 精确规则

```js
function normalizeSettings(raw) {
  const next = { ...DEFAULT_SETTINGS }
  if (!raw || typeof raw !== 'object') return next
  if (FONT_SIZES.has(raw.fontSize)) next.fontSize = raw.fontSize
  if (LANGUAGE_MODES.has(raw.language)) next.language = raw.language
  if (ENHANCE_MODES.has(raw.mode)) next.mode = raw.mode
  if (TIMEOUT_SECONDS.has(Number(raw.timeoutSec))) next.timeoutSec = Number(raw.timeoutSec)
  if (typeof raw.debug === 'boolean') next.debug = raw.debug
  if (AWARENESS_MODES.has(raw.awareness)) next.awareness = raw.awareness
  if (CONTEXT_TOKENS.has(Number(raw.contextTokens))) next.contextTokens = Number(raw.contextTokens)
  if (CONTEXT_LINES.has(Number(raw.contextLines))) next.contextLines = Number(raw.contextLines)
  if (CONTEXT_FILES.has(Number(raw.contextFiles))) next.contextFiles = Number(raw.contextFiles)
  return next
}
```

- 非法值（`'yes'`、`500`、`null`、字符串数字 `"800"` 等）一律回落默认值。
- `Number(raw.contextX)` 允许旧数据里是数字字符串；但集合校验保证只接受三档。
- `readSettings` / `persistSettings` / `updateSettings` / `resetSettings` 结构不变；`updateSettings({ awareness: 'on' })` 必须持久化。
- 旧 localStorage 数据（没有新键）读入后自动补齐 `awareness:'off'` 与三个默认档位。

### 5.3 设置页 UI 结构

在 `SettingsView` 中，`settings.detail` 区块之后、`reset` 行之前插入：

1. `h('div', { className: 'pe-section' }, t('settings.context.title'))`
2. `SettingRow`：
   - `label: t('settings.context.enabledLabel')`
   - `hint: t('settings.context.enabledHint')`
   - `control: h('input', { type: 'checkbox', className: 'pe-check', checked: conf.awareness === 'on', onChange: (e) => updateSettings({ awareness: e.target.checked ? 'on' : 'off' }) })`
3. 仅当 `conf.awareness === 'on'`，依次渲染三行 `SettingRow` + `SettingsSeg`：
   - `settings.context.filesLabel`，options `CONTEXT_FILE_OPTIONS` = `[{value:3,labelKey:'settings.context.files3'},{value:5,...files5},{value:8,...files8}]`
   - `settings.context.linesLabel`，options `CONTEXT_LINE_OPTIONS` = `40/80/160`
   - `settings.context.tokensLabel`，options `CONTEXT_TOKEN_OPTIONS` = `400/800/1200`
   - 分别 `updateSettings({ contextFiles: value })` / `contextLines` / `contextTokens`。
4. 常量名固定：`CONTEXT_FILE_OPTIONS`、`CONTEXT_LINE_OPTIONS`、`CONTEXT_TOKEN_OPTIONS`。

`settings.resetHint` 文案改为同时提到工作区上下文（见 §6）。

### 5.4 设置到请求的映射

在 `EnhancePanel` 内构造（只构造一次，传给 `enhance`）：

```js
const awareness = {
  enabled: conf.awareness === 'on',
  maxFiles: conf.contextFiles,
  maxLinesPerFile: conf.contextLines,
  maxTokens: conf.contextTokens,
}
```

- 即使 `enabled=false` 也把这个对象放进请求；Host 会忽略并**不返回** `context`。
- `sessionId` 来自 slot prop，原样传递；`typeof sessionId !== 'string'` 时不要伪造空字符串，省略该字段（Host 降级 `no-session`）。
- `commandName` 来自当前快照的 `view.commandName`；为空则省略。

---

## 6. D) 文案键（zh / en 成对，扁平点分 key）

所有 key 必须同时加入 `ZH_NESTED` 与 `EN_NESTED`；按点号嵌套写入（例如 `settings.context.title` 写成 `settings: { context: { title: ... } }`），`flattenDict` 后不得有对象值。不得复用不存在的 key。

> 下表反引号只是 Markdown 标记，**不是文案内容**；实现时字符串里不要带反引号。

### 6.1 `settings.context.*`

| key | zh | en |
|---|---|---|
| `settings.context.title` | 工作区上下文 | Workspace context |
| `settings.context.enabledLabel` | 读取工作区上下文 | Read workspace context |
| `settings.context.enabledHint` | 只读当前会话工作区的文件（不写入、不改动）；读取清单会随结果展示，便于审计。 | Read-only: reads files from the current session's workspace (nothing is written or modified); the read list is shown with the result for auditing. |
| `settings.context.filesLabel` | 最多文件数 | Max files |
| `settings.context.files3` | 3 个文件 | 3 files |
| `settings.context.files5` | 5 个文件 | 5 files |
| `settings.context.files8` | 8 个文件 | 8 files |
| `settings.context.linesLabel` | 每文件行数 | Lines per file |
| `settings.context.lines40` | 40 行 | 40 lines |
| `settings.context.lines80` | 80 行 | 80 lines |
| `settings.context.lines160` | 160 行 | 160 lines |
| `settings.context.tokensLabel` | 总 token 上限 | Total token budget |
| `settings.context.tokens400` | 400 tokens | 400 tokens |
| `settings.context.tokens800` | 800 tokens | 800 tokens |
| `settings.context.tokens1200` | 1200 tokens | 1200 tokens |

`settings.resetHint` 替换为：

| key | zh | en |
|---|---|---|
| `settings.resetHint` | 字号、语言、增强方式、超时、调试开关与工作区上下文参数一起复位。 | Resets font size, language, enhancement mode, timeout, diagnostics, and workspace-context settings. |

### 6.2 `panel.context.*`

| key | zh | en |
|---|---|---|
| `panel.context.title` | 读取的工作区上下文 | Workspace context |
| `panel.context.file` | `{path} · {lines} 行 · {tokens} tokens` | `{path} · {lines} lines · {tokens} tokens` |
| `panel.context.total` | `共 {files} 个文件 · {lines} 行 · {tokens} tokens` | `{files} files · {lines} lines · {tokens} tokens` |
| `panel.context.workspace` | `工作区：{root}` | `Workspace: {root}` |
| `panel.context.source.live` | 当前会话 | Live session |
| `panel.context.source.persisted` | 历史会话 | Stored session |
| `panel.context.truncated` | 已达上限，清单为部分结果 | Limit reached; the list is partial |
| `panel.context.skippedFiles` | `跳过 {count} 个文件（越界、非文本或过大）` | `{count} file(s) skipped (outside workspace, binary, or too large)` |
| `panel.context.empty` | 草稿中没有可匹配的文件 | No files matched the draft |
| `panel.context.skip.noSession` | 未找到会话，未读取上下文 | No session found; context was not read |
| `panel.context.skip.noWorkspace` | 会话没有工作区，未读取上下文 | The session has no workspace; context was not read |
| `panel.context.skip.searchFailed` | 文件搜索失败，未读取上下文 | File search failed; context was not read |
| `panel.context.skip.readFailed` | 文件读取失败，未读取上下文 | File read failed; context was not read |
| `panel.context.skip.budgetExhausted` | 上下文预算不足，未纳入文件 | Context budget too small; no files included |
| `panel.context.error.awarenessDenied` | 上下文访问被拒绝，已按无上下文继续 | Context access was denied; continuing without context |
| `panel.context.error.awarenessFailed` | 上下文读取异常，已按无上下文继续 | Context reading failed; continuing without context |

### 6.3 `panel.diff.*`（新增项；`original` / `enhanced` 已有，不改）

| key | zh | en |
|---|---|---|
| `panel.diff.legend` | 差异图例 | Diff legend |
| `panel.diff.legend.add` | 新增 | Added |
| `panel.diff.legend.del` | 删除 | Removed |
| `panel.diff.legend.equal` | 未变 | Unchanged |

### 6.4 `panel.hover.*`

| key | zh | en |
|---|---|---|
| `panel.hover.position` | `≈ {file}:{line}（附近 ±3 行）` | `≈ {file}:{line} (±3 lines)` |

### 6.5 `panel.command.*`

| key | zh | en |
|---|---|---|
| `panel.command.label` | 命令 | Command |

> `panel.command.note` 已存在，保持不变；命令描述行追加在它附近，不替换。

---

## 7. E) 语义 diff 规格（`client.js`）

### 7.1 对外纯函数

```js
function computeSemanticDiff(before, after) // -> { mode: 'token'|'line', hunks: DiffHunk[] }
```

```ts
interface DiffHunk {
  type: 'equal' | 'add' | 'del'
  text: string
  chinese?: true       // 仅当 text 含 CJK 时出现；不含时省略该字段
}
```

不引入第三方 diff 库；纯手写 LCS。

### 7.2 token 化（`mode='token'`）

按 Unicode code point 扫描（`Array.from(text)`），分类：

1. **空白**：`/\s/` 连续的空白合并为一个 token；token 文本保留原始空白串。
2. **CJK**：`/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/` 的每个字符各自一个 token（无中文分词器，逐字是唯一确定的行为）。
3. **标识符**：`/[A-Za-z0-9_$]/` 连续字符合并为一个 token。
4. **标点/其它**：其余每个字符一个 token。

token 形状内部为 `{ kind: 'space'|'cjk'|'ident'|'punct', text: string }`；LCS 比较只看 `text`。

### 7.3 LCS 与 hunk 合并

1. 标准 DP：`dp[i][j]` = `a[i..]` 与 `b[j..]` 的 LCS 长度。
2. 回溯规则：
   - `a[i].text === b[j].text` → `equal`，`i++`、`j++`；
   - 否则若 `dp[i+1][j] >= dp[i][j+1]` → `del`，`i++`；
   - 否则 → `add`，`j++`。
   - **平局优先 `del`**，保证结果确定。
3. 连续同类型 hunk 合并。
4. hunk 文本拼接后做空白折叠：
   - `/[ \t]+/g` → `' '`；
   - `/\n{2,}/g` → `'\n'`；
   - 折叠后为空字符串的 hunk 丢弃。
5. `chinese`：`text` 命中 CJK 正则时设为 `true`，否则省略。

### 7.4 降级为行级

- 若 `beforeTokens.length > 400` 或 `afterTokens.length > 400` → `mode='line'`。
- 行 token：`String(text).split('\n')`，每个元素一个 token（空行也保留）。
- 仍走同一 LCS + hunk 合并；`mode='line'` 时不执行空白折叠（保留原行内容）；`chinese` 规则相同。
- 两个空字符串 → `{ mode: 'token', hunks: [] }`。

### 7.5 渲染

`SemanticDiff` 组件：

- props：`{ before: string, after: string, symbols: SymbolRef[], labelOf: (symbol) => string }`
- 先 `const { hunks } = computeSemanticDiff(before, after)`；
- 创建 `const seen = new Set()`，整块只创建一次，传给每个 hunk 的 `SymbolText`（保证「同一 symbol 只保留首个 title」跨 hunk 生效）；
- 返回 `h('span', { className: 'pe-diff' }, hunks.map((hunk, i) => ...))`：
  - `equal` / `add`：`h('span', { key: 'hunk-' + i, className: 'pe-diff-hunk pe-diff-' + hunk.type + (hunk.chinese ? ' pe-diff-cjk' : '') }, h(SymbolText, { text: hunk.text, symbols, seen, labelOf }))`
  - `del`：同样 className，但子节点是纯文本 `hunk.text`（删除内容不参与悬浮匹配）。
- hunk 全部 `display: inline`，不换块；容器保留 `white-space: pre-wrap; overflow-wrap: anywhere`。
- `add` 背景高亮、`del` 删除线（CSS 见 §9.4）；`equal` 无额外样式。
- `Diff` 组件保留并改造为：

```js
function Diff({ t, before, after, symbols }) {
  const labelOf = (symbol) => positionLabel(t, symbol)
  return h('div', null,
    h('div', { className: 'pe-diff-label' }, t('panel.diff.original')),
    h('div', { className: 'pe-block pe-block-original' }, before),
    h('div', { className: 'pe-diff-label', style: { marginTop: 8 } }, t('panel.diff.enhanced')),
    h('div', { className: 'pe-block pe-block-enhanced' }, h(SemanticDiff, { before, after, symbols, labelOf })),
    h(DiffLegend, { t }),
  )
}
```

- `Diff` 的 `before` 传 `snapRef.current.view.body`，`after` 传 `state.res.text`；命令前缀不参与 diff（面板已有 `panel.command.note` 说明）。
- 悬浮匹配按 hunk 进行；被 hunk 边界切断的 symbol 不包装（明确接受，不报错）。

---

## 8. F) 悬浮位置（`SymbolText`）

### 8.1 边界定义

```js
function isSymbolChar(ch) {
  return /^[A-Za-z0-9_$]$/.test(ch)
}
```

- 只有前后字符都**不是** `isSymbolChar` 时才算整词匹配；中文字符、标点、空白都自然成为边界。
- 因此 `把collectContext函数` 能匹配 `collectContext`（前 `把`、后 `函` 均非 symbol 字符）。
- 不使用 `\b`（它会把 CJK 当非词边界的行为与 JS 实现细节绑定），必须用上面的显式判断。

### 8.2 匹配算法

```js
function matchSymbols(text, symbols, seen) // -> Array<{ text: string, symbol: SymbolRef | null, first: boolean }>
```

1. 过滤 `symbols`：`name` 非空字符串、`kind ∈ {'function','variable','class'}`、`file` 字符串、`line` 正整数；按 `name` 去重（数组顺序首个胜出）。
2. 候选按 `name.length` 降序、`name` 字典升序排列（长名优先，避免 `foo` 抢在 `foobar` 前面）。
3. 从左到右扫描 `text`（UTF-16 index）：
   - 若当前位置前一个字符是 `isSymbolChar` → 不匹配，前进 1；
   - 依次尝试候选：`text.startsWith(name, i)` 且 `i + name.length` 位置的下一个字符不是 `isSymbolChar` → 命中；
   - 命中后：`first = !seen.has(name)`；`seen.add(name)`；产出 segment，`i += name.length`；
   - 未命中：并入当前普通文本 segment，`i += 1`。
4. 相邻普通字符合并成一个 segment；返回数组顺序与 text 一致。

### 8.3 `SymbolText` 渲染

- props：`{ text: string, symbols: SymbolRef[], seen: Set<string>, labelOf: (symbol) => string }`。
- 对每个 segment：
  - 普通文本：`segment.text`；
  - 命中：`h('span', { key: ..., className: 'pe-sym' + (segment.first ? '' : ' pe-sym-repeat'), title: segment.first ? label : undefined, 'aria-label': segment.first ? label : undefined, 'data-pe-symbol': segment.first ? segment.symbol.name : undefined }, segment.text)`。
- `label = labelOf(segment.symbol)`；`SymbolText` 不接收 `t`，不自己拼文案。`labelOf` 由 `SemanticDiff` 以闭包 `(symbol) => positionLabel(t, symbol)` 传入：

```js
function positionLabel(t, symbol) {
  return interpolate(t('panel.hover.position'), { file: symbol.file, line: symbol.line })
}

function interpolate(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (all, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : all)
}
```

- `title` 与 `aria-label` 文案完全一致：`≈ src/index.js:120（附近 ±3 行）` / `≈ src/index.js:120 (±3 lines)`。
- 同一 symbol 后续出现：**不加** `title`/`aria-label`/`data-pe-symbol`，只加 `pe-sym-repeat`（下划线样式）。
- 首个出现也不加下划线；重复出现加下划线（§9.4 CSS）。
- 所有 span 都是 `display: inline`，不插入额外空白，不改变文本内容；`textContent` 与原文逐字符一致。

### 8.4 写回不受影响（硬约束）

- `SymbolText` 只出现在 `Diff` / `SemanticDiff` 的预览树中。
- `applyNow` / `applyAnyway` / `undo` 仍然使用 `state.res.text` / `appliedRef.current.before` 字符串；不得从 DOM 取 `textContent`，不得对 `state.res.text` 做任何 span 化处理。
- 测试必须断言：`normalizeModelResult(...).text` 与 `state.res.text` 不包含 `pe-sym`、`<span` 等标记。

---

## 9. G) Client 集成与文件分工（`client.js`）

### 9.1 slot props 与数据流

1. `EnhanceTrigger(props)` 从 `props` 解构 `sessionId`（`conversation.input.left` 的 standard prop）；不新增 `inject`。
2. 读取 `const claimName = useInput((s) => (s.claim && s.claim.name) || '')`；`claimToken` 保留原逻辑。
3. `analyzeDraft({ draft, phase, claimToken, claimName, occurrences })`；返回值新增 `commandName`：
   - `kind === 'command'` 且 `normalizeCommandName(claimName)` 非空 → `commandName` 为该归一化名称；
   - 其它情况 → `commandName: null`；
   - 不得从 `claimToken` 推导。
4. `EnhanceTrigger` 把 `sessionId`、`claimName` 传给 `EnhancePopover`，再传给 `EnhancePanel`。
5. `EnhancePanel` 的 `snapRef` 增加字段：

```js
const snapRef = React.useRef({ text: draft, rev, view: draftView, sessionId })
```

    - 打开面板、`regenerate` 时都写入当前 `sessionId`；
    - `enhance({ ..., sessionId: snapRef.current.sessionId, awareness, commandName: snapRef.current.view.commandName })`。

6. `EnhancePanel` 用 `useSettings()` 的 `conf` 构造 §5.4 的 `awareness` 对象。
7. `Diff` 调用改为 `h(Diff, { t, before: snapRef.current.view.body, after: state.res.text, symbols: state.res.symbols || [] })`。
8. `ContextList` 放在 `Diff` 之后，条件：

```js
state.res && (state.res.context || state.res.command) && (state.kind === 'preview' || state.kind === 'conflict')
  ? h(ContextList, { t, context: state.res.context, command: state.res.command })
  : null
```

### 9.2 引擎层扩展

```js
async function enhance({ text, locale, mode, signal, selection, timeoutMs, onPartial, sessionId, awareness, commandName })
async function enhanceWithModel(text, locale, signal, selection, extras)
async function enhanceViaHttp(text, locale, signal, selection, extras)
async function postEnhance(endpoint, text, locale, signal, selection, extras)
async function runModel(text, locale, signal, selection, timeoutMs, extras)
function buildEnhanceBody(text, locale, selection, extras)
function normalizeModelResult(res)
```

- `extras = { sessionId, awareness, commandName }`；只在 model / auto 的模型调用里传递。
- `buildEnhanceBody` 精确输出：

```js
function buildEnhanceBody(text, locale, selection, extras) {
  const body = { text, locale }
  if (selection && selection.provider && selection.model) {
    body.provider = selection.provider
    body.model = selection.model
  }
  if (extras && typeof extras.sessionId === 'string' && extras.sessionId) body.sessionId = extras.sessionId
  if (extras && extras.awareness) {
    body.awareness = {
      enabled: extras.awareness.enabled === true,
      maxFiles: extras.awareness.maxFiles,
      maxLinesPerFile: extras.awareness.maxLinesPerFile,
      maxTokens: extras.awareness.maxTokens,
    }
  }
  if (extras && typeof extras.commandName === 'string' && extras.commandName) {
    body.commandName = extras.commandName
  }
  return body
}
```

- `postEnhance` 用 `JSON.stringify(buildEnhanceBody(...))` 作为 body；`enhanceWithModel` 的 remote/host.call 分支也传同一个 request 对象。
- `mode === 'rules'` 不构造、不发送感知字段（规则通道完全本地，不读文件）。
- `onPartial` 的首个规则结果不带 `context/symbols`；模型结果到达后由 `accept` 替换。

### 9.3 `normalizeModelResult` 扩展

```js
function normalizeModelResult(res) {
  const text = cleanModelText(res && res.text)
  if (!text) throw new EnhanceError('model')
  const notes = /* 现有逻辑不变 */
  const out = { text, notes }

  const c = res && res.context
  if (c && typeof c === 'object' && typeof c.enabled === 'boolean' && Array.isArray(c.files)
      && c.budget && typeof c.budget === 'object') {
    const files = c.files.filter((f) => f && typeof f.path === 'string'
      && Number.isFinite(f.startLine) && Number.isFinite(f.endLine)
      && Number.isFinite(f.lines) && Number.isFinite(f.tokens) && Number.isFinite(f.score))
      .map((f) => ({
        path: f.path,
        absolutePath: typeof f.absolutePath === 'string' ? f.absolutePath : '',
        startLine: f.startLine, endLine: f.endLine,
        lines: f.lines, tokens: f.tokens, score: f.score,
      }))
    out.context = {
      enabled: c.enabled,
      files,
      totalFiles: Number.isFinite(c.totalFiles) ? c.totalFiles : files.length,
      totalLines: Number.isFinite(c.totalLines) ? c.totalLines : files.reduce((n, f) => n + f.lines, 0),
      totalTokens: Number.isFinite(c.totalTokens) ? c.totalTokens : files.reduce((n, f) => n + f.tokens, 0),
      budget: {
        maxFiles: c.budget.maxFiles, maxLinesPerFile: c.budget.maxLinesPerFile, maxTokens: c.budget.maxTokens,
      },
      skippedFiles: Number.isFinite(c.skippedFiles) ? c.skippedFiles : 0,
      truncated: c.truncated === true,
      sessionId: typeof c.sessionId === 'string' ? c.sessionId : null,
      workspaceRoot: typeof c.workspaceRoot === 'string' ? c.workspaceRoot : null,
      source: c.source === 'live' || c.source === 'persisted' ? c.source : 'none',
    }
    if (typeof c.skipped === 'string') out.context.skipped = c.skipped
    if (c.error && typeof c.error.code === 'string') out.context.error = { code: c.error.code, message: String(c.error.message || '') }
  }

  if (Array.isArray(res && res.symbols)) {
    out.symbols = res.symbols.filter((s) => s && typeof s.name === 'string' && s.name
      && (s.kind === 'function' || s.kind === 'variable' || s.kind === 'class')
      && typeof s.file === 'string' && Number.isFinite(s.line) && s.line >= 1)
      .map((s) => ({ name: s.name, kind: s.kind, file: s.file, line: s.line }))
  }

  const cmd = res && res.command
  if (cmd && typeof cmd.name === 'string' && typeof cmd.description === 'string'
      && (cmd.source === 'registry' || cmd.source === 'fallback')) {
    out.command = { name: cmd.name, description: cmd.description, source: cmd.source }
  }
  return out
}
```

- 形状不合法 → 丢弃该字段，不抛错、不影响 `text`。
- `context` 合法但 `files` 过滤后为空：仍然保留 `context`（`enabled` 以 Host 字段为准；Client 展示降级/空状态）。
- `notes` 逻辑保持原样。

### 9.4 CSS（新增类名固定）

```css
.pe-context { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px;
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1); }
.pe-context-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  color: var(--dsw-alias-label-tertiary); font-size: calc(11px * var(--pe-scale)); line-height: 16px; font-weight: 500; }
.pe-context-workspace { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%;
  color: var(--dsw-alias-label-tertiary); font-size: calc(11px * var(--pe-scale)); }
.pe-context-list { display: flex; flex-direction: column; gap: 1px; }
.pe-context-row { color: var(--dsw-alias-label-secondary); font-size: calc(12px * var(--pe-scale));
  line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pe-context-total { color: var(--dsw-alias-label-tertiary); font-size: calc(11px * var(--pe-scale)); line-height: 16px; }
.pe-context-note { color: var(--dsw-alias-label-tertiary); font-size: calc(11px * var(--pe-scale)); line-height: 16px; }
.pe-context-note.pe-context-warn { color: var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-secondary)); }

.pe-command { display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  color: var(--dsw-alias-label-secondary); font-size: calc(12px * var(--pe-scale)); line-height: 18px; }
.pe-command-name { color: var(--dsw-alias-label-primary); font-weight: 500; }

.pe-diff { white-space: pre-wrap; overflow-wrap: anywhere; }
.pe-diff-hunk { display: inline; }
.pe-diff-add { background: var(--dsw-alias-interactive-bg-hover);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent);
  border-radius: 2px; }
.pe-diff-del { text-decoration: line-through; opacity: .65; }
.pe-diff-cjk { letter-spacing: 0; }
.pe-diff-legend { display: flex; align-items: center; gap: 8px; margin-top: 4px;
  color: var(--dsw-alias-label-tertiary); font-size: calc(11px * var(--pe-scale)); line-height: 16px; }
.pe-diff-legend-item { display: inline-flex; align-items: center; gap: 3px; }
.pe-diff-legend-swatch { display: inline-block; width: 8px; height: 8px; border-radius: 2px; }
.pe-diff-legend-swatch[data-kind='add'] { background: var(--dsw-alias-state-success-primary); opacity: .45; }
.pe-diff-legend-swatch[data-kind='del'] { background: var(--dsw-alias-label-tertiary); opacity: .45; }

.pe-sym { cursor: help; }
.pe-sym-repeat { text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 2px; }
```

- `pe-diff-add` 必须同时写 `background` 普通值与 `color-mix` 覆盖，保证旧主题变量缺失时仍有高亮。
- 不新增全局样式，不修改现有 `.pe-block-*` 规则。

### 9.5 组件清单（名字固定）

```js
function ContextList({ t, context, command })
function SemanticDiff({ before, after, symbols, labelOf })
function SymbolText({ text, symbols, seen, labelOf })
function DiffLegend({ t })
function positionLabel(t, symbol)
function interpolate(template, vars)
function computeSemanticDiff(before, after)
function matchSymbols(text, symbols, seen)
function buildEnhanceBody(text, locale, selection, extras)
function normalizeModelResult(res)
```

`SemanticDiff` 的 `labelOf` 由 `Diff` 传入：`(symbol) => positionLabel(t, symbol)`；`SymbolText` 不直接依赖 `t`。

### 9.6 `ContextList` 渲染规则

辅助函数：`interpolate(template, vars)`（§8.3）。所有路径/数字都通过模板替换，不得手写拼接。

1. `context` 与 `command` 都不存在 → 返回 `null`。
2. 容器 `h('div', { className: 'pe-context' }, ...)`。
3. 若 `command` 存在，第一行：

```js
h('div', { className: 'pe-command' },
  h('span', null, t('panel.command.label')),
  h('span', { className: 'pe-command-name' }, command.name),
  h('span', { className: 'pe-context-note' }, command.description))
```

4. 若 `context` 存在：
   - 标题行：`h('div', { className: 'pe-context-head' }, t('panel.context.title'), source 标签)`；
     - `source === 'live'` → `panel.context.source.live`；`persisted` → `panel.context.source.persisted`；`none` 不显示。
   - `workspaceRoot` 非空 → `h('div', { className: 'pe-context-workspace' }, interpolate(t('panel.context.workspace'), { root: context.workspaceRoot }))`。
   - `enabled && files.length > 0`：
     - `h('div', { className: 'pe-context-list' }, context.files.map((f) => h('div', { key: f.path, className: 'pe-context-row' }, interpolate(t('panel.context.file'), { path: f.path, lines: f.lines, tokens: f.tokens }))))`
     - 总计行：`interpolate(t('panel.context.total'), { files: context.totalFiles, lines: context.totalLines, tokens: context.totalTokens })`，className `pe-context-total`。
   - `truncated === true` → `h('div', { className: 'pe-context-note' }, t('panel.context.truncated'))`。
   - `skippedFiles > 0` → `h('div', { className: 'pe-context-note' }, interpolate(t('panel.context.skippedFiles'), { count: context.skippedFiles }))`。
   - `!enabled && !skipped && !error && files.length === 0` → `h('div', { className: 'pe-context-note' }, t('panel.context.empty'))`。
   - `skipped` 存在 → 映射 key：
     | skipped | key |
     |---|---|
     | `no-session` | `panel.context.skip.noSession` |
     | `no-workspace` | `panel.context.skip.noWorkspace` |
     | `search-failed` | `panel.context.skip.searchFailed` |
     | `read-failed` | `panel.context.skip.readFailed` |
     | `budget-exhausted` | `panel.context.skip.budgetExhausted` |
     渲染为 `pe-context-note`。
   - `error` 存在 → code 映射 `awareness_denied` → `panel.context.error.awarenessDenied`；`awareness_failed` → `panel.context.error.awarenessFailed`；追加 `pe-context-note pe-context-warn`。两行可同时出现（例如 `skipped=no-workspace` + `error=awareness_denied`）。

### 9.7 诊断行与 BUILD

- `BUILD` 常量改为 `'2026-12-06.1'`，便于确认真机加载的是新 Client。
- `debugInfo()` 不变；不把文件内容、绝对路径写入 `TRACE`。

---

## 10. 验收测试（两人都必须补）

### 10.1 Host（`test/host.mjs`）

新增 fake 服务时保持 `ctx.get(name)` 对未知 name 返回 `undefined`，旧测试必须继续通过。最少覆盖：

1. **旧请求兼容**：`json({ text: '帮我写个函数', locale: 'zh' })` → 模型收到的 `messages[0].content[0].text` 仍等于原文；响应无 `context/symbols`。
2. **live 会话**：`sessions.get(id)` 返回 `header.cwd` → `context.source='live'`、`workspaceRoot` 正确、`files.length>0`、`totalLines/totalTokens` 等于各文件求和。
3. **非 live**：`sessions.get` 返回 undefined、`sessionPersistence.stat` 返回 header → `source='persisted'`。
4. **no-session**：awareness 开启但不传 `sessionId` → 200、`context.enabled=false`、`skipped='no-session'`、`error.code='awareness_denied'`、`symbols=[]`。
5. **no-workspace**：会话存在但无 cwd、persistence 也无线索 → `skipped='no-workspace'`、`error.code='awareness_denied'`；断言没有调用 `sessions.list()`/`sandboxPolicy`。
6. **预围栏**：fake `workspaceFiles.search` 返回 `../outside.js`；fake `fs.contains` 返回 false → 不调用 `read`，`skippedFiles=1`。
7. **后围栏**：fake `read` 返回工作区外 `absolutePath` → 文件不进入 `context.files`，`skippedFiles` 增加。
8. **只读断言**：fake `fs` 记录调用，断言只出现 `resolve/contains`；fake `workspaceFiles` 只出现 `read/list/search`，绝不出现写方法。
9. **二进制/过大**：fake `read` 抛 `workspace-file/not-text` / `too-large` → 跳过并继续其它文件。
10. **预算**：`maxFiles:1` 且 3 个候选 → `files.length===1`、`truncated===true`；`maxTokens:1` → `skipped='budget-exhausted'`、`truncated===true`、`files=[]`。
11. **符号**：包含 `function collectContext(`、`const foo = () =>`、`class A` 的文本 → `symbols` 的 `kind/line/file` 正确，`line` 是文件绝对行号。
12. **命令 registry**：fake `agents.get` + `commands.list` → `command.source='registry'`、description 来自 descriptor。
13. **命令 fallback**：无 Agent / 无 commands / descriptor 不存在 → `source='fallback'`，zh/en description 分别为 `'命令说明不可用'` / `'Command description unavailable'`。
14. **上下文块**：awareness 有文件时，模型收到的 user 文本以 `<workspace-context>` 开头、含 `<file path="..." lines="1-...">` 和 `<draft>`；无文件时逐字节等于原文。
15. **失败不阻断**：fake `workspaceFiles.search` 抛错 → 200、模型仍被调用、`skipped='search-failed'`、`error.code='awareness_failed'`。

### 10.2 Client（`test/smoke.mjs`）

`__test__` 追加导出：`buildEnhanceBody`、`normalizeModelResult`、`computeSemanticDiff`、`matchSymbols`、`positionLabel`、`interpolate`。最少覆盖：

1. **设置**：`normalizeSettings({ awareness:'on', contextTokens:1200, contextLines:160, contextFiles:8 })` 全保留；非法 `'yes'/500/999` 回落到 `off/800/80/5`；旧数据 `{fontSize:'compact'}` 得到新默认值；`SETTINGS_KEY` 仍为 `prompt-enhance:settings`。
2. **请求体**：`buildEnhanceBody` 在无 extras 时只含 `{text,locale}`；有 extras 时含 `sessionId/awareness/commandName`；`selection` 只在与 provider+model 同时存在时写入。
3. **响应归一化**：带 `context/symbols/command` 的响应完整保留；非法 `context` 被丢弃但 `text` 仍返回；`symbols` 非法条目被过滤。
4. **语义 diff**：`before='const a = 1'`、`after='const b = 1'` → 有 `del`/`add` hunk；空白折叠；`chinese` 只在含 CJK 的 hunk 出现；>400 token 输入走 `mode='line'`；完全相同时只有一个 `equal` hunk。
5. **悬浮匹配**：`matchSymbols('把collectContext函数和 collectContext 再看一次', symbols, new Set())` → 两处命中；第一处 `first=true`、第二处 `false`；长名 `foobar` 优先于 `foo`；`collectContextExtra` 不被 `collectContext` 误命中（前后都是 symbol 字符）。
6. **位置文案**：`positionLabel` zh/en 分别得到 `≈ src/index.js:12（附近 ±3 行）` 与 `≈ src/index.js:12 (±3 lines)`。
7. **写回不受影响**：预览 `state.res.text` 不含 `pe-sym`/`<span`；`planWrite` 仍按原逻辑工作。
8. **命令名**：`analyzeDraft({ claimName:'goal', claimToken:'/目标 ', ... })` → `commandName='goal'`；只有 token 时 `commandName=null`，不得猜成 `目标`。

运行命令（必须都通过）：

```bash
node test/host.mjs
node test/smoke.mjs
# 或
node --test test/host.mjs test/smoke.mjs   # 仅当两人决定改成 node:test 时；默认仍用上面两条
```

> 说明：当前 `test/host.mjs` 与 `test/smoke.mjs` 是自定义断言 + 顶层 `await` 的脚本，直接 `node test/host.mjs` / `node test/smoke.mjs` 即可；不要引入测试框架依赖。

---

## 11. 明确不做（防止范围蔓延）

- 不做工作区写回、不做文件编辑、不做 patch 预览。
- 不做 `@文件` 引用注入；Client 只从 `claim.name` 取命令名，不从 `occurrences` 反推引用文件。
- 不做「最近会话」兜底、不做跨会话读取、不做 `sandboxPolicy.workspaceRoot` 猜测。
- 不做中文分词；CJK 按单字 token 处理。
- 不做 diff 交互（接受/拒绝单块）；diff 纯展示。
- 不新增依赖、不新增构建步骤、不新增 HTTP 路由（仍走 `/enhance`）。
- 不改 `locale/*.json`、`README`、`CHANGELOG`、`package.json`（由 captain / 集成者统一处理）。

---

## 12. 变更记录

- 2026-12-06 v1.0：基于 `docs/dev/context-facts.md` 与 captain 的 live Cordis Inspect 修正，冻结本契约。关键修正：
  1. `sessionId` 直接来自 `conversation.input.left` 的 slot standardProps；
  2. 会话解析只允许 live → persisted，失败即 `no-workspace`，禁止 `sessions.list()` / `sandboxPolicy` 兜底；
  3. `workspaceFiles` 读路径必须 `fs.contains` 双重围栏；
  4. 预算三层硬上限 + `estimateTokens = ceil(len/3.5)`；
  5. 命令描述只由 Host 提供，Client 不调 `remote.commands`；
  6. `context.skipped` 严格限定为 `no-session | no-workspace | search-failed | read-failed | budget-exhausted`。
