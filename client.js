/**
 * Improve prompt — Client 半（单文件、纯 JS、无构建、无第三方依赖）。
 *
 * 职责：
 *  1. 在输入框卡片底部工具行里（权限控件右侧）挂一枚 28px 芯片；
 *  2. 点开后在芯片上方 portal 浮出预览面板：原文 → 增强后 + 改动说明；
 *  3. 用户点"应用修改"才写回草稿（可撤销）；点外部 / Esc / 取消都不写；
 *  4. 增强引擎：模型通道为主（默认走 LLM），规则通道作为自动降级兜底。
 *
 * 通道（优先级从高到低）：
 *  A. `ctx.remote['@local/prompt-enhance']`（需要把 Remote 命名空间装配进 app）
 *  B. 动态 Cordis 插件提供的全局 `host.call`
 *  C. 本插件 Host 半注册的同源 HTTP 路由 `/api/prompt-enhance/enhance`（默认通路，见 index.js）
 *  D. 本地规则引擎（无模型通道时兜底）
 */
window.__ModuleLoader__.load({
  id: '@local/prompt-enhance',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement

    const PKG = '@local/prompt-enhance'
    const SLOT = 'conversation.input.left'
    const MAX_INPUT = 8000
    const MODEL_TIMEOUT = 8000
    const HTTP_ENDPOINTS = ['/api/prompt-enhance/enhance', '/x-prompt-enhance/enhance']
    const MODEL_ENDPOINTS = ['/api/prompt-enhance/models', '/x-prompt-enhance/models']
    /** 记住用户选的模型，换会话也生效；值形状 `{ provider, model, name }`。 */
    const MODEL_KEY = 'prompt-enhance:model'
    // 构建标记：悬停芯片可见，用来判断页面跑的是不是最新客户端代码。
    const BUILD = '2026-12-06.1'
    const OUTPUT_MAX = 12000
    const UNDO_TTL = 5000
    // 诊断行开关：地址带 #pe-debug（或 ?pe-debug）时显示，平时保持面板干净。
    const SHOW_DEBUG = (() => {
      try {
        if (globalThis.__PE_DEBUG__ === true) return true
        const hay = String(location.hash || '') + String(location.search || '')
        return /(^|[?&#])pe-debug\b/.test(hay)
      } catch (_) {
        return false
      }
    })()

    /** @type {any} Cordis ctx，apply 时赋值，供 probe 读取 ctx.remote */
    let runtime = null

    // ---------------------------------------------------------------- 外观
    // DSH 把主题令牌、字号与字体列表以内联 CSS 变量写在 <body> 上，portal 到 body 的面板天然继承；
    // 但 UA 绘制的部分（原生滚动条、表单控件）只认 `color-scheme`，所以要显式同步一份。
    // 主题服务缺失（旧运行时 / 单测）时退回观察 body 的主题属性。
    let appearance = { colorScheme: 'dark', fontSizes: { text: 15, code: 13, terminal: 13 } }
    const appearanceSubs = new Set()

    function readAppearance() {
      const fallbackSizes = appearance.fontSizes
      try {
        const service = runtime && typeof runtime.get === 'function' ? runtime.get('theme') : null
        const snap = service && typeof service.getTheme === 'function' ? service.getTheme() : null
        if (snap && snap.active) {
          return {
            colorScheme: snap.active.colorScheme === 'light' ? 'light' : 'dark',
            fontSizes: snap.fontSizes && snap.fontSizes.text ? snap.fontSizes : fallbackSizes,
          }
        }
      } catch (err) {
        // 主题服务不可用：走下面的 DOM 兜底。
      }
      try {
        if (typeof document !== 'undefined' && document.body && document.body.hasAttribute('data-ds-dark-theme')) {
          return { colorScheme: 'dark', fontSizes: fallbackSizes }
        }
        if (typeof document !== 'undefined' && document.body) {
          return { colorScheme: 'light', fontSizes: fallbackSizes }
        }
      } catch (err) {
        // 无 DOM（node 冒烟测试）：保持上次的值。
      }
      return { colorScheme: appearance.colorScheme, fontSizes: fallbackSizes }
    }

    function publishAppearance(next) {
      const changed = next.colorScheme !== appearance.colorScheme || next.fontSizes !== appearance.fontSizes
      appearance = next
      if (!changed) return
      for (const fn of appearanceSubs) {
        try {
          fn()
        } catch (err) {
          // 订阅者出错不能连累其他订阅者。
        }
      }
    }

    /** 读当前外观（colorScheme + 字号），主题变化时组件会重渲染。 */
    function useAppearance() {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const fn = () => force((n) => n + 1)
        appearanceSubs.add(fn)
        publishAppearance(readAppearance())
        return () => {
          appearanceSubs.delete(fn)
        }
      }, [])
      return appearance
    }

    // ---------------------------------------------------------------- 设置
    // 插件自身设置存在 localStorage，面板与「设置 → 提示词增强」共用同一份状态。
    const SETTINGS_KEY = 'prompt-enhance:settings'
    const FONT_SIZES = new Set(['follow', 'compact', 'standard'])
    const ENHANCE_MODES = new Set(['auto', 'model', 'rules'])
    const TIMEOUT_SECONDS = new Set([10, 20, 30])
    // 语言：auto = 跟随 DSH 语言设置；zh/en = 用户手动锁定。
    const LANGUAGE_MODES = new Set(['auto', 'zh', 'en'])
    // 工作区感知：默认关闭；三组分段控件只接受契约固定的档位。
    const AWARENESS_MODES = new Set(['off', 'on'])
    const CONTEXT_TOKENS = new Set([400, 800, 1200])
    const CONTEXT_LINES = new Set([40, 80, 160])
    const CONTEXT_FILES = new Set([3, 5, 8])
    const DEFAULT_SETTINGS = {
      fontSize: 'follow', language: 'auto', mode: 'auto', timeoutSec: 20, debug: false,
      awareness: 'off', contextTokens: 800, contextLines: 80, contextFiles: 5,
    }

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

    function readSettings() {
      try {
        if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS }
        const raw = localStorage.getItem(SETTINGS_KEY)
        if (!raw) return { ...DEFAULT_SETTINGS }
        return normalizeSettings(JSON.parse(raw))
      } catch (err) {
        return { ...DEFAULT_SETTINGS }
      }
    }

    let settings = readSettings()
    const settingsSubs = new Set()

    function persistSettings() {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
      } catch (err) {
        // 隐私模式或配额满：设置只在本次会话生效，不影响主流程。
      }
    }

    function updateSettings(patch) {
      settings = normalizeSettings({ ...settings, ...patch })
      persistSettings()
      for (const fn of settingsSubs) {
        try {
          fn(settings)
        } catch (err) {
          // 订阅者出错不能连累其他订阅者。
        }
      }
    }

    function resetSettings() {
      settings = { ...DEFAULT_SETTINGS }
      persistSettings()
      for (const fn of settingsSubs) {
        try {
          fn(settings)
        } catch (err) {
          // 同上。
        }
      }
    }

    /** 读插件设置；改设置后所有使用它的界面一起重渲染。 */
    function useSettings() {
      const [value, setValue] = React.useState(settings)
      React.useEffect(() => {
        const fn = (next) => setValue(next)
        settingsSubs.add(fn)
        setValue(settings)
        return () => {
          settingsSubs.delete(fn)
        }
      }, [])
      return value
    }

    class EnhanceError extends Error {
      constructor(code) {
        super(code)
        this.name = 'EnhanceError'
        this.code = code
      }
    }

    /** 面板有专属文案的错误码；其余一律落到 generic。 */
    const ERROR_CODES = new Set([
      'empty', 'too_long', 'aborted', 'timeout', 'offline',
      'unauthorized', 'forbidden', 'unsupported', 'model', 'write',
    ])

    // ---------------------------------------------------------------- 规则引擎

    const RULES = [
      {
        id: 'trim',
        kind: 'style',
        note: 'style',
        test: (s) => /^\s|\s$|\n{3,}/.test(s),
        apply: (s) => s.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '').replace(/\n{3,}/g, '\n\n'),
      },
      {
        id: 'greeting',
        kind: 'style',
        note: 'style',
        test: (s) => /^(你好|您好|在吗|我想问一下|请问|hi|hello|hey)[\s，,。.!！]*/i.test(s),
        apply: (s) => s.replace(/^(你好|您好|在吗|我想问一下|请问|hi|hello|hey)[\s，,。.!！]*/i, ''),
      },
      {
        id: 'punct',
        kind: 'style',
        note: 'style',
        test: (s) => /([。！？!?，,.])\1{1,}|\.\.\./.test(s),
        apply: (s) => s.replace(/([。！？!?，,])\1+/g, '$1').replace(/\.\.\./g, '…'),
      },
      {
        id: 'format',
        kind: 'detail',
        note: 'format',
        test: (s) => /代码|函数|报错|bug|code|function|error/i.test(s) && !/输出|格式|完整|只给|output/i.test(s),
        apply: (s) => s + '\n\n输出要求：直接给出完整代码，不要解释修改过程。',
      },
      {
        id: 'constraint',
        kind: 'constraint',
        note: 'constraint',
        test: (s) => /改|优化|重构|fix|refactor/i.test(s) && !/只|不要|必须|保持|only|must|keep/i.test(s),
        apply: (s) => s + '\n约束：只改动必要的部分，保持现有命名与代码风格一致。',
      },
    ]

    /**
     * 规则增强：所有 `test` 都针对原文判断，避免规则互相干扰（二次增强幂等）。
     * @param {string} text
     * @returns {{ text: string, notes: Array<{ id: string, kind: string, label: string }> }}
     */
    function enhanceWithRules(text) {
      const origin = text
      let cur = text
      const notes = []
      for (const rule of RULES) {
        if (!rule.test(origin)) continue
        const next = rule.apply(cur)
        if (next !== cur) {
          cur = next
          notes.push({ id: rule.id, kind: rule.kind, label: 'panel.note.' + rule.note })
        }
      }
      return { text: cur, notes }
    }

    /**
     * 解析当前草稿，区分三种情况：
     * - `plain`   普通草稿，整段优化；
     * - `command` 草稿以装饰芯片开头（命令 `/goal`、`/plan`，或引用 `@文件`），
     *             只优化芯片后面的正文，写回时用 `insertText` 替换正文区间，芯片原样保留；
     * - `blocked` 不能优化，`reason` 决定提示文案（empty / busy / chips）。
     */
    /**
     * 前缀装饰节点的结束位置：命令芯片（`/goal`、`/plan`）或开头的引用芯片（`@文件`）。
     * 只有"从草稿开头开始、彼此之间仅隔空白"的芯片才算前缀；夹在正文中间的一律返回 0。
     */
    function prefixChipEnd(draft, occurrences, claimToken) {
      if (occurrences.length === 0) {
        const token = claimToken.trimEnd()
        return token !== '' && draft.indexOf(token) === 0 ? token.length : 0
      }
      const chips = occurrences
        .filter((occ) => occ && typeof occ.offset === 'number' && typeof occ.length === 'number')
        .sort((a, b) => a.offset - b.offset)
      if (chips.length !== occurrences.length || chips[0].offset !== 0) return 0
      let cursor = 0
      for (const chip of chips) {
        if (chip.offset < cursor) return 0
        // 芯片之间只能是空白；出现正文说明不是前缀形态。
        if (chip.offset > cursor && draft.slice(cursor, chip.offset).trim() !== '') return 0
        cursor = chip.offset + chip.length
        if (cursor > draft.length) return 0
      }
      // 前缀必须结束在词边界上（空白或草稿末尾），避免偏移失配时切在词中间。
      if (cursor < draft.length && !/\s/.test(draft.charAt(cursor))) return 0
      return cursor
    }

    /**
     * 前缀芯片在 clipboard 投影里"多占"的字符数。
     * detect 投影里每个芯片只占 1 个字符（`ATOMIC_CHAR`），而 `InputState.draft` 用的是芯片的
     * `clipboardText`；`insertText` 的区间在 detect 坐标里，所以必须扣掉这段差值
     * （DSH 自己在 `projection.ts` 的 `detectOffsetOfClipboardOffset()` 里做同样的折算）。
     */
    function chipExcess(draft, occurrences, claimToken, prefixEnd) {
      const chips = (occurrences || []).filter(
        (occ) => occ && typeof occ.offset === 'number' && typeof occ.length === 'number',
      )
      let excess = 0
      for (const chip of chips) {
        if (chip.offset + chip.length > prefixEnd) continue
        excess += Math.max(0, chip.length - 1)
      }
      const token = claimToken.trimEnd()
      // 命令芯片不进 occurrences，它多占的字符数按 claim token 的长度折算。
      if (token !== '' && (chips.length === 0 || chips[0].offset > 0) && draft.startsWith(token)) {
        excess += Math.max(0, token.length - 1)
      }
      return excess
    }

    /** 命令名归一化：无前导斜杠、小写、[a-z0-9][a-z0-9_-]{0,63}；失败返回空串。 */
    function normalizeCommandName(raw) {
      if (typeof raw !== 'string') return ''
      const name = raw.trim().replace(/^\/+/, '').toLowerCase()
      return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) ? name : ''
    }

    function analyzeDraft(input) {
      const draft = String(input.draft == null ? '' : input.draft)
      const phase = input.phase
      const claimToken = typeof input.claimToken === 'string' ? input.claimToken : ''
      const claimName = typeof input.claimName === 'string' ? input.claimName : ''
      const occurrences = input.occurrences || []
      if (draft.trim() === '') return { kind: 'blocked', reason: 'empty', commandName: null }
      const prefixEnd = prefixChipEnd(draft, occurrences, claimToken)
      if (prefixEnd > 0) {
        let start = prefixEnd
        while (start < draft.length && /\s/.test(draft.charAt(start))) start += 1
        const body = draft.slice(start)
        if (body.trim() === '') return { kind: 'blocked', reason: 'empty', commandName: null }
        const detectStart = start - chipExcess(draft, occurrences, claimToken, prefixEnd)
        return {
          kind: 'command',
          prefix: draft.slice(0, start),
          body,
          start,
          end: draft.length,
          detectStart,
          detectEnd: detectStart + body.length,
          commandName: normalizeCommandName(claimName) || null,
        }
      }
      if (phase === 'claimed') return { kind: 'blocked', reason: 'busy', commandName: null }
      if (phase !== 'plain') return { kind: 'blocked', reason: 'busy', commandName: null }
      if (occurrences.length > 0) return { kind: 'blocked', reason: 'chips', commandName: null }
      return { kind: 'plain', prefix: '', body: draft, start: 0, end: draft.length, commandName: null }
    }

    /** 草稿里"真正要优化的正文"：前缀（命令/引用芯片）之后的文本；不可用时为 null。 */
    function bodyOf(view) {
      return view && view.kind !== 'blocked' ? view.body : null
    }

    /**
     * 把"改写结果"翻译成一次写回动作。
     * - 普通草稿：`setDraft` 整段替换；
     * - 命令草稿：`insertText` 只替换命令后的正文区间，命令芯片与引用保持不变。
     *   `insertText` 的区间是 **detect 坐标**（芯片只占 1 个字符），所以用 `detectStart/detectEnd`，
     *   不能用 clipboard 坐标的 `start/end`——后者会让 `selectSpan` 越界并返回 `false`。
     * `draftRev` 允许调用方覆盖（撤销时用当前 revision 而不是快照时的）。
     */
    function planWrite(snap, body, draftRev) {
      if (!snap) return null
      if (snap.view.kind === 'command') {
        return {
          mode: 'insert',
          text: body,
          span: {
            start: snap.view.detectStart,
            end: snap.view.detectEnd === undefined
              ? snap.view.detectStart + String(snap.view.body || '').length
              : snap.view.detectEnd,
            draftRev: draftRev === undefined ? snap.rev : draftRev,
          },
        }
      }
      return { mode: 'set', text: body }
    }

    /** 模型输出清洗：去围栏、去前缀、截断。 */
    function cleanModelText(raw) {
      let text = String(raw == null ? '' : raw).replace(/\r\n/g, '\n').trim()
      text = text.replace(/^```[^\n]*\n([\s\S]*?)\n```$/, '$1').trim()
      text = text.replace(/^(增强后|改写后|优化后|结果|improved|result|rewritten)\s*[：:]\s*/i, '')
      if (text.length > OUTPUT_MAX) text = text.slice(0, OUTPUT_MAX)
      return text
    }

    // ---------------------------------------------------------------- 通道探测

    /**
     * 是否有可用的模型通道。三条通路：
     *  A  `ctx.remote[PKG].enhance`   —— 装配里已有 Host Remote 命名空间（需重构建）
     *  B  `host.call(...)`            —— 动态 Cordis 双半包
     *  C  `fetch('/api/prompt-enhance/enhance')` —— 本插件 Host 半注册的 HTTP 路由（默认通路）
     */
    /** 轻量事件轨迹：只保留最近 8 条，用于面板底部的通道诊断。 */
    const TRACE = []
    function trace(step) {
      TRACE.push(step)
      if (TRACE.length > 8) TRACE.shift()
    }

    function httpChannelAvailable() {
      // 只要运行环境有 fetch 就尝试同源路由：Electron 窗口、Web 页面、自定义协议都能发请求；
      // 真正不可用时 `postEnhance` 会以 `unsupported`/`offline` 返回，由上层降级，不再在这里猜。
      return typeof fetch === 'function'
    }

    /** 读回用户上次选的模型；读不到（隐私模式、无 localStorage、坏值）就当没选过。 */
    function readStoredModel() {
      try {
        if (typeof localStorage === 'undefined') return null
        const raw = localStorage.getItem(MODEL_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed.provider === 'string' && typeof parsed.model === 'string') {
          return {
            provider: parsed.provider,
            model: parsed.model,
            name: typeof parsed.name === 'string' && parsed.name ? parsed.name : parsed.model,
          }
        }
      } catch (err) {
        // localStorage 在沙箱 iframe / 隐私模式下可能直接抛错，忽略即可。
      }
      return null
    }

    /** 记住选择；写不进去也不影响本次会话内的使用。 */
    function storeModel(value) {
      try {
        if (typeof localStorage === 'undefined') return
        if (value) localStorage.setItem(MODEL_KEY, JSON.stringify(value))
        else localStorage.removeItem(MODEL_KEY)
      } catch (err) {
        // 同上：持久化失败只是下次回到默认模型。
      }
    }

    /**
     * 拉取可选模型（GET，主路由失败换备用路由）。
     * @returns {Promise<{ models: Array<{provider: string, model: string, name: string}>, default: {provider: string, model: string} | null }>}
     */
    async function fetchModels(signal) {
      let lastError = null
      for (const endpoint of MODEL_ENDPOINTS) {
        let res
        try {
          res = await fetch(endpoint, { method: 'GET', signal, credentials: 'same-origin', cache: 'no-store' })
        } catch (err) {
          if (err && (err.name === 'AbortError' || err.code === 20)) throw new EnhanceError('aborted')
          lastError = err
          continue
        }
        if (!res.ok) {
          lastError = res.status
          continue
        }
        let data = null
        try {
          data = await res.json()
        } catch (err) {
          continue
        }
        const models = Array.isArray(data && data.models)
          ? data.models
              .filter((m) => m && typeof m.provider === 'string' && typeof m.model === 'string')
              .map((m) => ({ provider: m.provider, model: m.model, name: typeof m.name === 'string' && m.name ? m.name : m.model }))
          : []
        const def = data && data.default && typeof data.default.provider === 'string' && typeof data.default.model === 'string'
          ? { provider: data.default.provider, model: data.default.model }
          : null
        if (models.length === 0 && !def) continue
        return { models, default: def }
      }
      throw new EnhanceError('model')
    }

    /** 采集通道诊断信息，随预览一起返回，面板底部按需展示。 */
    function debugInfo() {
      let protocol = '(none)'
      try { protocol = String((typeof location !== 'undefined' && location.protocol) || '(none)') } catch (err) { /* ignore */ }
      let hasRemote = false
      try { hasRemote = Boolean(runtime && runtime.remote && runtime.remote[PKG]) } catch (err) { hasRemote = false }
      return {
        protocol,
        fetch: typeof fetch,
        remote: hasRemote,
        host: typeof host !== 'undefined' && Boolean(host && host.call),
        trace: TRACE.slice(-8),
      }
    }

    /** 同步能力探测：返回 'model' 表示存在模型通道。 */
    function probe() {
      try {
        const ns = runtime && runtime.remote ? runtime.remote[PKG] : null
        if (ns && typeof ns.enhance === 'function') return 'model'
      } catch (err) {
        // 客户端 ctx.remote 可能对未声明的命名空间直接抛错；探测失败一律视为"没有该通道"。
      }
      if (typeof host !== 'undefined' && host && typeof host.call === 'function') return 'model'
      if (httpChannelAvailable()) return 'model'
      return 'rules'
    }

    /**
     * 组装 `/enhance` 请求体：旧字段逐字节兼容，新字段只在有值时出现。
     * `awareness` 缺省也照发（Host 会按 enabled=false 忽略）；`sessionId`/`commandName` 为空则省略。
     */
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

    async function enhanceWithModel(text, locale, signal, selection, extras) {
      const request = buildEnhanceBody(text, locale, selection, extras)
      let ns = null
      try {
        ns = runtime && runtime.remote ? runtime.remote[PKG] : null
      } catch (err) {
        ns = null
      }
      if (ns && typeof ns.enhance === 'function') {
        return normalizeModelResult(await ns.enhance(request))
      }
      if (typeof host !== 'undefined' && host && typeof host.call === 'function') {
        try {
          return normalizeModelResult(await host.call('prompt-enhance/enhance', request))
        } catch (err) {
          if (err instanceof EnhanceError) throw err
          throw new EnhanceError('model')
        }
      }
      if (httpChannelAvailable()) return enhanceViaHttp(text, locale, signal, selection, extras)
      throw new EnhanceError('unsupported')
    }

    /**
     * 走本插件 Host 半的 HTTP 路由（同源、仅回环）。
     * 主路由挂在 `/api/` 下，可能被 api-gateway 的前缀路由先接管；此时换备用路由重试一次。
     */
    async function enhanceViaHttp(text, locale, signal, selection, extras) {
      let lastError = null
      for (const endpoint of HTTP_ENDPOINTS) {
        try {
          return await postEnhance(endpoint, text, locale, signal, selection, extras)
        } catch (err) {
          lastError = err
          const code = err && err.code
          if (code !== 'unsupported') throw err   // 只对“路由不在”换路径，其它错误直接上报
        }
      }
      throw lastError || new EnhanceError('unsupported')
    }

    async function postEnhance(endpoint, text, locale, signal, selection, extras) {
      const payload = buildEnhanceBody(text, locale, selection, extras)
      let res
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal,
          credentials: 'same-origin',
          cache: 'no-store',
        })
      } catch (err) {
        if (err && (err.name === 'AbortError' || err.code === 20)) throw new EnhanceError('aborted')
        throw new EnhanceError('offline')
      }
      if (!res.ok) {
        // 只有本插件 Host 半会返回 { code } 形状；其它服务（如 api-gateway 的 401 unauthorized）
        // 返回的是文本，说明路由未注册 —— 视为“未接线”，提示重启。
        let body = null
        try { body = await res.json() } catch { body = null }
        const code = body && typeof body.code === 'string' ? body.code : ''
        if (!code) throw new EnhanceError('unsupported')
        if (code === 'aborted') throw new EnhanceError('aborted')
        throw new EnhanceError(ERROR_CODES.has(code) ? code : 'model')
      }
      let data
      try {
        data = await res.json()
      } catch (err) {
        throw new EnhanceError('model')
      }
      return normalizeModelResult(data)
    }

    /**
     * 归一化 Host 响应：旧字段（text/notes）保持原样；context/symbols/command 是可选的
     * 感知附件，任何形状问题都静默丢弃，绝不因此让整次增强失败。
     */
    function normalizeModelResult(res) {
      const text = cleanModelText(res && res.text)
      if (!text) throw new EnhanceError('model')
      const notes = Array.isArray(res.notes)
        ? res.notes.filter((n) => typeof n === 'string' && n).map((n) => ({
            id: n,
            kind: 'detail',
            label: 'panel.note.' + n,
          }))
        : []

      const out = { text, notes }

      const c = res && res.context
      if (c && typeof c.enabled === 'boolean' && Array.isArray(c.files) && c.budget && typeof c.budget === 'object') {
        const context = {
          enabled: c.enabled,
          files: c.files
            .filter((f) => f && typeof f.path === 'string'
              && Number.isFinite(f.startLine) && Number.isFinite(f.endLine)
              && Number.isFinite(f.lines) && Number.isFinite(f.tokens)
              && Number.isFinite(f.score))
            .map((f) => ({
              path: f.path,
              absolutePath: typeof f.absolutePath === 'string' ? f.absolutePath : '',
              startLine: f.startLine,
              endLine: f.endLine,
              lines: f.lines,
              tokens: f.tokens,
              score: f.score,
            })),
          totalFiles: Number.isFinite(c.totalFiles) ? c.totalFiles : 0,
          totalLines: Number.isFinite(c.totalLines) ? c.totalLines : 0,
          totalTokens: Number.isFinite(c.totalTokens) ? c.totalTokens : 0,
          budget: {
            maxFiles: Number.isFinite(c.budget.maxFiles) ? c.budget.maxFiles : 0,
            maxLinesPerFile: Number.isFinite(c.budget.maxLinesPerFile) ? c.budget.maxLinesPerFile : 0,
            maxTokens: Number.isFinite(c.budget.maxTokens) ? c.budget.maxTokens : 0,
          },
          skippedFiles: Number.isFinite(c.skippedFiles) ? c.skippedFiles : 0,
          truncated: c.truncated === true,
          sessionId: typeof c.sessionId === 'string' ? c.sessionId : null,
          workspaceRoot: typeof c.workspaceRoot === 'string' ? c.workspaceRoot : null,
          source: c.source === 'live' || c.source === 'persisted' ? c.source : 'none',
        }
        if (typeof c.skipped === 'string' && c.skipped) context.skipped = c.skipped
        if (c.error && typeof c.error.code === 'string') {
          context.error = { code: c.error.code, message: typeof c.error.message === 'string' ? c.error.message : '' }
        }
        out.context = context
      }

      if (Array.isArray(res && res.symbols)) {
        const symbols = res.symbols
          .filter((s) => s && typeof s.name === 'string' && s.name
            && (s.kind === 'function' || s.kind === 'variable' || s.kind === 'class')
            && typeof s.file === 'string'
            && Number.isFinite(s.line) && s.line >= 1)
          .map((s) => ({ name: s.name, kind: s.kind, file: s.file, line: s.line }))
        if (symbols.length > 0) out.symbols = symbols
      }

      const cmd = res && res.command
      if (cmd && typeof cmd.name === 'string' && typeof cmd.description === 'string'
        && (cmd.source === 'registry' || cmd.source === 'fallback')) {
        out.command = { name: cmd.name, description: cmd.description, source: cmd.source }
      }

      return out
    }

    function withTimeout(promise, ms, signal) {
      return new Promise((resolve, reject) => {
        const id = setTimeout(() => reject(new EnhanceError('timeout')), ms)
        const onAbort = () => {
          clearTimeout(id)
          reject(new EnhanceError('aborted'))
        }
        if (signal) {
          if (signal.aborted) {
            clearTimeout(id)
            reject(new EnhanceError('aborted'))
            return
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        promise.then(
          (value) => {
            clearTimeout(id)
            if (signal) signal.removeEventListener('abort', onAbort)
            resolve(value)
          },
          (err) => {
            clearTimeout(id)
            if (signal) signal.removeEventListener('abort', onAbort)
            reject(err)
          },
        )
      })
    }

    async function runModel(text, locale, signal, selection, timeoutMs, extras) {
      try {
        return await withTimeout(
          enhanceWithModel(text, locale, signal, selection, extras),
          timeoutMs || MODEL_TIMEOUT,
          signal,
        )
      } catch (err) {
        if (err && (err.code === 'aborted' || err.code === 'timeout')) throw err
        if (err instanceof EnhanceError) throw err
        throw new EnhanceError('model')
      }
    }

    /**
     * 增强入口（引擎层）。
     * @param {{ text: string, locale?: string, mode?: 'auto'|'model'|'rules', signal?: AbortSignal, selection?: { provider: string, model: string } | null, timeoutMs?: number, onPartial?: Function, sessionId?: string, awareness?: { enabled: boolean, maxFiles: number, maxLinesPerFile: number, maxTokens: number }, commandName?: string | null }} options
     * @returns {Promise<{ text: string, notes: Array, channel: 'model'|'rules', elapsedMs: number, degraded?: boolean }>}
     */
    async function enhance({ text, locale, mode, signal, selection, timeoutMs, onPartial, sessionId, awareness, commandName }) {
      const t0 = Date.now()
      trace('enter:' + (mode || 'auto'))
      if (!text || !text.trim()) throw new EnhanceError('empty')
      if (text.length > MAX_INPUT) throw new EnhanceError('too_long')
      if (signal && signal.aborted) throw new EnhanceError('aborted')

      const rulesResult = () => ({
        ...enhanceWithRules(text),
        channel: 'rules',
        elapsedMs: Date.now() - t0,
      })

      if (mode === 'rules') return rulesResult()

      // 感知附件只在真正调用模型时出现；规则通道完全不联网，不构造也不发送。
      const extras = { sessionId, awareness, commandName }

      if (mode === 'model') {
        const out = await runModel(text, locale, signal, selection, timeoutMs, extras)
        return { ...out, channel: 'model', elapsedMs: Date.now() - t0 }
      }

      // auto：规则结果先进面板保响应速度，随后总是尝试模型；失败才降级。
      const quick = { ...rulesResult(), debug: debugInfo() }
      if (onPartial) onPartial(quick)
      trace('model:start')
      try {
        const out = await runModel(text, locale, signal, selection, timeoutMs, extras)
        trace('model:ok')
        return { ...out, channel: 'model', elapsedMs: Date.now() - t0, debug: debugInfo() }
      } catch (err) {
        const code = err && typeof err.code === 'string' ? err.code : 'model'
        trace('model:fail:' + code)
        if (code === 'aborted') throw err
        return { ...quick, degraded: true, degradedCode: code, debug: debugInfo() }
      }
    }

    function currentLocale() {
      try {
        const snap = runtime && runtime.locale && runtime.locale.getLocale && runtime.locale.getLocale()
        const id = snap && (snap.id || snap.locale)
        if (typeof id === 'string' && id) return id
      } catch (err) {
        /* 拿不到快照就退回 document.lang */
      }
      const lang = typeof document !== 'undefined' && document.documentElement.lang
      return lang || 'zh'
    }

    /** DSH 当前语言（只看界面语言设置，不看插件设置）。 */
    function detectedLanguage() {
      return /^zh/i.test(currentLocale()) ? 'zh' : 'en'
    }

    /** 插件生效语言：用户锁定了就用锁定的，否则跟随 DSH 语言设置。 */
    function activeLanguage() {
      const picked = settings.language
      return picked === 'zh' || picked === 'en' ? picked : detectedLanguage()
    }

    /** 发给 Host 的语言标记：auto 时把 DSH 的完整 locale 传下去，锁定后传锁定值。 */
    function promptLocale() {
      const picked = settings.language
      return picked === 'zh' || picked === 'en' ? picked : currentLocale()
    }

    // 语言变化（DSH 设置里切语言）时让所有文案组件重渲染；`t()` 本身每次调用都读最新设置。
    let langVersion = 0
    const langSubs = new Set()
    function publishLocaleChange() {
      langVersion += 1
      for (const fn of langSubs) {
        try { fn() } catch (err) { /* 订阅者出错不影响其他人 */ }
      }
    }
    function useLocaleClock() {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const fn = () => force((n) => n + 1)
        langSubs.add(fn)
        return () => { langSubs.delete(fn) }
      }, [])
      return langVersion
    }

    // ---------------------------------------------------------------- 文案

    const ZH_NESTED = {
      trigger: { label: '优化提示词', tip: { empty: '先输入一些内容', busy: '正在发送或排队中，稍后再试', chips: '草稿里有引用标签，改写会丢失标签' } },
      panel: {
        title: '提示词增强',
        channel: { rules: '本地规则增强', model: '模型增强' },
        status: { loading: '生成中…' },
        retryModel: '重试模型',
        model: { hint: '选择用于改写的模型', default: '默认模型', follow: '跟随默认', loading: '加载模型列表…', failed: '模型列表不可用', empty: '没有可用模型', retry: '重试', switched: '已切换模型，点“开始优化”用新模型改写。' },
        diff: {
          original: '原文',
          enhanced: '增强后',
          legend: '差异图例',
          'legend.add': '新增',
          'legend.del': '删除',
          'legend.equal': '未变',
        },
        context: {
          title: '读取的工作区上下文',
          file: '{path} · {lines} 行 · {tokens} tokens',
          total: '共 {files} 个文件 · {lines} 行 · {tokens} tokens',
          workspace: '工作区：{root}',
          source: { live: '当前会话', persisted: '历史会话' },
          truncated: '已达上限，清单为部分结果',
          skippedFiles: '跳过 {count} 个文件（越界、非文本或过大）',
          empty: '草稿中没有可匹配的文件',
          skip: {
            noSession: '未找到会话，未读取上下文',
            noWorkspace: '会话没有工作区，未读取上下文',
            searchFailed: '文件搜索失败，未读取上下文',
            readFailed: '文件读取失败，未读取上下文',
            budgetExhausted: '上下文预算不足，未纳入文件',
          },
          error: {
            awarenessDenied: '上下文访问被拒绝，已按无上下文继续',
            awarenessFailed: '上下文读取异常，已按无上下文继续',
          },
        },
        hover: { position: '≈ {file}:{line}（附近 ±3 行）' },
        confirm: { meta: '尚未调用模型', hint: '点“开始优化”才会调用模型改写；取消不会产生消耗。' },
        command: { label: '命令', note: '草稿开头有命令或引用：只优化它们后面的正文，前缀原样保留。' },
        action: { apply: '应用修改', regenerate: '重新生成', cancel: '取消', start: '开始优化', stop: '停止', close: '关闭' },
        applied: '已应用',
        undo: '撤销',
        note: { format: '补充输出格式', constraint: '增加约束条件', context: '补充背景上下文', length: '明确长度要求', style: '收紧语气与标点' },
        error: {
          timeout: '增强超时，请重试',
          offline: '无法连接模型服务',
          unauthorized: '当前账号未授权该模型',
          too_long: '草稿太长，暂不支持增强',
          model: '模型返回异常，请重试',
          unsupported: '当前环境未启用模型增强',
          generic: '增强失败',
          write: '写回草稿失败，请重试或重新生成',
        },
        conflict: '草稿在你确认前被修改过',
        conflictAction: { apply: '仍然应用', regenerate: '基于新文本重算', cancel: '取消' },
        settings: '提示词增强设置',
      },
      settings: {
        nav: '提示词增强',
        back: '返回',
        appearance: '基本外观',
        detail: '详细设置',
        fontLabel: '字号',
        fontHint: '“跟随界面”跟随 DSH 外观里的字体大小；紧凑/标准是固定两档。',
        fontFollow: '跟随界面',
        fontCompact: '紧凑',
        fontStandard: '标准',
        langLabel: '语言',
        langHint: '默认跟随 DSH 的语言设置；选择 CN 或 EN 后固定。',
        langFollow: '恢复跟随 DSH 语言',
        modeLabel: '增强方式',
        modeHint: '自动：先给规则结果，再请求模型，失败时降级；仅模型：只用模型；仅规则：完全不联网。',
        modeAuto: '自动',
        modeModel: '仅模型',
        modeRules: '仅规则',
        timeoutLabel: '请求超时',
        context: {
          title: '工作区上下文',
          enabledLabel: '读取工作区上下文',
          enabledHint: '只读当前会话工作区的文件（不写入、不改动）；读取清单会随结果展示，便于审计。',
          filesLabel: '最多文件数',
          files3: '3 个文件',
          files5: '5 个文件',
          files8: '8 个文件',
          linesLabel: '每文件行数',
          lines40: '40 行',
          lines80: '80 行',
          lines160: '160 行',
          tokensLabel: '总 token 上限',
          tokens400: '400 tokens',
          tokens800: '800 tokens',
          tokens1200: '1200 tokens',
        },
        debugLabel: '显示调试信息',
        debugHint: '在结果下方显示通道、耗时与调用链，排查问题时用。',
        reset: '恢复默认',
        resetHint: '字号、语言、增强方式、超时、调试开关与工作区上下文参数一起复位。',
      },
    }

    const EN_NESTED = {
      trigger: { label: 'Improve prompt', tip: { empty: 'Type something first', busy: 'Sending — try again in a moment', chips: 'Draft has reference chips that a rewrite would drop' } },
      panel: {
        title: 'Improve prompt',
        channel: { rules: 'Local rules', model: 'Model' },
        status: { loading: 'Improving…' },
        retryModel: 'Retry with model',
        model: { hint: 'Model used for rewriting', default: 'Default model', follow: 'Follow default', loading: 'Loading models…', failed: 'Model list unavailable', empty: 'No models available', retry: 'Retry', switched: 'Model switched; click Start to rewrite with it.' },
        diff: {
          original: 'Original',
          enhanced: 'Improved',
          legend: 'Diff legend',
          'legend.add': 'Added',
          'legend.del': 'Removed',
          'legend.equal': 'Unchanged',
        },
        context: {
          title: 'Workspace context',
          file: '{path} · {lines} lines · {tokens} tokens',
          total: '{files} files · {lines} lines · {tokens} tokens',
          workspace: 'Workspace: {root}',
          source: { live: 'Live session', persisted: 'Stored session' },
          truncated: 'Limit reached; the list is partial',
          skippedFiles: '{count} file(s) skipped (outside workspace, binary, or too large)',
          empty: 'No files matched the draft',
          skip: {
            noSession: 'No session found; context was not read',
            noWorkspace: 'The session has no workspace; context was not read',
            searchFailed: 'File search failed; context was not read',
            readFailed: 'File read failed; context was not read',
            budgetExhausted: 'Context budget too small; no files included',
          },
          error: {
            awarenessDenied: 'Context access was denied; continuing without context',
            awarenessFailed: 'Context reading failed; continuing without context',
          },
        },
        hover: { position: '≈ {file}:{line} (±3 lines)' },
        confirm: { meta: 'Model not called yet', hint: 'The model only runs after you click Start; cancelling costs nothing.' },
        command: { label: 'Command', note: 'The draft starts with a command or reference: only the text after it is rewritten, the prefix stays as is.' },
        action: { apply: 'Apply', regenerate: 'Regenerate', cancel: 'Cancel', start: 'Start', stop: 'Stop', close: 'Close' },
        applied: 'Applied',
        undo: 'Undo',
        note: { format: 'Added output format', constraint: 'Added constraints', context: 'Added context', length: 'Clarified length', style: 'Tightened wording' },
        error: {
          timeout: 'Enhancement timed out',
          offline: 'Model service unreachable',
          unauthorized: 'Model not authorized for this account',
          too_long: 'Draft too long to improve',
          model: 'The model returned an error',
          unsupported: 'Model enhancement is not enabled here',
          generic: 'Could not improve the prompt',
          write: 'Could not write to the draft. Try again or regenerate.',
        },
        conflict: 'The draft changed while you were reviewing',
        conflictAction: { apply: 'Apply anyway', regenerate: 'Recompute from the new text', cancel: 'Cancel' },
        settings: 'Prompt enhance settings',
      },
      settings: {
        nav: 'Prompt enhance',
        back: 'Back',
        appearance: 'Appearance',
        detail: 'Advanced',
        fontLabel: 'Font size',
        fontHint: '"Follow interface" tracks the font size set in DSH appearance; Compact/Standard are two fixed steps.',
        fontFollow: 'Follow interface',
        fontCompact: 'Compact',
        fontStandard: 'Standard',
        langLabel: 'Language',
        langHint: 'Follows the DSH language setting by default; picking CN or EN pins it.',
        langFollow: 'Follow DSH language',
        modeLabel: 'Enhancement',
        modeHint: 'Auto: rules first, then the model (falls back on failure). Model only: never use rules. Rules only: fully offline.',
        modeAuto: 'Auto',
        modeModel: 'Model only',
        modeRules: 'Rules only',
        timeoutLabel: 'Request timeout',
        context: {
          title: 'Workspace context',
          enabledLabel: 'Read workspace context',
          enabledHint: "Read-only: reads files from the current session's workspace (nothing is written or modified); the read list is shown with the result for auditing.",
          filesLabel: 'Max files',
          files3: '3 files',
          files5: '5 files',
          files8: '8 files',
          linesLabel: 'Lines per file',
          lines40: '40 lines',
          lines80: '80 lines',
          lines160: '160 lines',
          tokensLabel: 'Total token budget',
          tokens400: '400 tokens',
          tokens800: '800 tokens',
          tokens1200: '1200 tokens',
        },
        debugLabel: 'Show diagnostics',
        debugHint: 'Print the channel, timing, and call trace under the result.',
        reset: 'Reset to defaults',
        resetHint: 'Resets font size, language, enhancement mode, timeout, diagnostics, and workspace-context settings.',
      },
    }

    /**
     * 把嵌套文案摊平成 `panel.title` 这类点分 key。
     * locale 服务的 t(key) 是**扁平查表**（`dict[key]`），嵌套对象会查不到而回显 key 本身。
     */
    function flattenDict(dict, prefix = '', out = {}) {
      for (const [key, value] of Object.entries(dict)) {
        const full = prefix ? prefix + '.' + key : key
        if (value && typeof value === 'object') flattenDict(value, full, out)
        else out[full] = String(value)
      }
      return out
    }
    const ZH = flattenDict(ZH_NESTED)
    const EN = flattenDict(EN_NESTED)

    /**
     * 文案函数：优先用 locale 服务（随语言设置实时切换）；若服务的回退链里没有
     * 当前语言（例如 active='zh-CN' 而链上只有 en），用本地字典兜底，
     * 绝不把 `panel.title` 这种 key 原样显示给用户。
     */
    function makeT(serviceT) {
      return (key) => {
        const picked = settings.language
        if (picked === 'zh' || picked === 'en') {
          // 用户锁定了语言：直接用本地字典，忽略服务端的回退链。
          const forced = picked === 'zh' ? ZH : EN
          const other = picked === 'zh' ? EN : ZH
          return forced[key] ?? other[key] ?? key
        }
        let text
        try { text = serviceT(key) } catch (err) { text = undefined }
        if (typeof text === 'string' && text !== key) return text
        const zh = detectedLanguage() === 'zh'
        return (zh ? ZH[key] : EN[key]) ?? EN[key] ?? key
      }
    }

    // ---------------------------------------------------------------- 样式

    const CSS = `
/* 芯片：对齐 composer 工具行的原生控件（InputBar .select / StatsPills .pill）：
   28px 高、13/20 中等字重、无边框、8px 圆角、悬停与展开用 interactive-bg-hover。 */
.pe-trigger { display: inline-flex; align-items: center; gap: 6px; box-sizing: border-box;
  height: 28px; padding: 0 8px; flex: none;
  border: none; border-radius: var(--dsw-radius-sm); background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 13px; line-height: 20px; font-weight: 500;
  cursor: pointer; transition: background-color .12s ease, color .12s ease; }
.pe-trigger svg { width: 14px; height: 14px; flex: none; }
@media (hover: hover) {
  .pe-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
}
.pe-trigger[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.pe-trigger:disabled { opacity: .5; cursor: default; }
@container (max-width: 560px) { .pe-trigger .pe-label { display: none; } .pe-trigger { padding: 0 8px; } }

/* 浮层：复用原生菜单面板配方（TodoPanel / stat-dialog）：菜单底色 + 毛玻璃 +
   elevation 描边与阴影 + 16px 圆角，不再自绘边框和硬阴影。 */
.pe-popover { position: fixed; z-index: 40; box-sizing: border-box; display: flex; flex-direction: column;
  gap: 8px; padding: 10px 12px; overflow: auto; outline: none;
  border: 0; --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  /* 贴在输入卡片外侧的面板用实色底（--dsw-specific-menu 是给"浮在内容之上"的菜单用的半透明底，
     贴着输入框时会透出底下颜色，看起来发灰）。 */
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1)));
  box-shadow: var(--dsw-elevation-panel);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  font-family: var(--dsw-font-family); font-size: calc(13px * var(--pe-scale)); line-height: calc(20px * var(--pe-scale));
  color: var(--dsw-alias-label-primary); }
/* 字号跟随 DSH 外观：presenter 把 --dsh-content-font-size 写在 body 上，这里折算成缩放系数。 */
.pe-popover { --pe-scale: calc(var(--dsh-content-font-size, 15px) / 15); }
.pe-popover[data-pe-font='compact'] { --pe-scale: 0.88; }
.pe-popover[data-pe-font='standard'] { --pe-scale: 1; }
/* 面板底部：左下角齿轮 + 右侧动作按钮。 */
.pe-footer { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
.pe-footer > .pe-actions { flex: 1; justify-content: flex-end; }
.pe-gear { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; flex: none;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm); background: transparent;
  color: var(--dsw-alias-label-tertiary); cursor: pointer; }
@media (hover: hover) { .pe-gear:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }
.pe-gear[aria-pressed='true'] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
/* 设置页 */
.pe-settings { display: flex; flex-direction: column; gap: 6px; }
.pe-back { box-sizing: border-box; align-self: flex-start; display: inline-flex; align-items: center; height: 26px;
  padding: 0 6px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: calc(12px * var(--pe-scale)); cursor: pointer; }
@media (hover: hover) { .pe-back:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }
.pe-section { margin-top: 6px; color: var(--dsw-alias-label-tertiary); font-size: calc(11px * var(--pe-scale));
  line-height: 16px; font-weight: 500; letter-spacing: .02em; }
.pe-row { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; }
.pe-row-head { display: flex; align-items: center; gap: 8px; min-height: 26px; }
.pe-row-label { flex: 1; font-size: calc(13px * var(--pe-scale)); line-height: calc(20px * var(--pe-scale)); }
.pe-row-hint { color: var(--dsw-alias-label-tertiary); font-size: calc(11px * var(--pe-scale)); line-height: 16px; }
.pe-seg { display: inline-flex; align-items: center; gap: 2px; padding: 2px; flex: none;
  border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-interactive-bg-hover); }
.pe-seg-item { box-sizing: border-box; height: 22px; padding: 0 8px; border: 0; border-radius: calc(var(--dsw-radius-sm) - 2px);
  background: transparent; color: var(--dsw-alias-label-secondary); font: inherit;
  font-size: calc(12px * var(--pe-scale)); line-height: 18px; cursor: pointer; white-space: nowrap; }
@media (hover: hover) { .pe-seg-item:hover { color: var(--dsw-alias-label-primary); } }
.pe-seg-on { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-stroke); }
.pe-check { width: 14px; height: 14px; margin: 0; accent-color: var(--dsw-alias-state-business-primary); }
.pe-status { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pe-status-title { font-size: calc(13px * var(--pe-scale)); line-height: calc(20px * var(--pe-scale)); font-weight: 500; }
.pe-status-title svg { width: 14px; height: 14px; vertical-align: -2px; margin-right: 4px; }
.pe-status-meta { color: var(--dsw-alias-label-tertiary); font-size: calc(12px * var(--pe-scale)); flex: 1; }
/* 面板本体：定位上下文（下拉菜单相对它绝对定位）+ 统一 8px 间距。 */
.pe-panel { position: relative; display: flex; flex-direction: column; gap: 8px; }
.pe-model { position: relative; }
.pe-model-btn { box-sizing: border-box; display: inline-flex; align-items: center; gap: 4px; max-width: 220px;
  height: 22px; padding: 0 6px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }
@media (hover: hover) { .pe-model-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }
.pe-model-btn[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.pe-model-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pe-model-menu { position: absolute; z-index: 50; top: calc(100% + 4px); right: 0; min-width: 200px; max-width: 280px;
  max-height: 260px; overflow: auto; display: flex; flex-direction: column; gap: 2px; padding: 4px; border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md);
  background: var(--dsw-specific-menu); -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter);
  backdrop-filter: var(--dsw-menu-backdrop-filter); box-shadow: var(--dsw-elevation-panel); }
.pe-model-empty { display: flex; align-items: center; gap: 8px; padding: 6px 8px;
  color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.pe-model-retry { margin-left: auto; border: 0; background: none; padding: 0; font: inherit; font-size: 12px;
  cursor: pointer; color: var(--dsw-alias-state-business-primary); }
.pe-model-retry:hover { text-decoration: underline; }
.pe-model-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 8px; border: 0;
  border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 18px; text-align: left; cursor: pointer; }
@media (hover: hover) { .pe-model-item:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.pe-model-item-on { background: var(--dsw-alias-interactive-bg-hover); }
.pe-model-item-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pe-model-check { color: var(--dsw-alias-state-business-primary); font-size: 12px; }
.pe-link { border: 0; background: none; padding: 0; font: inherit; font-size: 12px; cursor: pointer;
  color: var(--dsw-alias-state-business-primary); }
.pe-link:hover { text-decoration: underline; }
.pe-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.pe-chip { padding: 1px 8px; font-size: calc(11px * var(--pe-scale)); line-height: 16px; border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); }
.pe-diff-label { font-size: calc(11px * var(--pe-scale)); line-height: 16px; font-weight: 500; color: var(--dsw-alias-label-tertiary); margin-bottom: 2px; }
.pe-block { white-space: pre-wrap; overflow-wrap: anywhere; overflow: auto; padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1); line-height: 1.6;
  /* 跟随「外观 → 字体大小」：DSH 把正文字号写在 body 的 --dsh-content-font-size 上，草稿本身属于内容。 */
  font-size: calc(15px * var(--pe-scale)); }
.pe-block-original { color: var(--dsw-alias-label-tertiary); max-height: 12em; }
.pe-block-enhanced { max-height: 16em; }
.pe-actions { display: flex; justify-content: flex-end; gap: 8px; }
.pe-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
  height: 28px; padding: 0 12px; font: inherit; font-size: calc(13px * var(--pe-scale)); line-height: calc(20px * var(--pe-scale)); cursor: pointer;
  border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md);
  background: transparent; color: var(--dsw-alias-label-primary); }
@media (hover: hover) { .pe-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.pe-btn:disabled { opacity: .5; cursor: default; }
.pe-btn-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground); }
@media (hover: hover) { .pe-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); } }
.pe-error { color: var(--dsw-alias-state-error-primary); }
.pe-muted { color: var(--dsw-alias-label-tertiary); font-size: calc(12px * var(--pe-scale)); }
.pe-applied { color: var(--dsw-alias-state-success-primary); }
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
`

    // ---------------------------------------------------------------- 组件

    /** 原生风格的单色火花图标（替代 emoji，跟随 currentColor 与字号）。 */
    function SparkIcon() {
      return h('svg', { viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M6.9 2.1l1.1 3 3 1.1-3 1.1-1.1 3-1.1-3-3-1.1 3-1.1 1.1-3z',
          fill: 'currentColor',
        }),
        h('path', {
          d: 'M12.3 9.5l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55.55-1.45z',
          fill: 'currentColor',
          fillOpacity: '0.7',
        }),
      )
    }

    function EnhanceTrigger(props) {
      const { t, useInput, inputActions, sessionId } = props
      // 语言设置变化 / DSH 切换语言时，芯片文案要跟着重渲染。
      useSettings()
      useLocaleClock()
      const draft = useInput((s) => s.draft)
      const phase = useInput((s) => s.phase)
      const rev = useInput((s) => s.draftRev)
      const occurrences = useInput((s) => s.occurrences)
      const claimToken = useInput((s) => (s.claim && s.claim.token) || '')
      const claimName = useInput((s) => (s.claim && s.claim.name) || '')
      const [open, setOpen] = React.useState(false)
      const [wasOpen, setWasOpen] = React.useState(false)
      const btnRef = React.useRef(null)

      // 命令模式：草稿以 `/goal`、`/plan` 等命令芯片开头时，DSH 会把 phase 置为 claimed；
      // 这里只优化命令后面的正文，写回时保留命令芯片。命令名只从 claim.name 解析。
      const view = analyzeDraft({ draft, phase, claimToken, claimName, occurrences })
      const disabledReason = view.kind === 'command' || view.kind === 'plain'
        ? ''
        : view.reason === 'empty'
          ? t('trigger.tip.empty')
          : view.reason === 'chips'
            ? t('trigger.tip.chips')
            : t('trigger.tip.busy')

      // 关闭后把焦点还给芯片
      React.useEffect(() => {
        if (wasOpen && !open && btnRef.current) btnRef.current.focus()
        setWasOpen(open)
      }, [open])

      return h(React.Fragment, null,
        h('button', {
          ref: btnRef,
          type: 'button',
          className: 'pe-trigger',
          disabled: Boolean(disabledReason),
          title: disabledReason || (t('trigger.label') + ' · ' + BUILD),
          'aria-label': t('trigger.label'),
          'aria-expanded': open,
          'aria-haspopup': 'dialog',
          onClick: () => { if (!disabledReason) setOpen((v) => !v) },
        },
          h(SparkIcon),
          h('span', { className: 'pe-label' }, t('trigger.label')),
        ),
        open ? h(EnhancePopover, {
          t, useInput, inputActions, draft, rev, phase, occurrences, claimToken, claimName, sessionId, anchorRef: btnRef, onClose: () => setOpen(false),
        }) : null,
      )
    }

    function useAnchoredStyle(anchorRef, popRef, open) {
      const [style, setStyle] = React.useState(null)

      React.useEffect(() => {
        if (!open) return undefined
        const place = () => {
          const el = anchorRef.current
          if (!el) return
          // 锚定整张输入卡片：面板只出现在卡片外侧（下方优先，放不下再翻到上方），
          // 保证任何时候都不会压住正在输入的草稿。
          const card = el.closest('[data-composer-card]') || el
          const r = card.getBoundingClientRect()
          const gap = 8
          const margin = 8
          const width = Math.max(280, Math.min(r.width, 640, window.innerWidth - margin * 2))
          const spaceBelow = window.innerHeight - r.bottom - gap - margin
          const spaceAbove = r.top - gap - margin
          const preferBelow = spaceBelow >= 200
          const maxHeight = Math.max(160, Math.min(480, preferBelow ? spaceBelow : spaceAbove))
          const measured = popRef.current ? popRef.current.offsetHeight : 0
          const height = Math.min(measured || maxHeight, maxHeight)
          const top = preferBelow ? r.bottom + gap : r.top - gap - height
          const left = Math.max(margin, Math.min(r.left, window.innerWidth - width - margin))
          setStyle({
            position: 'fixed',
            left,
            top: Math.max(margin, top),
            width,
            maxHeight,
          })
        }
        place()
        const ro = typeof ResizeObserver !== 'undefined' && popRef.current ? new ResizeObserver(place) : null
        if (ro) ro.observe(popRef.current)
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        return () => {
          if (ro) ro.disconnect()
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        }
      }, [open])

      return style
    }

    function EnhancePopover(props) {
      const { t, useInput, inputActions, draft, rev, phase, occurrences, claimToken, claimName, sessionId, anchorRef, onClose } = props
      const ref = React.useRef(null)
      const style = useAnchoredStyle(anchorRef, ref, true)
      // 外观：主题切换时浮层重渲染，把 color-scheme 同步给原生滚动条/控件。
      const look = useAppearance()
      const conf = useSettings()
      useLocaleClock()

      React.useEffect(() => {
        if (ref.current) ref.current.focus()
      }, [])

      React.useEffect(() => {
        const onDown = (e) => {
          const panel = ref.current
          const anchor = anchorRef.current
          if (!panel) return
          if (panel.contains(e.target) || (anchor && anchor.contains(e.target))) return
          onClose()
        }
        document.addEventListener('mousedown', onDown)
        return () => document.removeEventListener('mousedown', onDown)
      }, [onClose])

      return createPortal(
        h('div', {
          ref,
          className: 'pe-popover',
          role: 'dialog',
          'aria-label': t('panel.title'),
          'data-pe-scheme': look.colorScheme,
          'data-pe-font': conf.fontSize,
          tabIndex: -1,
          style: Object.assign({ colorScheme: look.colorScheme }, style || { position: 'fixed', left: 0, top: 0, visibility: 'hidden' }),
          onKeyDown: (e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              onClose()
            }
          },
        },
          h(EnhancePanel, { t, useInput, inputActions, draft, rev, phase, occurrences, claimToken, claimName, sessionId, onClose }),
        ),
        document.body,
      )
    }

    function EnhancePanel(props) {
      const { t, inputActions, draft, rev, phase, occurrences, claimToken, claimName, sessionId, onClose } = props
      const conf = useSettings()
      const [view, setView] = React.useState('enhance')
      const [state, setState] = React.useState({ kind: 'confirm' })
      const [started, setStarted] = React.useState(false)
      const [gen, setGen] = React.useState(0)
      const [mode, setMode] = React.useState(() => normalizeSettings(readSettings()).mode)
      const [choice, setChoice] = React.useState(() => readStoredModel())
      const [catalog, setCatalog] = React.useState({ kind: 'idle', models: [], default: null })
      const [catalogAttempt, setCatalogAttempt] = React.useState(0)
      const catalogLoadedRef = React.useRef(false)
      const [picker, setPicker] = React.useState(false)
      // 切换模型后给用户一句提示：本次不会自动重跑，点"开始优化"才消耗 token。
      const [switched, setSwitched] = React.useState(false)
      const abortRef = React.useRef(null)
      // 草稿形态：普通文本 / 命令前缀 + 正文。打开面板与"重新生成"各取一次快照。
      const draftView = analyzeDraft({ draft, phase, claimToken, claimName, occurrences })
      const snapRef = React.useRef({ text: draft, rev, view: draftView, sessionId })
      const appliedRef = React.useRef(null)
      // 工作区感知参数：一次构造，随每次模型请求发送；关闭时不带 sessionId。
      const awareness = {
        enabled: conf.awareness === 'on',
        maxFiles: conf.contextFiles,
        maxLinesPerFile: conf.contextLines,
        maxTokens: conf.contextTokens,
      }

      /** 写回：命令模式只替换正文区间（保留命令芯片），普通模式整段替换。 */
      const writeBack = (target, snap, draftRev) => {
        const plan = planWrite(snap, target, draftRev)
        if (!plan) return false
        if (plan.mode === 'insert') return inputActions.insertText(plan.text, plan.span)
        inputActions.setDraft(plan.text)
        return true
      }

      /** 面板里展示的"增强后"全文：命令模式要把前缀拼回去。 */
      const compose = (snap, body) => (snap.view.kind === 'command' ? snap.view.prefix + body : body)

      /**
       * 冲突判定只看"正文"：DSH 会为了规范化命令芯片/引用节点推进 `draftRev`，
       * 此时文本本身没变，按 revision 判定会误报"草稿被修改过"。
       */
      const snapBody = bodyOf(snapRef.current.view)
      const draftChanged = state.kind !== 'applied' && bodyOf(draftView) !== snapBody

      React.useEffect(() => {
        if (!started) return undefined
        const ctrl = new AbortController()
        abortRef.current = ctrl
        let alive = true
        const accept = (res) => {
          if (!alive || ctrl.signal.aborted || appliedRef.current) return
          setState({ kind: 'preview', res })
        }
        enhance({
          text: snapRef.current.view.body,
          locale: promptLocale(),
          mode,
          selection: choice,
          timeoutMs: conf.timeoutSec * 1000,
          signal: ctrl.signal,
          // 关闭工作区感知时不发送 sessionId（也不发空串）。
          sessionId: awareness.enabled ? snapRef.current.sessionId : undefined,
          awareness,
          commandName: snapRef.current.view.commandName,
          onPartial: accept,
        }).then(accept).catch((err) => {
          trace('panel:catch:' + ((err && err.code) || 'generic'))
          if (!alive || ctrl.signal.aborted || (err && err.code === 'aborted')) return
          setState({
            kind: 'error',
            code: (err && err.code) || 'generic',
            detail: String((err && (err.message || err)) || '').slice(0, 200),
          })
        })
        return () => {
          alive = false
          ctrl.abort()
        }
      }, [gen, mode, started, conf.timeoutSec])

      // 打开选择器时才拉目录，避免每次展开面板都多一个请求。
      // 依赖里**不能**放 catalog.kind：effect 自己会把它改成 loading，那样会立刻触发清理 → abort，
      // 请求永远停在"加载模型列表…"（2026-12-05 真机复现）。用 ref 记录是否已成功，失败可手动重试。
      React.useEffect(() => {
        if (!picker || catalogLoadedRef.current) return undefined
        if (!httpChannelAvailable()) {
          setCatalog({ kind: 'error', models: [], default: null })
          return undefined
        }
        const ctrl = new AbortController()
        setCatalog({ kind: 'loading', models: [], default: null })
        fetchModels(ctrl.signal)
          .then((data) => {
            if (ctrl.signal.aborted) return
            catalogLoadedRef.current = true
            setCatalog({ kind: 'ready', models: data.models, default: data.default })
            // 记住的模型如果已从目录消失（换了 provider 或下线），回落到默认模型。
            setChoice((prev) => {
              if (!prev) return prev
              const alive = data.models.some((m) => m.provider === prev.provider && m.model === prev.model)
              if (alive) return prev
              storeModel(null)
              return null
            })
          })
          .catch((err) => {
            if (ctrl.signal.aborted || (err && err.code === 'aborted')) return
            setCatalog({ kind: 'error', models: [], default: null })
          })
        return () => ctrl.abort()
      }, [picker, catalogAttempt])

      const reloadCatalog = () => {
        catalogLoadedRef.current = false
        setCatalog({ kind: 'idle', models: [], default: null })
        setCatalogAttempt((n) => n + 1)
      }

      // 点击选择器以外的地方收起它（不关闭整个面板）。
      React.useEffect(() => {
        if (!picker) return undefined
        const onDown = (event) => {
          const node = event.target
          if (node && node.closest && node.closest('.pe-model')) return
          setPicker(false)
        }
        document.addEventListener('mousedown', onDown, true)
        return () => document.removeEventListener('mousedown', onDown, true)
      }, [picker])

      const pickModel = (value) => {
        setPicker(false)
        setChoice(value)
        storeModel(value)
        setSwitched(true)
        if (abortRef.current) abortRef.current.abort()
        appliedRef.current = null
        setStarted(false)
        setState({ kind: 'confirm' })
      }

      const modelLabel = choice && choice.name
        ? choice.name
        : (catalog.default && catalog.models.some((m) => m.provider === catalog.default.provider && m.model === catalog.default.model)
            ? catalog.models.find((m) => m.provider === catalog.default.provider && m.model === catalog.default.model).name
            : t('panel.model.default'))

      const modelProps = {
        t,
        label: modelLabel,
        open: picker,
        onToggle: () => setPicker((v) => !v),
        catalog,
        choice,
        onPick: pickModel,
        onRetry: reloadCatalog,
      }

      // 已应用后 5s 关闭面板（撤销窗口结束）
      React.useEffect(() => {
        if (state.kind !== 'applied') return undefined
        const id = setTimeout(() => onClose(), UNDO_TTL)
        return () => clearTimeout(id)
      }, [state.kind, onClose])

      const applyNow = () => {
        if (state.kind !== 'preview') return
        // 只比正文：命令芯片/引用被 DSH 规范化时会推进 draftRev，但文本没变。
        const stale = bodyOf(draftView) !== snapBody || (draftView.kind === 'plain' && phase !== 'plain')
        if (stale) {
          setState({ kind: 'conflict', res: state.res })
          return
        }
        const fresh = { text: draft, rev, view: draftView }
        if (!writeBack(state.res.text, fresh, rev)) {
          // 文本没变却写不进去：编辑器拒绝（revision 失配 / 被冻结），不是"草稿被改过"。
          setState({ kind: 'error', code: 'write', detail: 'write-back rejected: rev=' + rev + ' phase=' + phase + ' kind=' + draftView.kind })
          return
        }
        appliedRef.current = {
          before: draft,
          after: compose(fresh, state.res.text),
          snap: fresh,
        }
        if (abortRef.current) abortRef.current.abort()
        setState({ kind: 'applied', res: state.res })
      }

      const applyAnyway = () => {
        if (!state.res) return
        const snap = { text: draft, rev, view: draftView }
        if (!writeBack(state.res.text, snap)) {
          setState({ kind: 'error', code: 'write', detail: 'write-back rejected: rev=' + rev + ' phase=' + phase + ' kind=' + draftView.kind })
          return
        }
        appliedRef.current = {
          before: draft,
          after: compose(snap, state.res.text),
          snap,
        }
        setState({ kind: 'applied', res: state.res })
      }

      const regenerate = () => {
        appliedRef.current = null
        snapRef.current = { text: draft, rev, view: draftView, sessionId }
        setState({ kind: 'loading' })
        setGen((n) => n + 1)
      }

      const retryModel = () => {
        appliedRef.current = null
        setMode('model')
        setState({ kind: 'loading' })
        setGen((n) => n + 1)
      }

      const undo = () => {
        const applied = appliedRef.current
        if (!applied) return
        const settled = applied.snap.view.kind === 'command' ? phase === 'claimed' : phase === 'plain'
        if (draft !== applied.after || !settled) return
        // 撤销时草稿里是"改写后"的正文，区间要按当前草稿重新算，不能复用改写前的快照区间。
        const plan = planWrite({ text: draft, rev, view: draftView }, applied.snap.view.body, rev)
        if (plan && plan.mode === 'insert') inputActions.insertText(plan.text, plan.span)
        else inputActions.setDraft(applied.before)
        appliedRef.current = null
        onClose()
      }

      const canUndo = Boolean(appliedRef.current) && draft === appliedRef.current.after
        && (appliedRef.current.snap.view.kind === 'command' ? phase === 'claimed' : phase === 'plain')

      // 第一步：只确认是否优化，不调用模型（避免空耗 token）。
      const startNow = () => {
        setStarted(true)
        setState({ kind: 'loading' })
      }

      // 齿轮入口：在浮层内切到插件设置页（DSH 没有公开 API 能代开设置弹窗）。
      if (view === 'settings') {
        return h('div', { className: 'pe-panel' },
          h(SettingsView, { t, backable: true, onBack: () => setView('enhance') }),
        )
      }

      const panelFooter = (actions) =>
        h('div', { className: 'pe-footer' },
          h(GearButton, { t, onClick: () => setView('settings') }),
          actions,
        )

      if (state.kind === 'confirm') {
        return h('div', { className: 'pe-panel' },
          h(StatusRow, { t, state, model: modelProps }),
          switched ? h('div', { className: 'pe-muted', style: { fontSize: 12 } }, t('panel.model.switched')) : null,
          h('div', { className: 'pe-diff-label' }, t('panel.diff.original')),
          h('div', { className: 'pe-block pe-block-original' }, snapRef.current.text),
          snapRef.current.view.kind === 'command'
            ? h('div', { className: 'pe-muted', style: { fontSize: 12, marginTop: 6 } }, t('panel.command.note'))
            : null,
          h('div', { className: 'pe-muted', style: { fontSize: 12, marginTop: 6 } }, t('panel.confirm.hint')),
          panelFooter(h('div', { className: 'pe-actions' },
            h('button', { type: 'button', className: 'pe-btn', onClick: onClose }, t('panel.action.cancel')),
            h('button', { type: 'button', className: 'pe-btn pe-btn-primary', onClick: startNow }, t('panel.action.start')),
          )),
        )
      }

      return h('div', { className: 'pe-panel' },
        h(StatusRow, {
          t,
          state,
          model: modelProps,
          canUndo,
          onRetryModel: retryModel,
          onStop: () => {
            if (abortRef.current) abortRef.current.abort()
            onClose()
          },
        }),
        state.kind === 'preview' ? h(Notes, { t, notes: state.res.notes }) : null,
        snapRef.current.view.kind === 'command' && (state.kind === 'preview' || state.kind === 'loading')
          ? h('div', { className: 'pe-muted', style: { fontSize: 12 } }, t('panel.command.note'))
          : null,
        state.kind === 'preview' || state.kind === 'conflict'
          ? h(Diff, {
            t,
            before: snapRef.current.view.body,
            after: state.res.text,
            symbols: state.res.symbols || [],
          })
          : null,
        // 审计清单放在 diff 之后：先看改了什么，再看读了哪些文件。
        (state.kind === 'preview' || state.kind === 'conflict') && (state.res.context || state.res.command)
          ? h(ContextList, { t, context: state.res.context, command: state.res.command })
          : null,
        state.kind === 'loading' ? h('div', { className: 'pe-muted' }, t('panel.status.loading')) : null,
        state.kind === 'error' && state.detail
          ? h('div', { className: 'pe-muted', style: { fontSize: 11, wordBreak: 'break-word' } }, state.detail)
          : null,
        // 诊断行：默认隐藏；设置里打开「显示调试信息」或页面地址带 #pe-debug 时显示。
        (SHOW_DEBUG || conf.debug) && state.kind === 'preview' && state.res.debug
          ? h('div', { className: 'pe-muted', style: { fontSize: 11, wordBreak: 'break-word' } },
            'debug: ch=' + state.res.channel
            + ' protocol=' + state.res.debug.protocol
            + ' fetch=' + state.res.debug.fetch
            + ' remote=' + state.res.debug.remote
            + ' host=' + state.res.debug.host
            + ' trace=' + (state.res.debug.trace || []).join('>'))
          : null,
        panelFooter(h(Actions, {
          t,
          state,
          canUndo,
          draftChanged,
          onApply: applyNow,
          onRegenerate: regenerate,
          onCancel: onClose,
          onUndo: undo,
          onApplyAnyway: applyAnyway,
        })),
      )
    }

    // 左下角小齿轮：齿轮入口与「设置 → 提示词增强」共用同一个 SettingsView。
    function GearButton({ t, onClick }) {
      return h('button', {
        type: 'button',
        className: 'pe-gear',
        title: t('panel.settings'),
        'aria-label': t('panel.settings'),
        onClick,
      },
        h('svg', {
          viewBox: '0 0 24 24',
          width: 14,
          height: 14,
          'aria-hidden': true,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
          h('circle', { cx: 12, cy: 12, r: 3 }),
          h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z' }),
        ),
      )
    }

    function SettingsSeg({ value, options, onChange }) {
      return h('div', { className: 'pe-seg', role: 'group' },
        options.map((option) => h('button', {
          key: option.value,
          type: 'button',
          className: 'pe-seg-item' + (option.value === value ? ' pe-seg-on' : ''),
          'aria-pressed': option.value === value ? 'true' : 'false',
          onClick: () => onChange(option.value),
        }, option.label)),
      )
    }

    function SettingRow({ label, hint, control }) {
      return h('div', { className: 'pe-row' },
        h('div', { className: 'pe-row-head' },
          h('span', { className: 'pe-row-label' }, label),
          control,
        ),
        hint ? h('div', { className: 'pe-row-hint' }, hint) : null,
      )
    }

    const FONT_OPTIONS = [
      { value: 'follow', labelKey: 'settings.fontFollow' },
      { value: 'compact', labelKey: 'settings.fontCompact' },
      { value: 'standard', labelKey: 'settings.fontStandard' },
    ]
    const MODE_OPTIONS = [
      { value: 'auto', labelKey: 'settings.modeAuto' },
      { value: 'model', labelKey: 'settings.modeModel' },
      { value: 'rules', labelKey: 'settings.modeRules' },
    ]
    const TIMEOUT_OPTIONS = [
      { value: 10, label: '10 s' },
      { value: 20, label: '20 s' },
      { value: 30, label: '30 s' },
    ]
    // 语言选项卡只有 CN / EN 两项（跟随 DSH 由设置项的 `language:'auto'` 表达，不占一个选项）。
    const LANGUAGE_OPTIONS = [
      { value: 'zh', label: 'CN' },
      { value: 'en', label: 'EN' },
    ]
    // 工作区上下文三档预算；键名与契约 §5 固定，值由 normalizeSettings 白名单校验。
    const CONTEXT_FILE_OPTIONS = [
      { value: 3, labelKey: 'settings.context.files3' },
      { value: 5, labelKey: 'settings.context.files5' },
      { value: 8, labelKey: 'settings.context.files8' },
    ]
    const CONTEXT_LINE_OPTIONS = [
      { value: 40, labelKey: 'settings.context.lines40' },
      { value: 80, labelKey: 'settings.context.lines80' },
      { value: 160, labelKey: 'settings.context.lines160' },
    ]
    const CONTEXT_TOKEN_OPTIONS = [
      { value: 400, labelKey: 'settings.context.tokens400' },
      { value: 800, labelKey: 'settings.context.tokens800' },
      { value: 1200, labelKey: 'settings.context.tokens1200' },
    ]

    function SettingsView({ t, backable, onBack }) {
      const conf = useSettings()
      useLocaleClock()
      const localize = (options) => options.map((o) => (o.labelKey ? { value: o.value, label: t(o.labelKey) } : o))
      return h('div', { className: 'pe-settings' },
        backable
          ? h('button', { type: 'button', className: 'pe-back', onClick: onBack }, '← ' + t('settings.back'))
          : null,
        h('div', { className: 'pe-section' }, t('settings.appearance')),
        h(SettingRow, {
          label: t('settings.fontLabel'),
          hint: t('settings.fontHint'),
          control: h(SettingsSeg, {
            value: conf.fontSize,
            onChange: (value) => updateSettings({ fontSize: value }),
            options: localize(FONT_OPTIONS),
          }),
        }),
        h(SettingRow, {
          label: t('settings.langLabel'),
          hint: t('settings.langHint'),
          control: h(SettingsSeg, {
            // 选项卡只有 CN / EN 两项；`auto` 时高亮 DSH 当前语言，手动选择即锁定。
            value: activeLanguage(),
            onChange: (value) => updateSettings({ language: value }),
            options: LANGUAGE_OPTIONS,
          }),
        }),
        conf.language !== 'auto'
          ? h('div', { className: 'pe-row' },
            h('button', {
              type: 'button',
              className: 'pe-link pe-lang-follow',
              onClick: () => updateSettings({ language: 'auto' }),
            }, t('settings.langFollow')),
          )
          : null,
        h('div', { className: 'pe-section' }, t('settings.detail')),
        h(SettingRow, {
          label: t('settings.modeLabel'),
          hint: t('settings.modeHint'),
          control: h(SettingsSeg, {
            value: conf.mode,
            onChange: (value) => updateSettings({ mode: value }),
            options: localize(MODE_OPTIONS),
          }),
        }),
        h(SettingRow, {
          label: t('settings.timeoutLabel'),
          control: h(SettingsSeg, {
            value: conf.timeoutSec,
            onChange: (value) => updateSettings({ timeoutSec: value }),
            options: TIMEOUT_OPTIONS,
          }),
        }),
        h(SettingRow, {
          label: t('settings.debugLabel'),
          hint: t('settings.debugHint'),
          control: h('input', {
            type: 'checkbox',
            className: 'pe-check',
            checked: conf.debug,
            onChange: (e) => updateSettings({ debug: Boolean(e.target.checked) }),
          }),
        }),
        h('div', { className: 'pe-section' }, t('settings.context.title')),
        h(SettingRow, {
          label: t('settings.context.enabledLabel'),
          hint: t('settings.context.enabledHint'),
          control: h('input', {
            type: 'checkbox',
            className: 'pe-check',
            checked: conf.awareness === 'on',
            onChange: (e) => updateSettings({ awareness: e.target.checked ? 'on' : 'off' }),
          }),
        }),
        conf.awareness === 'on'
          ? h(React.Fragment, null,
            h(SettingRow, {
              label: t('settings.context.filesLabel'),
              control: h(SettingsSeg, {
                value: conf.contextFiles,
                onChange: (value) => updateSettings({ contextFiles: value }),
                options: localize(CONTEXT_FILE_OPTIONS),
              }),
            }),
            h(SettingRow, {
              label: t('settings.context.linesLabel'),
              control: h(SettingsSeg, {
                value: conf.contextLines,
                onChange: (value) => updateSettings({ contextLines: value }),
                options: localize(CONTEXT_LINE_OPTIONS),
              }),
            }),
            h(SettingRow, {
              label: t('settings.context.tokensLabel'),
              control: h(SettingsSeg, {
                value: conf.contextTokens,
                onChange: (value) => updateSettings({ contextTokens: value }),
                options: localize(CONTEXT_TOKEN_OPTIONS),
              }),
            }),
          )
          : null,
        h('div', { className: 'pe-row' },
          h('button', { type: 'button', className: 'pe-btn', onClick: () => resetSettings() }, t('settings.reset')),
          h('span', { className: 'pe-row-hint' }, t('settings.resetHint')),
        ),
      )
    }

    function StatusRow(props) {
      const { t, state, model, onRetryModel, onStop } = props
      const res = state.res
      const label = res
        ? (res.channel === 'model' ? t('panel.channel.model') : t('panel.channel.rules'))
        : state.kind === 'confirm'
          ? t('panel.confirm.meta')
          : state.kind === 'error'
            ? t('panel.error.' + (ERROR_CODES.has(state.code) ? state.code : 'generic'))
            : t('panel.status.loading')
      const meta = res ? label + ' · ' + res.elapsedMs + ' ms' : label
      const degraded = Boolean(res && res.channel === 'rules' && res.degraded)
      const loading = state.kind === 'loading'
      const degradedTitle = degraded && res.degradedCode
        ? t('panel.error.' + (ERROR_CODES.has(res.degradedCode) ? res.degradedCode : 'generic'))
        : undefined

      return h('div', { className: 'pe-status' },
        h('span', { className: 'pe-status-title' }, h(SparkIcon), t('panel.title')),
        h('span', { className: 'pe-status-meta' }, meta + ' · ' + BUILD),
        model ? h('div', { className: 'pe-model' },
          h(ModelControl, model),
          model.open ? h(ModelMenu, { t, catalog: model.catalog, choice: model.choice, onPick: model.onPick, onRetry: model.onRetry }) : null,
        ) : null,
        loading ? h('button', { type: 'button', className: 'pe-link', onClick: onStop }, t('panel.action.stop')) : null,
        degraded ? h('button', { type: 'button', className: 'pe-link', title: degradedTitle, onClick: onRetryModel }, t('panel.retryModel')) : null,
      )
    }

    /** 右上角的模型选择按钮：显示当前模型名，点击展开目录。 */
    function ModelControl({ t, label, open, onToggle }) {
      return h('button', {
        type: 'button',
        className: 'pe-model-btn',
        'aria-expanded': open ? 'true' : 'false',
        'aria-haspopup': 'listbox',
        title: t('panel.model.hint'),
        onClick: onToggle,
      },
        h('span', { className: 'pe-model-name' }, label),
        h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
          h('path', { d: 'M4 6.5 8 10.5 12 6.5', stroke: 'currentColor', strokeWidth: '1.5', strokeLinecap: 'round', strokeLinejoin: 'round' })),
      )
    }

    /** 模型下拉：状态只有 idle，目录由面板在展开时拉取。 */
    function ModelMenu({ t, catalog, choice, onPick, onRetry }) {
      const items = catalog.kind === 'ready' ? catalog.models : []
      const follow = !choice
      const failed = catalog.kind === 'error'
      const emptyText = failed
        ? t('panel.model.failed')
        : catalog.kind === 'ready'
          ? (items.length === 0 ? t('panel.model.empty') : null)
          : t('panel.model.loading')
      return h('div', { className: 'pe-model-menu', role: 'listbox', 'aria-label': t('panel.model.hint') },
        emptyText
          ? h('div', { className: 'pe-model-empty' },
              h('span', null, emptyText),
              failed ? h('button', { type: 'button', className: 'pe-model-retry', onClick: onRetry }, t('panel.model.retry')) : null,
            )
          : null,
        catalog.kind === 'ready'
          ? h('button', {
              type: 'button', role: 'option', 'aria-selected': follow ? 'true' : 'false',
              className: 'pe-model-item' + (follow ? ' pe-model-item-on' : ''),
              onClick: () => onPick(null),
            },
            h('span', { className: 'pe-model-item-name' }, t('panel.model.follow')),
            follow ? h('span', { className: 'pe-model-check' }, '✓') : null,
          )
          : null,
        items.map((m) => {
          const selected = Boolean(choice && choice.provider === m.provider && choice.model === m.model)
          return h('button', {
            key: m.provider + '/' + m.model,
            type: 'button', role: 'option', 'aria-selected': selected ? 'true' : 'false',
            className: 'pe-model-item' + (selected ? ' pe-model-item-on' : ''),
            onClick: () => onPick({ provider: m.provider, model: m.model, name: m.name }),
          },
            h('span', { className: 'pe-model-item-name' }, m.name),
            selected ? h('span', { className: 'pe-model-check' }, '✓') : null,
          )
        }),
      )
    }

    function Notes({ t, notes }) {
      if (!notes || notes.length === 0) return null
      const iconOf = (kind) => (kind === 'style' ? '~' : '+')
      return h('div', { className: 'pe-chips' },
        notes.map((note, i) => h('span', { key: note.id + ':' + i, className: 'pe-chip' },
          iconOf(note.kind) + ' ' + t(note.label),
        )),
      )
    }

    // ---------------------------------------------------------------- 感知附件

    /** 模板占位替换：`{name}` 用 vars[name] 替换；未知占位保留原样。 */
    function interpolate(template, vars) {
      const source = String(template == null ? '' : template)
      return source.replace(/\{(\w+)\}/g, (match, key) => (
        vars && Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match
      ))
    }

    /** 悬浮提示的位置文案：`≈ file:line（附近 ±3 行）`。 */
    function positionLabel(t, symbol) {
      return interpolate(t('panel.hover.position'), { file: symbol.file, line: symbol.line })
    }

    function isSymbolChar(ch) {
      return /^[A-Za-z0-9_$]$/.test(ch)
    }

    /**
     * 把文本切成普通文本 / 符号片段（整词匹配，长名优先）。
     * `seen` 由调用方整块创建，保证同一 symbol 只第一个出现带 title。
     */
    function matchSymbols(text, symbols, seen) {
      const source = String(text == null ? '' : text)
      const out = []
      const byName = new Map()
      for (const symbol of Array.isArray(symbols) ? symbols : []) {
        if (!symbol || typeof symbol.name !== 'string' || !symbol.name) continue
        if (symbol.kind !== 'function' && symbol.kind !== 'variable' && symbol.kind !== 'class') continue
        if (typeof symbol.file !== 'string' || !symbol.file) continue
        if (!Number.isInteger(symbol.line) || symbol.line < 1) continue
        if (byName.has(symbol.name)) continue
        byName.set(symbol.name, { name: symbol.name, kind: symbol.kind, file: symbol.file, line: symbol.line })
      }
      // 长名优先，避免 `foo` 抢在 `foobar` 前面；同长度按字典序保证确定性。
      const candidates = Array.from(byName.values()).sort((a, b) => (
        b.name.length - a.name.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      ))
      let plain = ''
      const flush = () => {
        if (plain) {
          out.push({ text: plain, symbol: null, first: false })
          plain = ''
        }
      }
      let i = 0
      while (i < source.length) {
        if (i > 0 && isSymbolChar(source.charAt(i - 1))) {
          plain += source.charAt(i)
          i += 1
          continue
        }
        let hit = null
        for (const candidate of candidates) {
          if (!source.startsWith(candidate.name, i)) continue
          const next = source.charAt(i + candidate.name.length)
          if (next !== '' && isSymbolChar(next)) continue
          hit = candidate
          break
        }
        if (hit) {
          flush()
          const first = !seen.has(hit.name)
          seen.add(hit.name)
          out.push({ text: hit.name, symbol: hit, first })
          i += hit.name.length
        } else {
          plain += source.charAt(i)
          i += 1
        }
      }
      flush()
      return out
    }

    function SymbolText({ text, symbols, seen, labelOf }) {
      const segments = matchSymbols(text, symbols, seen)
      return h(React.Fragment, null, segments.map((segment, i) => {
        if (!segment.symbol) return segment.text
        const label = segment.first ? labelOf(segment.symbol) : undefined
        return h('span', {
          key: 'seg-' + i,
          className: 'pe-sym' + (segment.first ? '' : ' pe-sym-repeat'),
          title: label,
          'aria-label': label,
          'data-pe-symbol': segment.first ? segment.symbol.name : undefined,
        }, segment.text)
      }))
    }

    const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
    const DIFF_TOKEN_LIMIT = 400

    /** 按 code point 切 token：连续空白 / CJK 单字 / 标识符 / 其它单字符。 */
    function diffTokenize(text) {
      const chars = Array.from(String(text == null ? '' : text))
      const tokens = []
      let i = 0
      while (i < chars.length) {
        const ch = chars[i]
        if (/\s/.test(ch)) {
          let j = i + 1
          while (j < chars.length && /\s/.test(chars[j])) j += 1
          tokens.push({ kind: 'space', text: chars.slice(i, j).join('') })
          i = j
          continue
        }
        if (CJK_RE.test(ch)) {
          tokens.push({ kind: 'cjk', text: ch })
          i += 1
          continue
        }
        if (/[A-Za-z0-9_$]/.test(ch)) {
          let j = i + 1
          while (j < chars.length && /[A-Za-z0-9_$]/.test(chars[j])) j += 1
          tokens.push({ kind: 'ident', text: chars.slice(i, j).join('') })
          i = j
          continue
        }
        tokens.push({ kind: 'punct', text: ch })
        i += 1
      }
      return tokens
    }

    function diffLines(text) {
      return String(text == null ? '' : text).split('\n').map((line) => ({ kind: 'line', text: line }))
    }

    function withChinese(hunk) {
      return CJK_RE.test(hunk.text) ? { ...hunk, chinese: true } : hunk
    }

    /** LCS + 回溯（平局优先 del）；相邻同类型 hunk 合并。 */
    function diffHunks(a, b, lineMode) {
      const n = a.length
      const m = b.length
      let start = 0
      let endA = n
      let endB = m
      // 行级降级 + 超长文本时先裁公共前后缀，避免 DP 的内存失控。
      if ((n + 1) * (m + 1) > 20000000) {
        while (start < endA && start < endB && a[start].text === b[start].text) start += 1
        while (endA > start && endB > start && a[endA - 1].text === b[endB - 1].text) {
          endA -= 1
          endB -= 1
        }
      }
      const rows = endA - start
      const cols = endB - start
      const hunks = []
      const push = (type, text) => {
        const last = hunks[hunks.length - 1]
        if (last && last.type === type) {
          last.text = lineMode
            ? (last.text === '' ? text : last.text + '\n' + text)
            : last.text + text
        } else {
          hunks.push({ type, text })
        }
      }
      const join = (tokens) => tokens.map((token) => token.text).join(lineMode ? '\n' : '')
      // 仍然过大（整篇重写）：退化为「整段删除 + 整段新增」，避免 LCS 表撑爆内存。
      if ((rows + 1) * (cols + 1) > 20000000) {
        if (start > 0) push('equal', join(a.slice(0, start)))
        if (rows > 0) push('del', join(a.slice(start, endA)))
        if (cols > 0) push('add', join(b.slice(start, endB)))
        if (endA < n) push('equal', join(a.slice(endA)))
        return hunks
      }
      const dp = new Array(rows + 1)
      for (let i = rows; i >= 0; i -= 1) {
        const row = new Int32Array(cols + 1)
        dp[i] = row
        for (let j = cols; j >= 0; j -= 1) {
          if (i === rows || j === cols) continue
          row[j] = a[start + i].text === b[start + j].text
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], row[j + 1])
        }
      }
      if (start > 0) push('equal', join(a.slice(0, start)))
      let i = 0
      let j = 0
      while (i < rows || j < cols) {
        if (i < rows && j < cols && a[start + i].text === b[start + j].text) {
          push('equal', a[start + i].text)
          i += 1
          j += 1
        } else if (i < rows && (j >= cols || dp[i + 1][j] >= dp[i][j + 1])) {
          push('del', a[start + i].text)
          i += 1
        } else {
          push('add', b[start + j].text)
          j += 1
        }
      }
      if (endA < n) push('equal', join(a.slice(endA)))
      return hunks
    }

    /**
     * 语义 diff：token 级 LCS（>400 token 降级为行级）。
     * token 模式折叠空白；折叠后为空的 hunk 丢弃。
     */
    function computeSemanticDiff(before, after) {
      const beforeTokens = diffTokenize(before)
      const afterTokens = diffTokenize(after)
      const lineMode = beforeTokens.length > DIFF_TOKEN_LIMIT || afterTokens.length > DIFF_TOKEN_LIMIT
      const raw = diffHunks(
        lineMode ? diffLines(before) : beforeTokens,
        lineMode ? diffLines(after) : afterTokens,
        lineMode,
      )
      const hunks = []
      for (const hunk of raw) {
        if (lineMode) {
          hunks.push(withChinese({ type: hunk.type, text: hunk.text }))
          continue
        }
        const text = hunk.text.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n')
        if (text === '') continue
        hunks.push(withChinese({ type: hunk.type, text }))
      }
      return { mode: lineMode ? 'line' : 'token', hunks }
    }

    const CONTEXT_SKIP_KEYS = {
      'no-session': 'panel.context.skip.noSession',
      'no-workspace': 'panel.context.skip.noWorkspace',
      'search-failed': 'panel.context.skip.searchFailed',
      'read-failed': 'panel.context.skip.readFailed',
      'budget-exhausted': 'panel.context.skip.budgetExhausted',
    }
    const CONTEXT_ERROR_KEYS = {
      awareness_denied: 'panel.context.error.awarenessDenied',
      awareness_failed: 'panel.context.error.awarenessFailed',
    }

    /**
     * 审计清单：命令描述 + 读取的工作区文件，全部通过模板替换渲染。
     * 只读展示，不提供任何写操作。
     */
    function ContextList({ t, context, command }) {
      if (!context && !command) return null
      const rows = []
      if (command) {
        rows.push(h('div', { key: 'command', className: 'pe-command' },
          h('span', null, t('panel.command.label')),
          h('span', { className: 'pe-command-name' }, command.name),
          h('span', { className: 'pe-context-note' }, command.description),
        ))
      }
      if (context) {
        const sourceKey = context.source === 'live'
          ? 'panel.context.source.live'
          : context.source === 'persisted'
            ? 'panel.context.source.persisted'
            : ''
        rows.push(h('div', { key: 'head', className: 'pe-context-head' },
          t('panel.context.title'),
          sourceKey ? h('span', null, t(sourceKey)) : null,
        ))
        if (context.workspaceRoot) {
          rows.push(h('div', { key: 'workspace', className: 'pe-context-workspace' },
            interpolate(t('panel.context.workspace'), { root: context.workspaceRoot })))
        }
        if (context.enabled && context.files.length > 0) {
          rows.push(h('div', { key: 'files', className: 'pe-context-list' },
            context.files.map((file) => h('div', { key: file.path, className: 'pe-context-row' },
              interpolate(t('panel.context.file'), { path: file.path, lines: file.lines, tokens: file.tokens }))),
          ))
          rows.push(h('div', { key: 'total', className: 'pe-context-total' },
            interpolate(t('panel.context.total'), {
              files: context.totalFiles,
              lines: context.totalLines,
              tokens: context.totalTokens,
            })))
        }
        if (context.truncated === true) {
          rows.push(h('div', { key: 'truncated', className: 'pe-context-note' }, t('panel.context.truncated')))
        }
        if (context.skippedFiles > 0) {
          rows.push(h('div', { key: 'skipped-files', className: 'pe-context-note' },
            interpolate(t('panel.context.skippedFiles'), { count: context.skippedFiles })))
        }
        if (!context.enabled && !context.skipped && !context.error && context.files.length === 0) {
          rows.push(h('div', { key: 'empty', className: 'pe-context-note' }, t('panel.context.empty')))
        }
        const skipKey = context.skipped && CONTEXT_SKIP_KEYS[context.skipped]
        if (skipKey) {
          rows.push(h('div', { key: 'skipped', className: 'pe-context-note' }, t(skipKey)))
        }
        const errorKey = context.error && CONTEXT_ERROR_KEYS[context.error.code]
        if (errorKey) {
          rows.push(h('div', { key: 'error', className: 'pe-context-note pe-context-warn' }, t(errorKey)))
        }
      }
      return h('div', { className: 'pe-context' }, rows)
    }

    function DiffLegend({ t }) {
      const item = (kind, key) => h('span', { className: 'pe-diff-legend-item' },
        h('span', { className: 'pe-diff-legend-swatch', 'data-kind': kind }),
        t(key),
      )
      return h('div', { className: 'pe-diff-legend', 'aria-label': t('panel.diff.legend') },
        item('add', 'panel.diff.legend.add'),
        item('del', 'panel.diff.legend.del'),
        item('equal', 'panel.diff.legend.equal'),
      )
    }

    function SemanticDiff({ before, after, symbols, labelOf }) {
      const { hunks } = computeSemanticDiff(before, after)
      // 整块只建一次 seen：同一 symbol 跨 hunk 只保留第一个 title。
      const seen = new Set()
      return h('span', { className: 'pe-diff' },
        hunks.map((hunk, i) => h('span', {
          key: 'hunk-' + i,
          className: 'pe-diff-hunk pe-diff-' + hunk.type + (hunk.chinese ? ' pe-diff-cjk' : ''),
        }, hunk.type === 'del' ? hunk.text : h(SymbolText, { text: hunk.text, symbols, seen, labelOf }))),
      )
    }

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

    function Actions(props) {
      const { t, state, canUndo, draftChanged, onApply, onRegenerate, onCancel, onUndo, onApplyAnyway } = props

      if (state.kind === 'loading') {
        return h('div', { className: 'pe-actions' },
          h('button', { type: 'button', className: 'pe-btn', onClick: onCancel }, t('panel.action.cancel')),
        )
      }

      if (state.kind === 'error') {
        return h('div', { className: 'pe-actions' },
          h('button', { type: 'button', className: 'pe-btn', onClick: onRegenerate }, t('panel.action.regenerate')),
          h('button', { type: 'button', className: 'pe-btn', onClick: onCancel }, t('panel.action.cancel')),
        )
      }

      if (state.kind === 'applied') {
        return h('div', { className: 'pe-actions' },
          h('span', { className: 'pe-applied', style: { marginRight: 'auto' } }, '✓ ' + t('panel.applied')),
          h('button', { type: 'button', className: 'pe-btn', disabled: !canUndo, onClick: canUndo ? onUndo : undefined }, t('panel.undo')),
          h('button', { type: 'button', className: 'pe-btn', onClick: onCancel }, t('panel.action.close')),
        )
      }

      if (state.kind === 'conflict') {
        return h('div', { className: 'pe-actions', style: { alignItems: 'center', flexWrap: 'wrap' } },
          h('span', { className: 'pe-error', style: { marginRight: 'auto' } }, t('panel.conflict')),
          h('button', { type: 'button', className: 'pe-btn', onClick: onCancel }, t('panel.conflictAction.cancel')),
          h('button', { type: 'button', className: 'pe-btn', onClick: onRegenerate }, t('panel.conflictAction.regenerate')),
          h('button', { type: 'button', className: 'pe-btn pe-btn-primary', onClick: onApplyAnyway }, t('panel.conflictAction.apply')),
        )
      }

      return h('div', { className: 'pe-actions', style: { alignItems: 'center' } },
        draftChanged ? h('span', { className: 'pe-muted', style: { marginRight: 'auto', fontSize: 12 } }, t('panel.conflict')) : null,
        h('button', { type: 'button', className: 'pe-btn', onClick: onRegenerate }, t('panel.action.regenerate')),
        h('button', { type: 'button', className: 'pe-btn pe-btn-primary', onClick: onApply }, t('panel.action.apply')),
      )
    }

    // ---------------------------------------------------------------- 插件

    function injectStyles() {
      const el = document.createElement('style')
      el.setAttribute('data-plugin', PKG)
      el.textContent = CSS
      document.head.appendChild(el)
      return () => {
        if (el.parentNode) el.parentNode.removeChild(el)
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        runtime = ctx
        // 跟随外观：订阅主题服务；服务缺失时观察 body 上的主题属性（presenter 只写属性，不派发事件）。
        ctx.effect(() => {
          publishAppearance(readAppearance())
          const off = typeof ctx.on === 'function'
            ? ctx.on('theme/change', () => publishAppearance(readAppearance()))
            : undefined
          let observer
          try {
            if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
              observer = new MutationObserver(() => publishAppearance(readAppearance()))
              observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
            }
          } catch (err) {
            observer = undefined
          }
          return () => {
            if (typeof off === 'function') off()
            if (observer) observer.disconnect()
          }
        })
        // 语言跟随：DSH 设置里切语言时，把新文案推给已挂载的芯片/面板/设置页。
        // 服务事件是首选；拿不到事件时观察 <html lang>（presenter 改的是 DOM 属性）。
        ctx.effect(() => {
          const off = typeof ctx.on === 'function'
            ? ctx.on('locale/change', () => publishLocaleChange())
            : undefined
          let observer
          try {
            if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
              observer = new MutationObserver(() => publishLocaleChange())
              observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-ds-locale'] })
            }
          } catch (err) {
            observer = undefined
          }
          return () => {
            if (typeof off === 'function') off()
            if (observer) observer.disconnect()
          }
        })
        // 文案命名空间注册失败（例如热重载残留）不能连累整块 UI：失败就只用本地字典。
        ctx.effect(() => {
          if (!ctx.locale || typeof ctx.locale.register !== 'function') return undefined
          try {
            return ctx.locale.register(PKG, { zh: ZH, en: EN })
          } catch (err) {
            return undefined
          }
        })
        const serviceT = ctx.locale && typeof ctx.locale.bind === 'function'
          ? ctx.locale.bind(PKG)
          : (key) => key
        const t = makeT(serviceT)
        ctx.effect(injectStyles)
        ctx.slots.inject(SLOT, () =>
          ctx.slots.register(
            { name: SLOT, id: 'prompt-enhance', order: 10 },
            (slotProps) => h(EnhanceTrigger, { ...slotProps, t }),
          ),
        )
        // 「设置」栏里的一节：与齿轮入口共用同一个 SettingsView。
        // label 用 thunk，语言切换后由 slots 重新求值。
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'prompt-enhance', order: 30, label: () => t('settings.nav') },
            () => h(SettingsView, { t, backable: false }),
          ),
        )
      },
      // 仅用于本地单测（加载器只读取 inject/apply，未知字段被忽略）
      __test__: { RULES, enhanceWithRules, analyzeDraft, planWrite, bodyOf, cleanModelText, probe, enhance, fetchModels, readStoredModel, storeModel, readSettings, updateSettings, resetSettings, normalizeSettings, makeT, currentLocale, detectedLanguage, activeLanguage, promptLocale, publishLocaleChange, ZH, EN, buildEnhanceBody, normalizeModelResult, normalizeCommandName, computeSemanticDiff, matchSymbols, positionLabel, interpolate, SemanticDiff, ContextList, SymbolText, Diff },
    }
  },
})
