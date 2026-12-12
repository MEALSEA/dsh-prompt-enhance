// Host 半测试：伪造 Cordis ctx / webServer / req / res / llm 流，验证路由注册、
// 请求校验、默认模型选择、模型改写与错误映射。
// 运行：ELECTRON_RUN_AS_NODE=1 "/d/dsh/DeepSeek Harness.exe" test/host.mjs
import { EventEmitter } from 'node:events'

let passed = 0
const assert = (cond, msg) => {
  if (!cond) throw new Error('断言失败：' + msg)
  passed += 1
}

const { apply } = await import('../index.js')
assert(typeof apply === 'function', 'Host 半导出 apply')
assert(JSON.stringify((await import('../index.js')).inject) === JSON.stringify(['webServer']), '声明依赖 webServer')

const ROUTE = '/api/prompt-enhance/enhance'
const ALT_ROUTE = '/x-prompt-enhance/enhance'

/** 一段完整的文本增量流。 */
const textStream = (text) => async function* () {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

const allWfCalls = []
const allFsCalls = []
// 所有响应里的 context，供全局“totalTokens 从不超预算”不变量断言使用。
const contextObservations = []

function makeCtx(options = {}) {
  const routes = []
  const calls = []
  const wfCalls = []
  const fsCalls = []
  const gets = []
  const ctx = {
    effect(fn) { fn() },
    webServer: {
      getOrigin: () => 'http://127.0.0.1:7443',
      register(route) { routes.push(route); return () => {} },
    },
    get(name) {
      gets.push(name)
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => options.selection === undefined ? { provider: 'deepseek', model: 'deepseek-chat' } : options.selection }
      }
      if (name === 'llm') {
        const modelInfo = options.modelInfo || { provider: 'deepseek', id: 'deepseek-chat', name: 'deepseek-chat' }
        const llm = {
          listProviders() {
            return options.providers === undefined ? [{ id: 'deepseek', name: 'DeepSeek' }] : options.providers
          },
          async listModels(provider) {
            if (options.models !== undefined) return options.models
            return [
              { provider, id: 'deepseek-chat', name: 'DeepSeek Chat' },
              { provider, id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
            ]
          },
          stream(input) {
            calls.push({ ...input, via: 'stream' })
            return (options.stream || textStream('你好世界'))(input)
          },
        }
        if (options.prepareCall !== false) {
          llm.prepareCall = async (config, signal, configure) => {
            const { provider, model, ...controls } = config
            const picked = typeof configure === 'function'
              ? configure(Object.freeze(controls), Object.freeze(modelInfo))
              : controls
            const resolved = { provider, model, ...picked }
            return {
              config: resolved,
              stream(input) {
                calls.push({ ...input, via: 'prepareCall', prepareSignal: signal })
                return (options.stream || textStream('你好世界'))(input)
              },
            }
          }
        }
        return llm
      }
      if (name === 'connection' && options.connection !== undefined) return options.connection
      if (name === 'sessions') return options.sessions
      if (name === 'sessionPersistence') return options.sessionPersistence
      if (name === 'agents') return options.agents
      if (name === 'commands') return options.commands
      if (name === 'workspaceFiles' && options.workspaceFiles) {
        const wf = options.workspaceFiles
        const wrap = (key) => (typeof wf[key] === 'function'
          ? (...args) => { wfCalls.push(key); allWfCalls.push(key); return wf[key](...args) }
          : undefined)
        return {
          read: wrap('read'), search: wrap('search'), list: wrap('list'), stat: wrap('stat'),
          write: wrap('write'), writeFile: wrap('writeFile'), remove: wrap('remove'),
          delete: wrap('delete'), mkdir: wrap('mkdir'), rename: wrap('rename'),
        }
      }
      if (name === 'fs' && options.fs) {
        return {
          resolve: (...args) => { fsCalls.push('resolve'); allFsCalls.push('resolve'); return options.fs.resolve(...args) },
          contains: (...args) => { fsCalls.push('contains'); allFsCalls.push('contains'); return options.fs.contains(...args) },
        }
      }
      return undefined
    },
  }
  return { ctx, routes, calls, wfCalls, fsCalls, gets }
}

function makeReq({ method = 'POST', headers = {}, body = '' } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.headers = headers
  req.destroy = () => {}
  process.nextTick(() => {
    if (body) req.emit('data', Buffer.from(body))
    req.emit('end')
  })
  return req
}

function makeRes() {
  const res = new EventEmitter()
  res.headersSent = false
  res.writableEnded = false
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers; res.headersSent = true }
  res.end = (body) => {
    res.body = body ? body.toString('utf8') : ''
    res.writableEnded = true
    res.emit('finish')
  }
  return res
}

async function call(route, init = {}) {
  const req = makeReq(init)
  const res = makeRes()
  const done = new Promise((resolve) => res.once('finish', resolve))
  route.handler(req, res)
  await done
  let json = null
  try { json = res.body ? JSON.parse(res.body) : null } catch { json = null }
  // 记录所有返回的 context，用于全局预算不变量审计。
  if (json && json.context && typeof json.context === 'object') contextObservations.push(json.context)
  return { status: res.status, headers: res.headers, json, raw: res.body }
}

const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

// ---------------------------------------------------------------- 1. 注册
{
  const { ctx, routes } = makeCtx()
  apply(ctx)
  assert(routes.length === 4, '注册了改写与模型清单各两条路由')
  assert(routes[0].kind === 'exact' && routes[0].path === ROUTE, '主路由是 exact ' + ROUTE)
  assert(routes[1].kind === 'exact' && routes[1].path === ALT_ROUTE, '备用路由是 exact ' + ALT_ROUTE)
  assert(routes[2].kind === 'exact' && routes[2].path === '/api/prompt-enhance/models', '模型清单主路由')
  assert(routes[3].kind === 'exact' && routes[3].path === '/x-prompt-enhance/models', '模型清单备用路由')
}

// 依赖声明：无 webServer 的 profile 由 Cordis 停在 pending，apply 不会拿到 ctx.webServer
{
  const { inject } = await import('../index.js')
  assert(inject.includes('webServer'), 'inject 声明在模块级')
}

const routeOf = (options) => {
  const made = makeCtx(options)
  apply(made.ctx)
  return made
}

// ---------------------------------------------------------------- 2. 正常改写
{
  const { routes, calls } = routeOf()
  const res = await call(routes[0], json({ text: '帮我写个函数', locale: 'zh' }))
  assert(res.status === 200 && res.json.text === '你好世界', '200 + 模型文本')
  assert(res.headers['content-type'].startsWith('application/json'), 'JSON 响应头')
  assert(res.headers['cache-control'] === 'no-store', '不缓存')
  const input = calls[0]
  assert(input.provider === 'deepseek' && input.model === 'deepseek-chat', '使用默认模型选择')
  assert(input.messages[0].role === 'user' && input.messages[0].content[0].type === 'text', '请求消息形状')
  assert(input.messages[0].content[0].text === '帮我写个函数', '原文透传')
  assert(input.temperature === 0.2, '温度 0.2')
  assert(typeof input.maxTokens === 'number' && input.maxTokens >= 256, 'maxTokens 有下限')
  assert(input.system.includes('改写') && input.system.includes('只输出改写后的请求文本'), '中文 system 提示词')
  assert(input.signal instanceof AbortSignal, '传递取消信号')
  assert(input.reasoningEffort === undefined, '未指定推理档位时不传字段')
  assert(input.via === 'prepareCall', '优先走 prepareCall')
  assert(input.prepareSignal instanceof AbortSignal, 'prepareCall 也拿到取消信号')
  assert(input.purpose === 'prompt-enhance', '带 purpose 标记')
}

// 英文 locale
{
  const { routes, calls } = routeOf()
  await call(routes[0], json({ text: 'write a function', locale: 'en-US' }))
  assert(calls[0].system.includes('Rewritten') === false && calls[0].system.includes('Output only the rewritten request'), '英文 system 提示词')
}

// 思考档位：即使默认选择是 high，也按模型元数据取最低档
{
  const { routes, calls } = routeOf({
    selection: { provider: 'p', model: 'm', reasoningEffort: 'high' },
    modelInfo: { provider: 'p', id: 'm', name: 'm', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } },
    stream: textStream('好的'),
  })
  await call(routes[0], json({ text: 'x' }))
  assert(calls[0].reasoningEffort === 'low', '按模型元数据选最低思考档')
}

// 模型没有 reasoning 元数据时不传该字段
{
  const { routes, calls } = routeOf({ selection: { provider: 'p', model: 'm', reasoningEffort: 'high' } })
  await call(routes[0], json({ text: 'x' }))
  assert(calls[0].reasoningEffort === undefined, '无思考档元数据时不传字段')
}

// 老运行时没有 prepareCall：退回裸 stream
{
  const { routes, calls } = routeOf({ prepareCall: false })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 200 && calls[0].via === 'stream', '无 prepareCall 时退回 stream')
}

// 思考把预算吃光：finish=max-tokens 且无文本时翻倍重试一次
{
  let attempt = 0
  const stream = () => (async function* () {
    attempt += 1
    if (attempt === 1) {
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '重试成功' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const { routes, calls } = routeOf({ stream })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 200 && res.json.text === '重试成功', 'max-tokens 空输出后重试')
  assert(calls.length === 2 && calls[1].maxTokens === calls[0].maxTokens * 2, '重试预算翻倍')
}

// 文本清洗：围栏 + 前缀
{
  const { routes } = routeOf({ stream: textStream('```\n增强后：你好\n```') })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.json.text === '你好', '清洗模型输出')
}

// 输入两侧空白被裁掉
{
  const { routes, calls } = routeOf({ stream: textStream('ok') })
  await call(routes[0], json({ text: '  帮我看看  ' }))
  assert(calls[0].messages[0].content[0].text === '帮我看看', '输入 trim')
}

// ---------------------------------------------------------------- 3. 请求校验
{
  const { routes, calls } = routeOf()
  const res = await call(routes[0], { method: 'GET' })
  assert(res.status === 405 && res.headers.allow === 'POST', 'GET → 405')
  assert(calls.length === 0, '非法方法不触发模型调用')
}
{
  const { routes } = routeOf()
  const res = await call(routes[0], { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' })
  assert(res.status === 400 && res.json.code === 'bad_request', '坏 JSON → 400')
}
{
  const { routes } = routeOf()
  const res = await call(routes[0], json({ text: '   ' }))
  assert(res.status === 400 && res.json.code === 'empty', '空文本 → 400 empty')
}
{
  const { routes, calls } = routeOf()
  const res = await call(routes[0], json({ text: 'x'.repeat(8001) }))
  assert(res.status === 413 && res.json.code === 'too_long', '超长 → 413 too_long')
  assert(calls.length === 0, '超长不触发模型调用')
}
{
  const { routes } = routeOf({ selection: null })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 503 && res.json.code === 'model', '无默认模型 → 503')
}

// ---------------------------------------------------------------- 4. 来源校验
{
  const { routes } = routeOf()
  const res = await call(routes[0], { ...json({ text: '你好' }), headers: { 'content-type': 'application/json', origin: 'https://evil.example' } })
  assert(res.status === 403 && res.json.code === 'forbidden', '跨源 → 403')
}
{
  const { routes } = routeOf()
  const res = await call(routes[0], { ...json({ text: '你好' }), headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:7443' } })
  assert(res.status === 200, '同源 → 200')
}

// ---------------------------------------------------------------- 4b. 宿主准入（connection.requestRejection）
{
  const { routes } = routeOf({ connection: { requestRejection: () => 401 } })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 401 && res.json.code === 'unauthorized', 'connection 拒绝 → 401 unauthorized')
}
{
  const { routes, calls } = routeOf({ connection: { requestRejection: () => 403 } })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 403 && res.json.code === 'forbidden' && calls.length === 0, 'connection 403 且不调用模型')
}
{
  const { routes } = routeOf({ connection: { requestRejection: () => undefined } })
  const res = await call(routes[0], { ...json({ text: '你好' }), headers: { 'content-type': 'application/json', origin: 'https://evil.example' } })
  assert(res.status === 200, 'connection 是唯一准入权威（放行即不受 Origin 影响）')
}
{
  const { routes } = routeOf({ connection: { requestRejection: () => { throw new Error('boom') } } })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 403 && res.json.code === 'forbidden', '准入检查异常 → 403')
}
{
  const { routes } = routeOf({ connection: { requestRejection: () => 401 } })
  const listed = await call(routes[2], { method: 'GET', headers: {} })
  assert(listed.status === 401 && listed.json.code === 'unauthorized', '模型清单同样走准入')
}
{
  const { routes } = routeOf({ connection: undefined })
  const res = await call(routes[0], { ...json({ text: '你好' }), headers: { 'content-type': 'application/json', origin: 'https://evil.example' } })
  assert(res.status === 403, '没有 connection 服务时回退本地 Origin 检查（旧宿主兼容）')
}

// ---------------------------------------------------------------- 5. 失败映射
{
  const errorStream = async function* () {
    yield { type: 'text-delta', index: 0, text: '半' }
    yield { type: 'finish', reason: { kind: 'error', failure: { message: '额度不足' } } }
  }
  const { routes } = routeOf({ stream: errorStream })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 502 && res.json.code === 'model' && res.json.message === '额度不足', 'finish error → 502 + 原因')
}
{
  const abortStream = async function* () {
    yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'aborted' } } }
  }
  const { routes } = routeOf({ stream: abortStream })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 499 && res.json.code === 'aborted', 'finish aborted → 499')
}
{
  const { routes } = routeOf({
    stream: () => (async function* () { throw new Error('network down') })(),
  })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 502 && res.json.code === 'model', '流抛错 → 502')
}
{
  const { routes } = routeOf({ stream: textStream('   ') })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 502 && res.json.code === 'model', '空输出 → 502')
}
{
  // 运行时抛 AbortError（DOMException）也要映射成 499，而不是 502
  const abortError = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
  const { routes } = routeOf({ stream: () => (async function* () { throw abortError })() })
  const res = await call(routes[0], json({ text: '你好' }))
  assert(res.status === 499 && res.json.code === 'aborted', 'AbortError → 499')
}

// ---------------------------------------------------------------- 6. 模型清单与模型选择
{
  const { routes, calls } = routeOf()
  const listed = await call(routes[2], { method: 'GET', headers: {} })
  assert(listed.status === 200, 'GET 模型清单 200')
  assert(listed.json.default.provider === 'deepseek' && listed.json.default.model === 'deepseek-chat', '清单带默认模型')
  assert(listed.json.models.length === 2, '清单包含两个模型')
  assert(listed.json.models[1].name === 'DeepSeek Reasoner', '清单带可读名称')
  assert(listed.json.models.every((m) => m.provider === 'deepseek' && typeof m.model === 'string'), '清单条目形状')

  const wrongMethod = await call(routes[2], json({ text: '你好' }))
  assert(wrongMethod.status === 405 && wrongMethod.headers.allow === 'GET', '模型清单只接受 GET')

  const custom = await call(routes[0], json({ text: '帮我写个函数', provider: 'deepseek', model: 'deepseek-reasoner' }))
  assert(custom.status === 200, '指定模型时仍 200')
  assert(calls[calls.length - 1].model === 'deepseek-reasoner', '指定模型被透传给 llm.stream')

  const unknown = await call(routes[0], json({ text: '帮我写个函数', provider: 'deepseek', model: 'nope' }))
  assert(unknown.status === 400 && unknown.json.code === 'bad_model', '目录里没有的模型 → 400 bad_model')

  const half = await call(routes[0], json({ text: '帮我写个函数', provider: 'deepseek' }))
  assert(half.status === 400 && half.json.code === 'bad_model', '只给 provider → 400 bad_model')

  const cross = await call(routes[2], { method: 'GET', headers: { origin: 'https://evil.example' } })
  assert(cross.status === 403, '模型清单同样校验来源')
}

{
  const { routes } = routeOf({ providers: null })
  const noCatalog = await call(routes[2], { method: 'GET', headers: {} })
  assert(noCatalog.status === 502 && noCatalog.json.code === 'model', 'llm 不提供目录时 502')
}
// ---------------------------------------------------------------- 7. 工作区感知（只读上下文）
const T = (await import('../index.js')).__test__
const AW_ROOT = '/ws'

function fakeFs(config = {}) {
  const contains = config.contains || ((root, target) => {
    const base = String(root).replace(/\/$/, '')
    return target === base || String(target).startsWith(base + '/')
  })
  return {
    resolve(path, opts = {}) {
      const norm = String(path).replace(/\\/g, '/')
      if (norm.startsWith('/') || /^[A-Za-z]:\//.test(norm)) return Promise.resolve(norm)
      const cwd = String(opts.cwd || AW_ROOT).replace(/\\/g, '/').replace(/\/$/, '')
      return Promise.resolve(cwd + '/' + norm.replace(/^\.\//, ''))
    },
    contains(root, target) { return contains(root, target) },
  }
}

function fakeWf(config = {}) {
  const reads = []
  return {
    reads,
    // 只读白名单：实现若调用任何写方法会立刻抛错，末尾还有零调用断言
    async write() { throw new Error('workspaceFiles.write must not be called') },
    async writeFile() { throw new Error('workspaceFiles.writeFile must not be called') },
    async remove() { throw new Error('workspaceFiles.remove must not be called') },
    async delete() { throw new Error('workspaceFiles.delete must not be called') },
    async search() {
      if (config.searchThrows) throw new Error('search boom')
      const matches = (config.matches || []).map((path) => ({ type: 'file', path }))
      return { matches, total: matches.length }
    },
    async read(scope, path, options) {
      reads.push(path)
      const code = (config.readThrowsFor && config.readThrowsFor[path]) || config.readThrows
      if (code) throw Object.assign(new Error('not readable'), { code })
      const page = (config.pages && config.pages[path]) || config.page
      if (!page) throw Object.assign(new Error('missing'), { code: 'workspace-file/not-found' })
      return { absolutePath: '/ws/' + String(path).replace(/^\.\//, ''), offset: options.offset, eof: true, lines: 1, text: '', ...page }
    },
  }
}

// 纯函数 / 归一化
{
  assert(T && typeof T.estimateTokens === 'function', '导出内部测试入口 __test__')
  assert(T.estimateTokens('abcdefg') === 2 && T.estimateTokens('') === 0, 'estimateTokens = ceil(len/3.5)')
  const b = T.normalizeAwarenessRequest({ enabled: true, maxFiles: 99, maxLinesPerFile: 0, maxTokens: 999999 })
  assert(b.enabled === true && b.maxFiles === 8 && b.maxLinesPerFile === 1 && b.maxTokens === 1200, '预算夹取到硬上限')
  assert(T.normalizeAwarenessRequest(undefined).enabled === false, '缺省 awareness 关闭')
  assert(T.normalizeCommandName('/Goal') === 'goal', '命令名去斜杠并小写')
  assert(T.normalizeCommandName('a b') === '' && T.normalizeCommandName('x'.repeat(70)) === '', '非法命令名被拒绝')
  const hints = T.extractContextHints('请改 src/app.js 里的 createServer，再看看 createServer 的日志')
  assert(hints.length > 0 && hints.length <= 6, '提示最多 6 条')
  assert(hints[0].kind === 'path' && hints[0].text === 'src/app.js', '路径提示排在最前')
  assert(hints.some((h) => h.kind === 'term' && h.text === 'createserver'), '重复标识符作为术语提示')
  const block = T.buildContextBlock({ enabled: true, files: [{ path: 'a.js', startLine: 1, endLine: 2 }] }, new Map([['a.js', 'const a = 1']]), 'zh')
  assert(block.startsWith('<workspace-context>') && block.includes('<file path="a.js" lines="1-2">') && block.includes('const a = 1'), '上下文块形状')
  assert(T.buildContextBlock({ enabled: false, files: [] }, new Map(), 'zh') === '', '无上下文时块为空')
}

// 默认关：不出现 context/symbols，且一次 workspaceFiles/fs 调用都不发生
{
  const made = routeOf({ workspaceFiles: fakeWf({ matches: ['src/app.js'] }), fs: fakeFs() })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js', sessionId: 's1' }))
  assert(res.status === 200 && res.json.text === '你好世界', '旧请求（无 awareness）行为不变')
  assert(!('context' in res.json) && !('symbols' in res.json) && !('command' in res.json), '旧请求不新增响应字段')
  assert(Array.isArray(res.json.notes) && res.json.notes.length === 0, 'notes 为空数组')
  assert(made.wfCalls.length === 0 && made.fsCalls.length === 0, 'awareness 关闭时零 IO')
}

// live 会话：搜索 → 双重围栏 → 行窗口 → 审计对象 + 符号
{
  const pageText = 'export function createServer() {\n  return 1\n}\n'
  const made = routeOf({
    sessions: { get: (id) => (id === 's1' ? { header: { cwd: AW_ROOT } } : undefined) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'], page: { text: pageText, lines: 3 } }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js 里的 createServer', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.text === '你好世界', '开启感知后改写仍成功')
  const c = res.json.context
  assert(c.enabled === true && c.source === 'live' && c.sessionId === 's1' && c.workspaceRoot === AW_ROOT, 'context 基本字段')
  assert(c.totalFiles === 1 && c.files.length === 1 && c.totalLines === 3, '收录一个文件并统计行数')
  const f = c.files[0]
  assert(f.path === 'src/app.js' && f.startLine === 1 && f.endLine === 3 && f.lines === 3, '文件窗口字段')
  assert(f.tokens === T.estimateTokens(pageText) && c.totalTokens === f.tokens, 'token 估算一致')
  assert(c.budget.maxFiles === 5 && c.budget.maxLinesPerFile === 80 && c.budget.maxTokens === 800, '预算回显默认值')
  assert(c.skippedFiles === 0 && c.truncated === false, '无跳过、未截断')
  assert(Array.isArray(res.json.symbols) && res.json.symbols.some((s) => s.name === 'createServer' && s.kind === 'function' && s.file === 'src/app.js' && s.line === 1), '符号带 kind/file/line')
  const userText = made.calls[0].messages[0].content[0].text
  assert(userText.startsWith('<workspace-context>'), '上下文块位于草稿之前')
  assert(userText.includes('<file path="src/app.js" lines="1-3">'), '文件块带路径与行范围')
  assert(userText.includes('<workspace-context>') && userText.includes('<draft>') && userText.includes('createServer'), '上下文块进入模型请求')
  assert(made.wfCalls.includes('search') && made.wfCalls.includes('read'), '经 workspaceFiles 搜索+读取')
  assert(made.fsCalls.every((m) => m === 'resolve' || m === 'contains'), 'fs 只用 resolve/contains（只读）')
  assert(made.wfCalls.every((m) => ['read', 'search', 'list'].includes(m)), 'workspaceFiles 只用只读方法')
}

// 多文件：总计等于各文件求和（§10.1-2）
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({
      matches: ['a.js', 'b.js'],
      pages: {
        'a.js': { text: 'const a = 1\n', lines: 1 },
        'b.js': { text: 'const b = 2\nconst c = 3\n', lines: 2 },
      },
    }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 a.js 和 b.js', sessionId: 's1', awareness: { enabled: true } }))
  const c = res.json.context
  assert(c.files.length === 2 && c.totalLines === 3, '多文件 totalLines 为各文件求和')
  assert(c.totalTokens === c.files.reduce((sum, file) => sum + file.tokens, 0), '多文件 totalTokens 为各文件求和')
}

// 有路径提示但没有匹配文件：上下文块为空，草稿逐字节等于原文（§10.1-14）
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: [] }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js 里的 createServer', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && made.calls[0].messages[0].content[0].text === '看看 src/app.js 里的 createServer', '无文件时模型输入逐字节等于原文')
}

// 非 live 会话：持久化快照的 cwd
{
  const made = routeOf({
    sessions: { get: () => undefined },
    sessionPersistence: { stat: async () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'], page: { text: 'const a = 1\n', lines: 1 } }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js', sessionId: 's2', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.source === 'persisted', 'live 取不到时用持久化 cwd')
  assert(res.json.context.enabled === true && res.json.context.files.length === 1, '持久化路径也能采集')
}

// 缺 sessionId / 会话没有工作区根
{
  const made = routeOf({ workspaceFiles: fakeWf({ matches: ['src/app.js'] }), fs: fakeFs() })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.skipped === 'no-session', '缺 sessionId → no-session')
  assert(res.json.context.error.code === 'awareness_denied' && res.json.context.enabled === false, 'no-session 审计字段')
  assert(res.json.context.sessionId === null && made.wfCalls.length === 0, '无会话时不搜索')
  assert(Array.isArray(res.json.symbols) && res.json.symbols.length === 0, 'no-session → symbols=[]')
  assert(made.calls.length === 1 && made.calls[0].messages[0].content[0].text === '看看 src/app.js', 'no-session 仍正常改写且原文透传')
}
{
  let listed = false
  const made = routeOf({
    sessions: { get: () => ({ header: {} }), list: () => { listed = true; return [] } },
    sessionPersistence: { stat: async () => ({ header: {} }) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'] }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js', sessionId: 's3', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.skipped === 'no-workspace', '会话没有 cwd → no-workspace')
  assert(res.json.context.error.code === 'awareness_denied' && made.wfCalls.length === 0, 'no-workspace 不触及 workspaceFiles')
  assert(listed === false, 'no-workspace 不调用 sessions.list()')
  assert(!made.gets.includes('sandboxPolicy') && !made.gets.includes('workspaceRegistry'), 'no-workspace 不以 sandboxPolicy/registry 兜底')
}

// 单个候选不可读时继续尝试其它候选（§10.1-9）
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({
      matches: ['secret.bin.js', 'huge.js', 'src/app.js'],
      readThrowsFor: {
        'secret.bin.js': 'workspace-file/not-text',
        'huge.js': 'workspace-file/too-large',
      },
      pages: { 'src/app.js': { text: 'const ok = 1\n', lines: 1 } },
    }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 secret.bin.js、huge.js 和 src/app.js', sessionId: 's1', awareness: { enabled: true } }))
  const c = res.json.context
  assert(res.status === 200 && c.files.length === 1 && c.files[0].path === 'src/app.js', 'not-text/too-large 后继续读其它文件')
  assert(c.skippedFiles === 2 && c.error === undefined, '不可读文件只计入 skippedFiles')
}

// 读取通道失败：skipped=read-failed，改写仍 200（§10.1-15 的失败降级）
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'], readThrows: 'workspace-file/boom' }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js', sessionId: 's1', awareness: { enabled: true } }))
  const c = res.json.context
  assert(res.status === 200 && res.json.text === '你好世界' && made.calls.length === 1, 'read-failed 仍改写并调用模型')
  assert(c.files.length === 0 && c.skipped === 'read-failed' && c.skippedFiles === 1, '读取通道失败 → read-failed')
  assert(c.error && c.error.code === 'awareness_failed', 'read-failed 审计字段 awareness_failed')
}

// 围栏：读前
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['../outside.js'], page: { text: 'secret\n', lines: 1 } }),
    fs: fakeFs({ contains: () => false }),
  })
  const res = await call(made.routes[0], json({ text: '看看 ../outside.js', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.skippedFiles === 1 && res.json.context.files.length === 0, '越界候选计入 skippedFiles')
  assert(!made.wfCalls.includes('read'), '越界候选不读取')
}

// 围栏：读后复核 absolutePath
{
  let guard = 0
  const containTargets = []
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'], page: { text: 'const a = 1\n', lines: 1 } }),
    fs: fakeFs({ contains: (root, target) => { guard += 1; containTargets.push(target); return guard === 1 } }),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.skippedFiles === 1 && res.json.context.files.length === 0, '读后围栏用 absolutePath 复核')
  assert(containTargets.length === 2 && containTargets[1] === '/ws/src/app.js', '读后围栏复核的是 workspaceFiles 返回的 absolutePath')
  assert(res.json.context.enabled === false, '复核失败时 context 不启用')
}

// 不可读文件（非文本）只计数，不算通道失败
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['secret.bin.js'], readThrows: 'workspace-file/not-text' }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 secret.bin.js', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.skippedFiles === 1, '不可读文件计入 skippedFiles')
  assert(res.json.context.error === undefined, 'not-text 不算通道失败')
}

// 二进制（NUL）与超大文件：只跳过，不进入上下文
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['data.js'], page: { text: 'a\u0000b', lines: 1 } }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 data.js', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.skippedFiles === 1 && res.json.context.files.length === 0, 'NUL 字节文件被拒绝')
}
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['huge.js'], readThrows: 'workspace-file/too-large' }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 huge.js', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.context.skippedFiles === 1 && res.json.context.error === undefined, 'too-large 只跳过')
}

// 预算：maxFiles 与 maxTokens
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({
      matches: ['a.js', 'b.js', 'c.js'],
      pages: {
        'a.js': { text: 'const a = 1\n', lines: 1 },
        'b.js': { text: 'const b = 2\n', lines: 1 },
        'c.js': { text: 'const c = 3\n', lines: 1 },
      },
    }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 a.js、b.js 和 c.js', sessionId: 's1', awareness: { enabled: true, maxFiles: 1 } }))
  assert(res.status === 200 && res.json.context.files.length === 1 && res.json.context.truncated === true, 'maxFiles 截断且置 truncated')
  assert(res.json.context.totalFiles === 1, 'totalFiles 反映收录数')
}
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['src/big.js'], page: { text: 'x'.repeat(40) + '\n', lines: 1 } }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/big.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 1 } }))
  const c = res.json.context
  assert(res.status === 200 && c.enabled === false && c.files.length === 0, '总预算不足时不收录文件')
  assert(c.skipped === 'budget-exhausted' && c.truncated === true, '预算耗尽 → budget-exhausted + truncated')
}

// 预算裁剪：整页超预算时按行前缀裁剪，而不是整页丢弃
{
  const bigText = Array.from({ length: 80 }, () => 'x'.repeat(50)).join('\n')
  assert(T.estimateTokens(bigText) > 800, '裁剪用例的整页 token 确实超过默认预算')
  const wf = fakeWf({ matches: ['src/big.js'], page: { text: bigText, lines: 80 } })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/big.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 800 } }))
  const c = res.json.context
  const f = c.files[0] || {}
  assert(res.status === 200 && c.enabled === true && c.files.length === 1, '整页超预算时裁剪后仍返回文件')
  assert(c.totalTokens === f.tokens && c.totalTokens <= 800, '裁剪后 totalTokens 不超过设上限')
  assert(c.truncated === true && f.lines >= 8 && f.lines < 80, '裁剪置 truncated 且至少保留 8 行')
  assert(f.lines === f.endLine - f.startLine + 1 && f.startLine === 1, '裁剪后 lines/endLine 与窗口一致')
  const userText = made.calls[0].messages[0].content[0].text
  const tag = '<file path="src/big.js" lines="1-' + f.endLine + '">\n'
  const at = userText.indexOf(tag)
  const stop = at === -1 ? -1 : userText.indexOf('\n</file>', at)
  let blockText = ''
  if (at !== -1 && stop !== -1) blockText = userText.slice(at + tag.length, stop)
  assert(blockText === bigText.slice(0, blockText.length), '上下文块是原文的整行前缀')
  assert(blockText.split('\n').length === f.lines && T.estimateTokens(blockText) === f.tokens, '块内行数与 token 同审计字段一致')
  assert(c.skipped === undefined && c.skippedFiles === 0 && c.error === undefined, '裁剪成功不算跳过/错误')
  assert(wf.reads.length === 1, '裁剪只读一次文件')
}
{
  // 三个 30 行 × 80 字符的候选：预算只够裁一个，其余跳过且总量不越界
  const pages = {}
  for (const name of ['a.js', 'b.js', 'c.js']) {
    const line = ('// ' + name + ' ').padEnd(80, 'y')
    pages[name] = { text: Array.from({ length: 30 }, () => line).join('\n'), lines: 30 }
  }
  const wf = fakeWf({ matches: ['a.js', 'b.js', 'c.js'], pages })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 a.js、b.js 和 c.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 500 } }))
  const c = res.json.context
  assert(c.files.length === 1 && c.files[0].path === 'a.js', '预算只够一个文件时仍裁剪收录第一个候选')
  assert(c.totalTokens <= 500, '多候选裁剪后 totalTokens 不超过设上限')
  assert(c.skippedFiles >= 1 && c.skipped === undefined && c.error === undefined && c.truncated === true, '放不下的候选只计入 skippedFiles，files 非空不置 budget-exhausted')
  assert(wf.reads.length >= 2 && new Set(wf.reads).size === wf.reads.length, '每个候选最多读取一次')
}
{
  // 裁到 MIN_CONTEXT_LINES=8 行仍放不下：跳过该文件，继续下一个更小的候选
  const bigText = Array.from({ length: 8 }, () => 'z'.repeat(100)).join('\n')
  const smallText = Array.from({ length: 5 }, (_, i) => 's' + i + ' = 1').join('\n')
  const wf = fakeWf({
    matches: ['big.js', 'small.js'],
    pages: {
      'big.js': { text: bigText, lines: 8 },
      'small.js': { text: smallText, lines: 5 },
    },
  })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 big.js 和 small.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 100 } }))
  const c = res.json.context
  assert(c.files.length === 1 && c.files[0].path === 'small.js', '裁到 8 行仍放不下时跳过并继续下一个候选')
  assert(c.skippedFiles === 1 && c.skipped === undefined && c.truncated === true, '跳过的候选计入 skippedFiles，不误置 budget-exhausted')
  assert(c.totalTokens <= 100, '跳过后续文件的 totalTokens 仍不超上限')
  assert(wf.reads.join(',') === 'big.js,small.js', '每个候选只读一次且顺序按路径分排序')
}
{
  // 候选因裁剪下限被全员跳过且 files 为空：才标 budget-exhausted
  const bigText = Array.from({ length: 8 }, () => 'q'.repeat(100)).join('\n')
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['big.js'], page: { text: bigText, lines: 8 } }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 big.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 100 } }))
  const c = res.json.context
  assert(c.enabled === false && c.files.length === 0 && c.totalTokens === 0, '裁剪下限都放不下且 files 为空 → enabled=false')
  assert(c.skipped === 'budget-exhausted' && c.skippedFiles === 1 && c.truncated === true, 'files 为空且候选因预算被跳过 → budget-exhausted')
  assert(c.error === undefined, '预算跳过不是采集错误')
}

// 验收原文：80 行 × 80 字符页面在 maxTokens=800 下必须裁剪收录且不越界
{
  const page80 = Array.from({ length: 80 }, () => 'a'.repeat(80)).join('\n')
  assert(T.estimateTokens(page80) > 800, '80×80 页面整页 token 超过 800')
  const wf = fakeWf({ matches: ['src/page.js'], page: { text: page80, lines: 80 } })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/page.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 800 } }))
  const c = res.json.context
  const f = c.files[0] || {}
  assert(res.status === 200 && c.files.length === 1 && c.totalTokens <= 800, '80×80 页面裁剪后返回至少一个文件且不越界')
  assert(f.lines >= 8 && f.lines < 80 && f.endLine === f.lines && f.startLine === 1, '80×80 页面裁剪为整行前缀窗口')
  assert(c.truncated === true && c.skipped === undefined && c.error === undefined, '80×80 页面裁剪只置 truncated')
  assert(wf.reads.length === 1, '80×80 页面只读一次')
}

// 对抗性边界 A：整页 token 恰好等于 maxTokens，不应裁剪也不应截断
{
  const exact = 'e'.repeat(348) // ceil(348 / 3.5) === 100
  assert(T.estimateTokens(exact) === 100, '边界用例文本恰好 100 token')
  const wf = fakeWf({ matches: ['exact.js'], page: { text: exact, lines: 1 } })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 exact.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 100 } }))
  const c = res.json.context
  assert(c.files.length === 1 && c.files[0].tokens === 100 && c.totalTokens === 100, '恰好等于上限时完整保留（不多不少）')
  assert(c.totalTokens <= c.budget.maxTokens && c.budget.maxTokens === 100, '恰好等于上限时 totalTokens 不越界')
  assert(c.truncated === false && c.skipped === undefined && c.skippedFiles === 0, '恰好等于上限不算裁剪/跳过')
  assert(wf.reads.length === 1, '恰好等于上限只读一次')
}

// 对抗性边界 B：单行 token 就超过预算，裁到 8 行下限仍放不下 → 跳过且 budget-exhausted
{
  const oneLongLine = 'L'.repeat(700) // 200 token，远大于 100 的预算
  assert(T.estimateTokens(oneLongLine) > 100, '单行长文本 token 超过预算')
  const wf = fakeWf({ matches: ['long.js'], page: { text: oneLongLine, lines: 1 } })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 long.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 100 } }))
  const c = res.json.context
  assert(res.status === 200 && c.files.length === 0 && c.totalTokens === 0 && c.enabled === false, '单行超预算且不足 8 行 → 不收录')
  assert(c.skipped === 'budget-exhausted' && c.skippedFiles === 1 && c.truncated === true, '单行超预算被跳过 → budget-exhausted')
  assert(c.error === undefined && wf.reads.length === 1, '单行超预算是预算跳过而非错误')
}

// 对抗性边界 C：MIN_CONTEXT_LINES=8 恰好放下（9 行会超），且预算耗尽后停止读取后续候选
{
  const line = 'w'.repeat(80)
  const text = Array.from({ length: 80 }, () => line).join('\n')
  const wf = fakeWf({ matches: ['min.js'], page: { text, lines: 80 } })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 min.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 200 } }))
  const c = res.json.context
  const f = c.files[0] || {}
  assert(c.files.length === 1 && f.lines === 8 && f.endLine === 8 && f.startLine === 1, '裁剪恰好停在 MIN_CONTEXT_LINES=8 行')
  assert(f.tokens === T.estimateTokens(text.split('\n').slice(0, 8).join('\n')) && c.totalTokens === f.tokens && c.totalTokens <= 200, '8 行边界 token 重算且不越界')
  assert(c.truncated === true && c.skipped === undefined && c.skippedFiles === 0 && c.error === undefined, '8 行裁剪只置 truncated')
  assert(wf.reads.length === 1, '8 行边界只读一次')
}
{
  // 首个候选恰好吃满预算，后续候选必须停止读取（不再 read，也不计入 skippedFiles）
  const exact = 'p'.repeat(348) // 100 token
  const wf = fakeWf({
    matches: ['a.js', 'b.js', 'c.js'],
    pages: {
      'a.js': { text: exact, lines: 1 },
      'b.js': { text: 'const b = 1\n', lines: 1 },
      'c.js': { text: 'const c = 1\n', lines: 1 },
    },
  })
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: wf,
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 a.js、b.js 和 c.js', sessionId: 's1', awareness: { enabled: true, maxTokens: 100 } }))
  const c = res.json.context
  assert(c.files.length === 1 && c.files[0].path === 'a.js' && c.totalTokens === 100, '预算吃满后保留首个候选')
  assert(c.totalTokens <= c.budget.maxTokens && c.truncated === true, '预算吃满置 truncated 且 totalTokens 不越界')
  assert(wf.reads.join(',') === 'a.js', '预算耗尽后停止读取后续候选')
  assert(c.skippedFiles === 0 && c.skipped === undefined && c.error === undefined, '未读取的候选不计入 skippedFiles，files 非空不标 budget-exhausted')
}

// maxLinesPerFile 触顶：读到非 EOF 行窗口即置 truncated
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'], page: { text: 'const a = 1\n', lines: 1, eof: false } }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js', sessionId: 's1', awareness: { enabled: true, maxLinesPerFile: 1 } }))
  assert(res.status === 200 && res.json.context.truncated === true && res.json.context.files.length === 1, 'maxLinesPerFile 触顶 → truncated')
}

// 符号抽取：class / function / 箭头函数，行号为文件内绝对行号（§10.1-11）
{
  const symText = '\nfunction collectContext() {\n  return 1\n}\n\nconst foo = () => 1\n\nclass Widget {}\n'
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'], page: { text: symText, lines: 8 } }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 src/app.js 的 collectContext', sessionId: 's1', awareness: { enabled: true } }))
  const syms = res.json.symbols || []
  const find = (name) => syms.find((s) => s.name === name)
  assert(find('collectContext') && find('collectContext').kind === 'function' && find('collectContext').line === 2, 'function 符号与绝对行号')
  assert(find('foo') && find('foo').kind === 'function' && find('foo').line === 6, '箭头函数符号与绝对行号')
  assert(find('Widget') && find('Widget').kind === 'class' && find('Widget').line === 8, 'class 符号与绝对行号')
}

// 搜索失败：不影响改写
{
  const made = routeOf({
    sessions: { get: () => ({ header: { cwd: AW_ROOT } }) },
    workspaceFiles: fakeWf({ matches: ['src/app.js'], searchThrows: true }),
    fs: fakeFs(),
  })
  const res = await call(made.routes[0], json({ text: '看看 createServer 的日志', sessionId: 's1', awareness: { enabled: true } }))
  assert(res.status === 200 && res.json.text === '你好世界', '搜索失败不影响改写（200）')
  assert(made.calls.length === 1, '搜索失败仍调用模型')
  assert(res.json.context.skipped === 'search-failed' && res.json.context.enabled === false, '搜索失败 → skipped=search-failed')
  assert(res.json.context.error && res.json.context.error.code === 'awareness_failed', '搜索失败 → error=awareness_failed')
  assert(!made.wfCalls.includes('read'), '搜索失败后不读取')
}

// /命令：注册表优先，缺失时用内置兜底语义
{
  const made = routeOf({
    agents: { get: (id) => ({ id }) },
    commands: { list: () => [{ name: 'goal', description: '推进目标直到完成' }] },
  })
  const res = await call(made.routes[0], json({ text: '帮我规划下一步', sessionId: 's1', commandName: '/goal', locale: 'zh' }))
  assert(res.status === 200 && res.json.command && res.json.command.name === 'goal', '命令描述来自注册表')
  assert(res.json.command.description === '推进目标直到完成' && res.json.command.source === 'registry', 'registry 描述与来源')
  assert(made.calls[0].system.includes('/goal') && made.calls[0].system.includes('推进目标直到完成'), '命令语义进入 system')
}
{
  const made = routeOf({})
  const res = await call(made.routes[0], json({ text: '帮我规划下一步', commandName: 'goal', locale: 'zh' }))
  assert(res.status === 200 && res.json.command.source === 'fallback', '无命令注册表 → fallback')
  assert(res.json.command.description === '命令说明不可用', 'fallback 用契约通用文案')
  assert(!res.json.command.description.includes('目标模式') && !res.json.command.description.includes('goal'), 'fallback 描述不冒充注册表语义')
  assert(made.calls[0].system.includes('目标模式'), '内置兜底表提供命令语义')
}
{
  const made = routeOf({})
  const res = await call(made.routes[0], json({ text: 'plan next', commandName: 'goal', locale: 'en' }))
  assert(res.status === 200 && res.json.command.source === 'fallback', '无注册表且 en → fallback')
  assert(res.json.command.description === 'Command description unavailable', 'fallback en 通用文案')
  assert(made.calls[0].system.includes('Goal mode'), 'fallback en 命令语义进入 system')
}
{
  const made = routeOf({
    agents: { get: (id) => ({ id }) },
    commands: { list: () => [{ name: 'plan', description: '计划模式' }] },
  })
  const res = await call(made.routes[0], json({ text: '帮我规划下一步', sessionId: 's1', commandName: 'goal', locale: 'zh' }))
  assert(res.status === 200 && res.json.command.source === 'fallback' && res.json.command.description === '命令说明不可用', '注册表无对应 descriptor 时回退通用文案')
}
{
  const made = routeOf({})
  const res = await call(made.routes[0], json({ text: '你好', commandName: 'no such', locale: 'zh' }))
  assert(res.status === 200 && !('command' in res.json), '非法命令名忽略')
}

// 全局只读审计：整个测试文件跑下来，workspaceFiles 从未调用写方法，fs 只做路径解析
assert(allWfCalls.length > 0 && allWfCalls.every((m) => ['read', 'search', 'list'].includes(m)), 'workspaceFiles 全程零写方法调用')
assert(allFsCalls.every((m) => m === 'resolve' || m === 'contains'), 'fs 全程只调用 resolve/contains')

// 全局预算不变量：任何一次返回的 context 都不得越过 maxTokens，且 totalTokens 等于 files 求和
assert(contextObservations.length >= 20, '全局预算审计覆盖到足够多的上下文响应')
for (const c of contextObservations) {
  if (!c || !c.budget) continue
  assert(c.totalTokens <= c.budget.maxTokens, `totalTokens 从不超预算（${c.totalTokens} <= ${c.budget.maxTokens}）`)
  assert(c.totalTokens === c.files.reduce((sum, f) => sum + f.tokens, 0), 'totalTokens 始终等于 files token 求和')
  assert(c.files.every((f) => f.tokens <= c.budget.maxTokens), '单个文件 token 也不超总预算')
  if (c.files.length > 0) assert(c.skipped !== 'budget-exhausted', 'files 非空时不得出现 budget-exhausted')
  if (c.skipped === 'budget-exhausted') {
    assert(c.files.length === 0 && c.truncated === true && c.skippedFiles >= 1, 'budget-exhausted 仅当 files 为空且确有预算跳过')
  }
}

console.log(`\n✅ host 通过：${passed} 项断言`)
