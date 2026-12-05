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

function makeCtx(options = {}) {
  const routes = []
  const calls = []
  const ctx = {
    effect(fn) { fn() },
    webServer: {
      getOrigin: () => 'http://127.0.0.1:7443',
      register(route) { routes.push(route); return () => {} },
    },
    get(name) {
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
      return undefined
    },
  }
  return { ctx, routes, calls }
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
console.log(`\n✅ host 通过：${passed} 项断言`)
