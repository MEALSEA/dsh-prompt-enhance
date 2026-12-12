/**
 * Improve prompt — Host 半（单个 ESM 文件、纯 JS、无构建、无第三方依赖）。
 *
 * 为什么需要这一半：
 *   Client 半拿不到 LLM —— 客户端 bundle 既没有可用的 Host Remote 命名空间（Remote 是
 *   装配时固定的），也拿不到 `ctx.llm`。所以"默认走 LLM"只能落在 Host：
 *   本文件在 Host Cordis 里注册**一个仅回环的同源 HTTP 路由**，
 *   Client 半用 `fetch('/api/prompt-enhance/enhance')` 调用，Host 内用 `ctx.llm.stream()` 完成改写。
 *
 * 边界：
 *  - 路由只做一件事：校验 → 取默认模型 → 流式改写 → 返回 `{ text }`；
 *  - 不注册服务、不占用会话状态、不写文件；模型选择跟随 `ctx.agentDefaultModel`；
 *  - 非 Web profile（没有 webServer 服务）时什么也不做，插件安静存在。
 */

/** 主路由 + 备用路由：`/api/*` 可能被 api-gateway 的前缀路由先接管，备用路由绕开它。 */
const ROUTE_PATHS = ['/api/prompt-enhance/enhance', '/x-prompt-enhance/enhance']
/** 模型清单路由（面板右上角的模型选择器用）。 */
const MODEL_PATHS = ['/api/prompt-enhance/models', '/x-prompt-enhance/models']
const MAX_MODELS = 60
const MAX_INPUT = 8000
const MAX_BODY_BYTES = 64 * 1024
const CALL_TIMEOUT_MS = 15000
const MAX_OUTPUT = 12000
/** 请求标记：provider 扩展按 purpose 区分一次性调用。 */
const PURPOSE = 'prompt-enhance'

// ---------------------------------------------------------------- 工作区感知常量
// 设计约束见 docs/dev/awareness-contract.md：只读、双重围栏、预算硬上限、失败不阻断改写。
// 所有文件访问只走 fs.resolve/contains 与 workspaceFiles.read/list/search，绝不做写操作。

const CONTEXT_DEFAULTS = Object.freeze({ maxFiles: 5, maxLinesPerFile: 80, maxTokens: 800 })
const CONTEXT_LIMITS = Object.freeze({ maxFiles: 8, maxLinesPerFile: 160, maxTokens: 1200 })
const CONTEXT_MAX_HINTS = 6
const CONTEXT_MAX_READ_CANDIDATES = 16
const CONTEXT_MAX_SYMBOLS = 100
/** 单文件裁剪下限：裁到这么多行仍放不进剩余预算，就跳过该文件换下一个候选。 */
const MIN_CONTEXT_LINES = 8
const CONTEXT_TIMEOUT_MS = 2500
const CONTEXT_ERROR_MAX = 200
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
/** 这些错误码只表示「该文件不可读」，不算读取通道失败。 */
const CONTEXT_SKIP_CODES = new Set([
  'workspace-file/not-text', 'workspace-file/not-regular-file', 'workspace-file/too-large',
  'workspace-file/outside-workspace', 'FS_NOT_TEXT', 'FS_TOO_LARGE',
])

/** 草稿关键词里要丢掉的虚词与泛词。 */
const HINT_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'when', 'then', 'than', 'have', 'has', 'are', 'was', 'were',
  'will', 'would', 'should', 'could', 'please', 'help', 'make', 'sure', 'code', 'file', 'files', 'function', 'error', 'bug',
  'fix', 'use', 'using', 'need', 'want', 'issue', 'problem', 'test', 'change', 'update', 'add', 'remove', 'about', 'your',
  'you', 'our', 'their', 'there', 'here', 'what', 'why', 'how', 'not', 'but', 'all', 'any', 'can', 'may', 'just', 'like',
  'get', 'set', 'new', 'old', 'good', 'bad', 'more', 'less', 'only', 'also', 'very', 'some', 'such', 'each', 'other',
  'which', 'where', 'while', 'after', 'before', 'between', 'over', 'under', 'again', 'still', 'same', 'different',
  '帮我', '一下', '代码', '这个', '那个', '文件', '函数', '怎么', '可以', '需要', '使用', '问题', '修复', '优化', '修改',
  '增加', '删除', '看看', '这段', '下面', '上面', '然后', '就是', '还是', '已经', '没有', '一个', '我们', '你们', '他们',
  '什么', '为什么', '如何', '这里', '那里', '现在', '之前', '之后', '因为', '所以', '但是', '如果', '或者', '以及', '并且',
])

/** 符号提取规则：每行命中第一条即停止。 */
const SYMBOL_RULES = [
  { kind: 'class', re: /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'function', re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
  { kind: 'function', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/ },
  { kind: 'function', re: /^\s*(?:static\s+)?(?:async\s+)?\*?\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/ },
  { kind: 'variable', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/ },
]
const SYMBOL_RESERVED = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'const', 'let', 'var',
  'new', 'typeof', 'await', 'async', 'class', 'else',
])

/**
 * 内置命令兜底文案：命令注册表不可用时，仍让模型与面板知道用户用的是哪条命令。
 * 未列出的命令沿用契约里的通用文案。
 */
const COMMAND_FALLBACKS = {
  goal: {
    zh: '目标模式：围绕一个可持续推进的长期目标工作，直到目标完成。',
    en: 'Goal mode: keep working toward a long-running objective until it is complete.',
  },
  plan: {
    zh: '计划模式：先给出分步计划，再按计划推进，不直接执行不可逆操作。',
    en: 'Plan mode: produce a step-by-step plan before acting, and avoid irreversible actions.',
  },
  'agent-teams': {
    zh: '多智能体协作：把任务拆分给团队成员并行推进，并汇总结果。',
    en: 'Agent teams: split the work across team members in parallel and merge the results.',
  },
  compact: {
    zh: '压缩上下文：把较早的对话折叠为摘要，为后续工作释放上下文空间。',
    en: 'Compact: fold earlier conversation into a summary to free context for later work.',
  },
  feedback: {
    zh: '反馈：记录用户对产品的问题或建议。',
    en: 'Feedback: record the user issue or suggestion about the product.',
  },
}
const COMMAND_FALLBACK_TEXT = {
  zh: '命令说明不可用',
  en: 'Command description unavailable',
}

const SYSTEM = {
  zh: [
    '把 <draft> 改写成一条更清晰、更可执行的请求。',
    '改写要求：1) 点明任务目标与交付物；2) 保留并显式化草稿里已有的约束；3) 删掉寒暄、口语与重复；',
    '4) 只在草稿本身有线索时，补充可验证的格式、长度或边界要求。',
    '输出约束：保持原语言与原意；不执行任务、不回答问题；不虚构路径、代码或数据；',
    '长度不超过原文 1.6 倍；只输出改写后的请求文本本身，不要说明你做了什么，不要给建议，不要引号或围栏。',
    '示例：草稿「帮我看看这段报错」→ 输出「请分析下面这段报错：指出根本原因与影响范围，给出修复步骤，并附上可直接替换的代码。」',
  ].join('\n'),
  en: [
    'Rewrite <draft> into a clearer, more actionable request.',
    'Do: 1) name the goal and deliverable; 2) keep and make explicit the constraints the draft already has;',
    '3) drop pleasantries, filler, and repetition; 4) add checkable format/length/edge-case requirements only when',
    'the draft itself carries those cues.',
    'Do not: execute the task, answer the question, invent paths/code/data, or exceed 1.6x the original length.',
    'Output only the rewritten request text itself - no explanation of what you did, no advice, no quotes, no fences.',
    'Example: draft "look at this error" -> "Analyze the error below: identify the root cause and blast radius, list fix steps, and include drop-in replacement code."',
  ].join('\n'),
}

/** @returns {'zh'|'en'} */
function localeOf(value) {
  return typeof value === 'string' && /^en/i.test(value) ? 'en' : 'zh'
}

/** 读取请求体，超过上限直接失败。 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { code: 'too_large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function send(res, status, payload) {
  if (res.headersSent) return
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function failureMessage(failure) {
  if (!failure) return 'model call failed'
  if (typeof failure === 'string') return failure
  if (typeof failure.message === 'string') return failure.message
  if (typeof failure.code === 'string') return failure.code
  return 'model call failed'
}

/** 只信任同源或本机回环的浏览器来源；无 Origin 的本地工具调用放行（服务器本身只绑回环）。 */
function trusted(ctx, req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  let own = null
  try {
    own = typeof ctx.webServer?.getOrigin === 'function' ? ctx.webServer.getOrigin() : null
  } catch {
    own = null
  }
  if (typeof own === 'string' && origin === own) return true
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)
}

/**
 * 宿主准入：优先交给 composition 的 `connection` 服务（Host/Origin 围栏 + 浏览器登录态），
 * 它同时挡掉 DNS rebinding 与跨站调用；拿不到该服务时才回退到本地的 Origin 检查。
 * @returns {number | undefined} 401 / 403 表示拒绝，undefined 表示放行。
 */
function admission(ctx, req) {
  const connection = ctx.get('connection')
  if (connection && typeof connection.requestRejection === 'function') {
    try {
      const rejection = connection.requestRejection(req)
      if (rejection !== undefined) return rejection
      return undefined
    } catch {
      return 403
    }
  }
  return trusted(ctx, req) ? undefined : 403
}

/** 把准入拒绝写回响应；两条路由共用。 */
function reject(res, code) {
  send(res, code, {
    code: code === 401 ? 'unauthorized' : 'forbidden',
    message: code === 401 ? 'unauthenticated caller' : 'untrusted origin'
  })
}

function defaultSelection(ctx) {
  const holder = ctx.get('agentDefaultModel')
  const selection = holder && typeof holder.currentSelection === 'function' ? holder.currentSelection() : null
  if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return null
  return selection
}

/**
 * 列出可选模型：provider 目录 + 每个 provider 的模型，供面板的模型选择器使用。
 * 取不到 `ctx.llm` 或目录接口时返回 `null`（Client 会退回"只用默认模型"）。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {Promise<Array<{ provider: string, model: string, name: string }> | null>}
 */
async function availableModels(ctx) {
  const llm = ctx.get('llm')
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return null
  let providers = []
  try {
    providers = llm.listProviders()
  } catch {
    return null
  }
  const list = []
  for (const provider of Array.isArray(providers) ? providers : []) {
    const providerId = provider !== null && typeof provider === 'object' && typeof provider.id === 'string' ? provider.id : null
    if (!providerId) continue
    let models = []
    try {
      models = await llm.listModels(providerId)
    } catch {
      models = []
    }
    for (const model of Array.isArray(models) ? models : []) {
      const modelId = model !== null && typeof model === 'object' && typeof model.id === 'string' ? model.id : null
      if (!modelId) continue
      const name = typeof model.name === 'string' && model.name ? model.name : modelId
      list.push({ provider: providerId, model: modelId, name })
      if (list.length >= MAX_MODELS) return list
    }
  }
  // 目录为空（没有可用 provider 或全部探测失败）时按"不可用"处理，让界面明确报出来。
  return list.length > 0 ? list : null
}

/**
 * 决定这次调用用哪个模型：请求里带了 `provider`/`model` 就用它（必须是目录里存在的组合），
 * 否则回落到 `agentDefaultModel` 的当前选择。
 * @returns {Promise<{ provider: string, model: string } | null>}
 */
async function resolveSelection(ctx, payload) {
  const provider = typeof payload?.provider === 'string' ? payload.provider : ''
  const model = typeof payload?.model === 'string' ? payload.model : ''
  if (!provider && !model) return defaultSelection(ctx)
  if (!provider || !model) throw Object.assign(new Error('bad model selection'), { code: 'bad_model' })
  const list = await availableModels(ctx)
  const known = Array.isArray(list) && list.some((item) => item.provider === provider && item.model === model)
  if (!known) throw Object.assign(new Error('unknown model ' + provider + '/' + model), { code: 'bad_model' })
  return { provider, model }
}

/**
 * 取该模型支持的最低思考档：改写提示词不需要深度推理，
 * 低档既快，也能避免思考把 maxTokens 预算吃光后一个字都不剩。
 * @param {unknown} model 已解析的模型元数据。
 * @returns {string|undefined}
 */
function leastEffort(model) {
  const info = model !== null && typeof model === 'object' ? model : null
  const reasoning = info !== null && info.reasoning !== null && typeof info.reasoning === 'object' ? info.reasoning : null
  const efforts = reasoning !== null && Array.isArray(reasoning.efforts) ? reasoning.efforts : []
  const first = efforts[0]
  return first !== null && typeof first === 'object' && typeof first.id === 'string' ? first.id : undefined
}

/**
 * 收集流里的文本：优先 text-delta；非流式适配器只在 block-end 给全文时按 index 兜底。
 * @returns {Promise<{ output: string, finish: string|null, kinds: Record<string, number> }>}
 */
async function collect(stream) {
  let output = ''
  let finish = null
  const byIndex = new Map()
  const kinds = {}
  for await (const chunk of stream) {
    kinds[chunk.type] = (kinds[chunk.type] || 0) + 1
    if (chunk.type === 'text-delta') {
      output += chunk.text
      continue
    }
    if (chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text' && typeof chunk.block.text === 'string' && chunk.block.text) {
      byIndex.set(chunk.index, chunk.block.text)
      continue
    }
    if (chunk.type === 'finish') {
      const reason = chunk.reason || {}
      finish = reason.kind || null
      if (reason.kind === 'aborted') throw Object.assign(new Error('aborted'), { code: 'aborted' })
      if (reason.kind === 'error') throw Object.assign(new Error(failureMessage(reason.failure)), { code: 'model' })
    }
  }
  if (!output && byIndex.size > 0) output = [...byIndex.values()].join('')
  return { output, finish, kinds }
}

/**
 * 调用模型并收集文本；错误与中止都抛出，交给上层转成 HTTP 状态。
 * 优先走 `prepareCall`（由运行时解析鉴权、默认值，并显式选最低思考档）；
 * 老运行时没有该方法时退回裸 `stream`。预算被思考吃光（finish=max-tokens）时翻倍重试一次。
 */
async function rewrite(ctx, selection, text, locale, signal, contextBlock, commandNote) {
  const llm = ctx.get('llm')
  if (!llm) throw Object.assign(new Error('llm service unavailable'), { code: 'no_llm' })

  // 命令语义追加在 system 末尾；只读上下文作为独立块放在草稿之前，草稿正文保持原样。
  const system = commandNote ? SYSTEM[locale] + '\n\n' + commandNote : SYSTEM[locale]
  const userText = contextBlock
    ? contextBlock + '\n\n<draft>\n' + text + '\n</draft>'
    : text
  const messages = [{ role: 'user', content: [{ type: 'text', text: userText }] }]
  let maxTokens = Math.min(4096, Math.max(512, Math.ceil(text.length * 1.6) + 256))

  for (let attempt = 0; ; attempt += 1) {
    let stream
    let via
    if (typeof llm.prepareCall === 'function') {
      const call = await llm.prepareCall(
        { provider: selection.provider, model: selection.model, temperature: 0.2, maxTokens },
        signal,
        (controls, model) => {
          const effort = leastEffort(model)
          return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
        },
      )
      via = 'prepareCall'
      stream = call.stream({ ...call.config, system, messages, purpose: PURPOSE, signal })
    } else {
      if (typeof llm.stream !== 'function') throw Object.assign(new Error('llm service unavailable'), { code: 'no_llm' })
      via = 'stream'
      stream = llm.stream({
        provider: selection.provider,
        model: selection.model,
        system,
        messages,
        temperature: 0.2,
        maxTokens,
        purpose: PURPOSE,
        signal,
      })
    }

    const result = await collect(stream)
    if (result.output) return result.output
    if (attempt === 0 && result.finish === 'max-tokens') {
      maxTokens = Math.min(8192, maxTokens * 2)
      continue
    }
    // 诊断信息随错误一起返回，避免"空结果"无从排查
    throw Object.assign(
      new Error('empty model output ' + JSON.stringify({ via, kinds: result.kinds, finish: result.finish, maxTokens })),
      { code: 'model' },
    )
  }
}

function clean(raw) {
  let text = String(raw == null ? '' : raw).replace(/\r\n/g, '\n').trim()
  text = text.replace(/^```[^\n]*\n([\s\S]*?)\n```$/, '$1').trim()
  text = text.replace(/^(增强后|改写后|优化后|结果|improved|result|rewritten)\s*[：:]\s*/i, '')
  if (text.length > MAX_OUTPUT) text = text.slice(0, MAX_OUTPUT)
  return text
}

// ---------------------------------------------------------------- 工作区感知实现

/** 唯一 token 估算公式；参数会被 String() 化。 */
function estimateTokens(text) {
  return Math.ceil(String(text == null ? '' : text).length / 3.5)
}

/**
 * 把整页文本按行前缀裁进剩余 token 预算（行内容不截断，避免切断半行代码）。
 * 返回 null 表示裁到 MIN_CONTEXT_LINES 行仍放不下；调用方应跳过该文件并继续下一个候选。
 * @param {string} text 服务返回的整页文本
 * @param {number} pageLines 服务声明的行数
 * @param {number} startLine 窗口起始行（文件内绝对行号）
 * @param {number} remainingTokens 当前剩余预算
 * @returns {{ text: string, lines: number, tokens: number, endLine: number } | null}
 */
function trimContextText(text, pageLines, startLine, remainingTokens) {
  const source = String(text == null ? '' : text)
  const endsWithNewline = source.endsWith('\n')
  const parts = source.split('\n')
  if (endsWithNewline) parts.pop()
  const declared = Number.isFinite(pageLines) ? Math.max(0, Math.floor(pageLines)) : parts.length
  const available = Math.min(parts.length, declared)
  for (let lines = available; lines >= MIN_CONTEXT_LINES; lines -= 1) {
    const candidate = parts.slice(0, lines).join('\n') + (endsWithNewline ? '\n' : '')
    const tokens = estimateTokens(candidate)
    if (tokens <= remainingTokens) {
      return { text: candidate, lines, tokens, endLine: startLine + lines - 1 }
    }
  }
  return null
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

/** 归一化感知请求：缺省关闭；三个预算都夹到硬上限内。 */
function normalizeAwarenessRequest(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: source.enabled === true,
    maxFiles: clampInt(source.maxFiles, CONTEXT_DEFAULTS.maxFiles, 1, CONTEXT_LIMITS.maxFiles),
    maxLinesPerFile: clampInt(source.maxLinesPerFile, CONTEXT_DEFAULTS.maxLinesPerFile, 1, CONTEXT_LIMITS.maxLinesPerFile),
    maxTokens: clampInt(source.maxTokens, CONTEXT_DEFAULTS.maxTokens, 1, CONTEXT_LIMITS.maxTokens),
  }
}

/** 命令名只接受无斜杠、小写、[a-z0-9][a-z0-9_-]{0,63}；其余一律视为未提供。 */
function normalizeCommandName(raw) {
  if (typeof raw !== 'string') return ''
  const name = raw.trim().replace(/^\/+/, '').toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) ? name : ''
}

function normalizeSessionId(raw) {
  if (typeof raw !== 'string') return null
  const id = raw.trim()
  return id && id.length <= 256 ? id : null
}

function normalizeRelPath(path) {
  return String(path == null ? '' : path).replace(/\\/g, '/').replace(/^\.\//, '')
}

function compareText(a, b) {
  const left = String(a)
  const right = String(b)
  return left < right ? -1 : left > right ? 1 : 0
}

function isAbortError(err) {
  return Boolean(err && (err.code === 'aborted' || err.name === 'AbortError'))
}

/** 对外回显的预算对象（只含三个上限，不含 enabled）。 */
function contextBudget(budget) {
  const source = budget && typeof budget === 'object' ? budget : CONTEXT_DEFAULTS
  return {
    maxFiles: clampInt(source.maxFiles, CONTEXT_DEFAULTS.maxFiles, 1, CONTEXT_LIMITS.maxFiles),
    maxLinesPerFile: clampInt(source.maxLinesPerFile, CONTEXT_DEFAULTS.maxLinesPerFile, 1, CONTEXT_LIMITS.maxLinesPerFile),
    maxTokens: clampInt(source.maxTokens, CONTEXT_DEFAULTS.maxTokens, 1, CONTEXT_LIMITS.maxTokens),
  }
}

/** 会话解析失败时的完整 context（字段一个不少）。 */
function deniedContext(skipped, sessionId, budget) {
  return {
    enabled: false,
    skipped,
    error: {
      code: 'awareness_denied',
      message: skipped === 'no-session' ? 'sessionId required' : 'session workspace not found',
    },
    sessionId: skipped === 'no-session' ? null : sessionId,
    workspaceRoot: null,
    source: 'none',
    skippedFiles: 0,
    truncated: false,
    files: [],
    totalFiles: 0,
    totalLines: 0,
    totalTokens: 0,
    budget: contextBudget(budget),
  }
}

/** 采集器自身抛错时的兜底 context（不改 HTTP 状态）。 */
function failedAwarenessContext(sessionId, budget, skipped, message) {
  return {
    enabled: false,
    skipped,
    error: {
      code: 'awareness_failed',
      message: String(message == null ? '' : message).slice(0, CONTEXT_ERROR_MAX) || 'context collection failed',
    },
    sessionId: typeof sessionId === 'string' ? sessionId : null,
    workspaceRoot: null,
    source: 'none',
    skippedFiles: 0,
    truncated: false,
    files: [],
    totalFiles: 0,
    totalLines: 0,
    totalTokens: 0,
    budget: contextBudget(budget),
  }
}

/**
 * 只解析会话的工作区根：live 会话 header.cwd → 持久化快照 header.cwd。
 * 不读 sessions.list()，不读 workspaceRegistry，不猜 sandboxPolicy 的根。
 */
async function resolveWorkspace(ctx, sessionId, signal) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, skipped: 'no-session' }
  const id = sessionId.trim()
  let live
  try {
    const sessions = ctx.get('sessions')
    live = sessions && typeof sessions.get === 'function' ? sessions.get(id) : undefined
  } catch {
    live = undefined
  }
  const liveCwd = live && live.header && typeof live.header.cwd === 'string' && live.header.cwd.trim()
    ? live.header.cwd
    : ''
  if (liveCwd) return { ok: true, sessionId: id, workspaceRoot: liveCwd, source: 'live' }
  if (signal && signal.aborted) return { ok: false, skipped: 'no-workspace' }

  let persistedCwd = ''
  try {
    const persistence = ctx.get('sessionPersistence')
    const snapshot = persistence && typeof persistence.stat === 'function'
      ? await persistence.stat(id, { signal })
      : undefined
    if (snapshot && snapshot.header && typeof snapshot.header.cwd === 'string' && snapshot.header.cwd.trim()) {
      persistedCwd = snapshot.header.cwd
    }
  } catch {
    persistedCwd = ''
  }
  if (persistedCwd) return { ok: true, sessionId: id, workspaceRoot: persistedCwd, source: 'persisted' }
  return { ok: false, skipped: 'no-workspace' }
}

/**
 * 从草稿里提取最多 6 条搜索提示：先路径、后术语；术语按出现次数/长度/字典序排序。
 * @returns {Array<{ kind: 'path' | 'term', text: string, lower: string }>}
 */
function extractContextHints(text) {
  const source = String(text == null ? '' : text)
  const hints = []
  const seen = new Set()
  const push = (kind, value) => {
    if (hints.length >= CONTEXT_MAX_HINTS) return
    const normalized = kind === 'path' ? normalizeRelPath(value) : String(value).toLowerCase()
    if (!normalized) return
    const key = kind + '\0' + normalized.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    hints.push({ kind, text: normalized, lower: normalized.toLowerCase() })
  }

  const pathPattern = /[A-Za-z0-9_.@/\\-]+\.[A-Za-z0-9]{1,8}/g
  let match
  while ((match = pathPattern.exec(source)) !== null) {
    if (hints.length >= CONTEXT_MAX_HINTS) break
    const raw = match[0]
    if (raw.length < 3 || raw.length > 240) continue
    if (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) continue
    const dot = raw.lastIndexOf('.')
    const ext = '.' + raw.slice(dot + 1).toLowerCase()
    if (!CONTEXT_EXTENSIONS.has(ext)) continue
    push('path', raw)
  }
  if (hints.length >= CONTEXT_MAX_HINTS) return hints

  const counts = new Map()
  const addTerm = (raw) => {
    const value = String(raw).toLowerCase()
    if (value.length < 3 || /^[0-9]+$/.test(value) || HINT_STOPWORDS.has(value)) return
    counts.set(value, (counts.get(value) || 0) + 1)
  }
  const asciiPattern = /[A-Za-z_$][A-Za-z0-9_$]{2,}/g
  while ((match = asciiPattern.exec(source)) !== null) addTerm(match[0])
  const cjkPattern = /[\u3400-\u9FFF]{2,8}/g
  while ((match = cjkPattern.exec(source)) !== null) addTerm(match[0])

  const ranked = [...counts.keys()].sort((a, b) =>
    counts.get(b) - counts.get(a) || b.length - a.length || compareText(a, b))
  for (const term of ranked) {
    push('term', term)
    if (hints.length >= CONTEXT_MAX_HINTS) break
  }
  return hints
}

/** 候选路径必须扩展名允许、不在排除目录、不是压缩产物；越界由预围栏负责。 */
function contextPathAllowed(rawPath) {
  const rel = normalizeRelPath(rawPath)
  if (!rel) return false
  const lower = rel.toLowerCase()
  for (const prefix of CONTEXT_EXCLUDED_PREFIXES) {
    if (lower.startsWith(prefix)) return false
  }
  const base = lower.slice(lower.lastIndexOf('/') + 1)
  if (base.endsWith('.min.js') || base.endsWith('.min.css')) return false
  const dot = base.lastIndexOf('.')
  if (dot < 0) return false
  return CONTEXT_EXTENSIONS.has(base.slice(dot))
}

/** 单条 hint 对候选路径的路径分（按契约顺序短路）。 */
function contextFileScore(hint, relPath) {
  const path = normalizeRelPath(relPath)
  const lowerPath = path.toLowerCase()
  const lower = String(hint && hint.lower != null ? hint.lower : '').toLowerCase()
  if (!lower) return 0
  if (hint.kind === 'path') {
    if (path === hint.text || path.endsWith('/' + hint.text) || path.endsWith(hint.text)) return 150
  }
  const base = lowerPath.slice(lowerPath.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  if (stem === lower) return 100
  if (stem.includes(lower)) return 60
  if (lowerPath.includes(lower)) return 25
  return 5
}

/** 非重叠计数；空针返回 0。 */
function countOccurrences(haystack, needle) {
  const source = String(haystack == null ? '' : haystack)
  const target = String(needle == null ? '' : needle)
  if (!target) return 0
  let count = 0
  let from = 0
  for (;;) {
    const at = source.indexOf(target, from)
    if (at === -1) break
    count += 1
    from = at + target.length
  }
  return count
}

/**
 * 只读上下文采集：搜索候选 → 双重围栏 → 行窗口读取 → 预算截断 → 符号提取。
 * 契约上永不 throw；失败一律折成带 error 的完整 context。
 * @returns {Promise<{ context: object, symbols: object[], texts: Map<string, string> }>}
 */
async function collectContext(ctx, scope, prompt, budget, signal) {
  const sessionId = scope && typeof scope.sessionId === 'string' ? scope.sessionId : null
  const workspaceRoot = scope && typeof scope.workspaceRoot === 'string' ? scope.workspaceRoot : null
  const source = scope && scope.source === 'persisted' ? 'persisted' : 'live'
  const wfScope = { sessionId, workspaceRoot }
  const echoBudget = contextBudget(budget)

  let searchFailures = 0
  let readFailures = 0
  let skippedFiles = 0
  let truncated = false
  let aborted = false

  const empty = (flagged) => ({
    context: {
      enabled: false,
      sessionId,
      workspaceRoot,
      source,
      skippedFiles,
      truncated: flagged === true,
      files: [],
      totalFiles: 0,
      totalLines: 0,
      totalTokens: 0,
      budget: echoBudget,
    },
    symbols: [],
    texts: new Map(),
  })

  const failed = (skipped, message, skippedCount) => ({
    context: {
      enabled: false,
      skipped,
      error: {
        code: 'awareness_failed',
        message: String(message == null ? '' : message).slice(0, CONTEXT_ERROR_MAX) || 'context collection failed',
      },
      sessionId,
      workspaceRoot,
      source,
      skippedFiles: typeof skippedCount === 'number' ? skippedCount : skippedFiles,
      truncated,
      files: [],
      totalFiles: 0,
      totalLines: 0,
      totalTokens: 0,
      budget: echoBudget,
    },
    symbols: [],
    texts: new Map(),
  })

  try {
    const hints = extractContextHints(prompt)
    if (hints.length === 0) return empty(false)

    const wf = ctx.get('workspaceFiles')
    if (!wf || typeof wf.read !== 'function') return failed('read-failed', 'workspace files service unavailable')

    const candidates = new Map()
    const addCandidate = (rawPath) => {
      const rel = normalizeRelPath(rawPath)
      if (!rel || candidates.has(rel) || !contextPathAllowed(rel)) return
      candidates.set(rel, true)
    }
    for (const hint of hints) {
      if (hint.kind === 'path') addCandidate(hint.text)
    }

    let searchDetail = ''
    let listingTruncated = false
    if (typeof wf.search === 'function') {
      for (const hint of hints) {
        if (signal && signal.aborted) { aborted = true; break }
        try {
          const found = await wf.search(wfScope, {
            query: hint.text,
            excludedPaths: [],
            includeHidden: false,
            respectGitignore: true,
          }, signal)
          const matches = found && Array.isArray(found.matches) ? found.matches : []
          for (const item of matches) {
            if (item && item.type === 'file' && typeof item.path === 'string') addCandidate(item.path)
          }
        } catch (err) {
          if (isAbortError(err) || (signal && signal.aborted)) { aborted = true; break }
          searchFailures += 1
          if (!searchDetail) searchDetail = failureMessage(err)
        }
      }
    } else if (typeof wf.list === 'function') {
      try {
        const listing = await wf.list(wfScope, '.', signal)
        const entries = listing && Array.isArray(listing.entries) ? listing.entries : []
        for (const entry of entries) {
          if (entry && entry.type === 'file' && typeof entry.name === 'string') addCandidate(entry.name)
        }
        if (listing && listing.truncated === true) listingTruncated = true
      } catch (err) {
        if (isAbortError(err) || (signal && signal.aborted)) aborted = true
        else { searchFailures += 1; searchDetail = failureMessage(err) }
      }
    } else {
      searchFailures += 1
      searchDetail = 'workspace search unavailable'
    }

    if (aborted) return failed('search-failed', 'context collection aborted' + (searchDetail ? ': ' + searchDetail : ''))
    if (candidates.size === 0) {
      if (searchFailures > 0) return failed('search-failed', searchDetail || 'workspace search failed')
      return empty(false)
    }

    const fsService = ctx.get('fs')
    if (!fsService || typeof fsService.resolve !== 'function' || typeof fsService.contains !== 'function') {
      return failed('read-failed', 'file system service unavailable', candidates.size)
    }
    let root
    try {
      root = await fsService.resolve(workspaceRoot)
    } catch (err) {
      return failed('read-failed', 'workspace root unavailable: ' + failureMessage(err), candidates.size)
    }

    const ranked = [...candidates.keys()].map((relPath) => {
      let pathScore = 0
      for (const hint of hints) pathScore += contextFileScore(hint, relPath)
      return { path: relPath, pathScore }
    }).sort((a, b) => b.pathScore - a.pathScore || compareText(a.path, b.path))
      .slice(0, Math.min(CONTEXT_MAX_READ_CANDIDATES, budget.maxFiles * 2))

    // 读取与预算合并成一遍：整页超预算时按行前缀裁剪，裁不动才跳过并继续下一个候选。
    const files = []
    const texts = new Map()
    let totalTokens = 0
    let budgetSkipped = false
    let readDetail = ''
    for (const candidate of ranked) {
      if (signal && signal.aborted) { aborted = true; break }
      // 文件数已满：保留原有 maxFiles 行为，停止读取后续候选。
      if (files.length >= budget.maxFiles) { truncated = true; break }
      const remaining = budget.maxTokens - totalTokens
      if (remaining <= 0) { truncated = true; break }

      // 预围栏：workspaceFiles.read 服务层不围栏，这里必须先自己挡一次。
      let target
      try {
        target = await fsService.resolve(candidate.path, { cwd: workspaceRoot })
      } catch {
        skippedFiles += 1
        readFailures += 1
        continue
      }
      if (!fsService.contains(root, target)) { skippedFiles += 1; continue }

      let page
      try {
        page = await wf.read(wfScope, candidate.path, { offset: 1, limit: budget.maxLinesPerFile }, signal)
      } catch (err) {
        if (isAbortError(err) || (signal && signal.aborted)) { aborted = true; break }
        const code = err && typeof err.code === 'string' ? err.code : ''
        skippedFiles += 1
        if (!CONTEXT_SKIP_CODES.has(code)) {
          readFailures += 1
          if (!readDetail) readDetail = failureMessage(err)
        }
        continue
      }

      if (!page || typeof page.text !== 'string') { skippedFiles += 1; readFailures += 1; continue }
      if (typeof page.absolutePath !== 'string' || !page.absolutePath) { skippedFiles += 1; continue }

      // 后围栏：用服务返回的 absolutePath 再复核一次，防止符号链接/短名绕过。
      let targetAfter
      try {
        targetAfter = await fsService.resolve(page.absolutePath)
      } catch {
        skippedFiles += 1
        continue
      }
      if (!fsService.contains(root, targetAfter)) { skippedFiles += 1; continue }

      if (page.lines === 0) continue
      if (!Number.isFinite(page.lines) || page.lines < 0) { skippedFiles += 1; readFailures += 1; continue }
      if (page.text.indexOf('\u0000') !== -1) { skippedFiles += 1; continue }

      const startLine = Number.isFinite(page.offset) ? page.offset : 1
      let itemText = page.text
      let itemTokens = estimateTokens(itemText)
      let itemLines = page.lines
      if (itemTokens > remaining) {
        const trimmed = trimContextText(itemText, itemLines, startLine, remaining)
        if (!trimmed) {
          // 裁到 MIN_CONTEXT_LINES 行仍放不下：跳过该文件，继续尝试更小的候选。
          skippedFiles += 1
          budgetSkipped = true
          truncated = true
          continue
        }
        itemText = trimmed.text
        itemTokens = trimmed.tokens
        itemLines = trimmed.lines
        truncated = true
      }

      const haystack = page.text.toLowerCase()
      let hits = 0
      for (const hint of hints) hits += Math.min(20, countOccurrences(haystack, hint.lower))
      const contentScore = Math.min(40, hits * 2)
      files.push({
        path: candidate.path,
        absolutePath: page.absolutePath,
        startLine,
        endLine: startLine + itemLines - 1,
        lines: itemLines,
        tokens: itemTokens,
        score: candidate.pathScore + contentScore,
      })
      texts.set(candidate.path, itemText)
      totalTokens += itemTokens
      if (page.eof === false) truncated = true
    }

    files.sort((a, b) => b.score - a.score || compareText(a.path, b.path))
    if (listingTruncated && files.length > 0) truncated = true

    const totalLines = files.reduce((sum, file) => sum + file.lines, 0)
    const context = {
      enabled: files.length > 0,
      sessionId,
      workspaceRoot,
      source,
      skippedFiles,
      truncated,
      files,
      totalFiles: files.length,
      totalLines,
      totalTokens,
      budget: echoBudget,
    }
    if (files.length === 0) {
      if (readFailures > 0) {
        context.skipped = 'read-failed'
        context.error = {
          code: 'awareness_failed',
          message: ('read failed' + (readDetail ? ': ' + readDetail : '')).slice(0, CONTEXT_ERROR_MAX),
        }
      } else if (aborted) {
        context.skipped = 'read-failed'
        context.error = { code: 'awareness_failed', message: 'context collection aborted' }
      } else if (searchFailures > 0) {
        context.skipped = 'search-failed'
        context.error = { code: 'awareness_failed', message: (searchDetail || 'workspace search failed').slice(0, CONTEXT_ERROR_MAX) }
      } else if (budgetSkipped) {
        context.skipped = 'budget-exhausted'
      }
    } else if (searchFailures + readFailures > 0 || aborted) {
      context.error = { code: 'awareness_failed', message: 'partial context' }
    }

    return {
      context,
      symbols: files.length > 0 ? extractSymbols(files, texts) : [],
      texts,
    }
  } catch (err) {
    return failed('read-failed', failureMessage(err))
  }
}

/** 从已纳入的行窗口里提符号；行号是文件内绝对行号。 */
function extractSymbols(files, texts) {
  const found = []
  const seen = new Set()
  for (const file of Array.isArray(files) ? files : []) {
    if (!file || typeof file.path !== 'string') continue
    const text = texts && typeof texts.get === 'function' ? texts.get(file.path) : ''
    if (typeof text !== 'string' || !text) continue
    const lines = text.split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      const lineText = lines[index]
      for (const rule of SYMBOL_RULES) {
        const match = rule.re.exec(lineText)
        if (!match) continue
        const name = match[1]
        if (!name || SYMBOL_RESERVED.has(name)) break
        const key = file.path + '\0' + name
        if (seen.has(key)) break
        seen.add(key)
        found.push({
          name,
          kind: rule.kind,
          file: file.path,
          line: (Number.isFinite(file.startLine) ? file.startLine : 1) + index,
        })
        break
      }
    }
  }
  found.sort((a, b) => compareText(a.file, b.file) || a.line - b.line || compareText(a.name, b.name))
  return found.slice(0, CONTEXT_MAX_SYMBOLS)
}

/** 把只读上下文拼成模型请求里的块；文件内容绝不进入响应。 */
function buildContextBlock(context, texts, locale) {
  if (!context || !context.enabled || !Array.isArray(context.files) || context.files.length === 0) return ''
  const header = locale === 'en'
    ? 'Read-only context from the current workspace. Use it only to resolve references in the draft; do not modify these files and do not answer or repeat this content.'
    : '以下是当前工作区的只读上下文，仅用于理解草稿中的指代；不要修改这些文件，也不要回答或复述这些内容。'
  const body = context.files.map((file) => {
    const text = String(texts && typeof texts.get === 'function' ? texts.get(file.path) || '' : '').replace(/\n$/, '')
    const path = String(file.path).replace(/"/g, '&quot;')
    return '<file path="' + path + '" lines="' + file.startLine + '-' + file.endLine + '">\n' + text + '\n</file>'
  }).join('\n\n')
  return '<workspace-context>\n' + header + '\n\n' + body + '\n</workspace-context>'
}

/**
 * 命令描述：优先命令注册表（需要 Agent）；取不到就降级。
 * fallback 时用契约规定的通用文案，命令语义由 COMMAND_FALLBACKS 注入 system 提示词。
 */
function resolveCommand(ctx, sessionId, commandName, locale) {
  const name = normalizeCommandName(commandName)
  if (!name) return null
  let descriptor = null
  if (typeof sessionId === 'string' && sessionId) {
    try {
      const agents = ctx.get('agents')
      const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
      const commands = ctx.get('commands')
      const list = agent && commands && typeof commands.list === 'function' ? commands.list(agent) : null
      if (Array.isArray(list)) {
        descriptor = list.find((item) => item
          && typeof item.name === 'string'
          && item.name.toLowerCase() === name
          && typeof item.description === 'string'
          && item.description.trim()) || null
      }
    } catch {
      descriptor = null
    }
  }
  if (descriptor) {
    return { name, description: descriptor.description.trim().slice(0, 300), source: 'registry' }
  }
  return { name, description: COMMAND_FALLBACK_TEXT[locale], source: 'fallback' }
}

/** 把命令语义注入 system 提示词；只在请求带有效命令名时生效。 */
function commandSystemNote(command, locale) {
  const label = '/' + command.name
  const table = command.source === 'fallback' ? COMMAND_FALLBACKS[command.name] : null
  const semantics = table
    ? table[locale === 'en' ? 'en' : 'zh']
    : String(command.description == null ? '' : command.description).replace(/\s+/g, ' ').slice(0, 300)
  if (locale === 'en') {
    return 'The draft starts with the ' + label + ' command. Command semantics: ' + semantics
      + ' Keep the rewrite consistent with this command and do not invent parameters it does not have.'
  }
  return '草稿以 ' + label + ' 命令开头。该命令的语义：' + semantics
    + ' 改写时请与这个命令的语义保持一致，不要虚构它没有的参数。'
}

/** 模型清单：`GET`，返回默认模型与可选列表；面板据此渲染右上角选择器。 */
async function handleModels(ctx, req, res) {
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' })
    res.end()
    return
  }
  const rejection = admission(ctx, req)
  if (rejection !== undefined) {
    reject(res, rejection)
    return
  }
  const fallback = defaultSelection(ctx)
  if (!fallback) {
    send(res, 503, { code: 'model', message: 'no default model selection' })
    return
  }
  const models = await availableModels(ctx)
  if (!models) {
    send(res, 502, { code: 'model', message: 'model catalog unavailable' })
    return
  }
  send(res, 200, { default: fallback, models })
}

async function handle(ctx, req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  const rejection = admission(ctx, req)
  if (rejection !== undefined) {
    reject(res, rejection)
    return
  }

  let payload
  try {
    payload = JSON.parse(await readBody(req, MAX_BODY_BYTES))
  } catch (err) {
    send(res, 400, { code: 'bad_request', message: String(err && err.message ? err.message : err) })
    return
  }
  const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
  if (!text) {
    send(res, 400, { code: 'empty', message: 'empty text' })
    return
  }
  if (text.length > MAX_INPUT) {
    send(res, 413, { code: 'too_long', message: 'text too long' })
    return
  }
  let selection
  try {
    selection = await resolveSelection(ctx, payload)
  } catch (err) {
    send(res, 400, { code: 'bad_model', message: failureMessage(err) })
    return
  }
  if (!selection) {
    send(res, 503, { code: 'model', message: 'no default model selection' })
    return
  }

  const locale = localeOf(payload.locale)
  const awareness = normalizeAwarenessRequest(payload.awareness)
  const sessionId = normalizeSessionId(payload.sessionId)
  const command = resolveCommand(ctx, sessionId, payload.commandName, locale)
  const commandNote = command ? commandSystemNote(command, locale) : ''

  let context
  let symbols = []
  let contextBlock = ''

  const controller = new AbortController()
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS)

  try {
    // 默认关：awareness.enabled=false 时一次 workspaceFiles/fs 调用都不发生。
    if (awareness.enabled) {
      const awarenessCtrl = new AbortController()
      const awarenessTimer = setTimeout(() => awarenessCtrl.abort(), CONTEXT_TIMEOUT_MS)
      const onOuterAbort = () => awarenessCtrl.abort()
      controller.signal.addEventListener('abort', onOuterAbort)
      try {
        const workspace = await resolveWorkspace(ctx, sessionId, awarenessCtrl.signal)
        if (workspace.ok) {
          const collected = await collectContext(ctx, workspace, text, awareness, awarenessCtrl.signal)
          context = collected.context
          symbols = collected.symbols
          contextBlock = buildContextBlock(context, collected.texts, locale)
        } else {
          context = deniedContext(workspace.skipped, sessionId, awareness)
        }
      } catch (err) {
        // 采集是增强项：任何异常都折成审计字段，绝不改变本次改写的结果。
        context = failedAwarenessContext(sessionId, awareness, 'read-failed', failureMessage(err))
      } finally {
        clearTimeout(awarenessTimer)
        controller.signal.removeEventListener('abort', onOuterAbort)
      }
    }

    const raw = await rewrite(ctx, selection, text, locale, controller.signal, contextBlock, commandNote)
    const output = clean(raw)
    if (!output) {
      send(res, 502, { code: 'model', message: 'empty after clean: rawLen=' + String(raw).length })
      return
    }
    const body = { text: output, notes: [] }
    if (context) {
      body.context = context
      body.symbols = symbols
    }
    if (command) body.command = command
    send(res, 200, body)
  } catch (err) {
    // provider 侧和 AbortController 抛的是 AbortError（DOMException，name='AbortError'），
    // 我们自己的中止用 code='aborted'；两者都映射成 499，让客户端知道是"被取消"而非"模型坏了"。
    const aborted = (err && err.code === 'aborted') || (err && err.name === 'AbortError')
    send(res, aborted ? 499 : 502, { code: aborted ? 'aborted' : 'model', message: failureMessage(err) })
  } finally {
    clearTimeout(timer)
    res.off('close', onClose)
  }
}

/**
 * 依赖 webServer 服务：没有它的 profile（headless、acp…）本插件停在 pending 状态，
 * 不注册任何东西，也不会因为取不到 `ctx.webServer` 而报错。
 */
export const inject = ['webServer']

/**
 * 注册路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  ctx.effect(() => {
    const offs = []
    const mount = (paths, handler) => {
      for (const path of paths) {
        offs.push(ctx.webServer.register({
          kind: 'exact',
          path,
          handler: (req, res) => {
            void handler(ctx, req, res)
          },
        }))
      }
    }
    mount(ROUTE_PATHS, handle)
    mount(MODEL_PATHS, handleModels)
    return () => {
      for (const off of offs) {
        try {
          if (typeof off === 'function') off()
        } catch {
          // 卸载期忽略：服务器可能已经关闭
        }
      }
    }
  })
}

/**
 * 内部纯函数的测试入口（供 `test/host.mjs` 直接验证，不属于对外 HTTP 契约）。
 * 只导出纯函数与常量，不暴露 ctx 或任何宿主状态。
 */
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
