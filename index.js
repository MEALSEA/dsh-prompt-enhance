/**
 * Prompt improve — Host 半（单个 ESM 文件、纯 JS、无构建、无第三方依赖）。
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
async function rewrite(ctx, selection, text, locale, signal) {
  const llm = ctx.get('llm')
  if (!llm) throw Object.assign(new Error('llm service unavailable'), { code: 'no_llm' })

  const system = SYSTEM[locale]
  const messages = [{ role: 'user', content: [{ type: 'text', text }] }]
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

/** 模型清单：`GET`，返回默认模型与可选列表；面板据此渲染右上角选择器。 */
async function handleModels(ctx, req, res) {
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' })
    res.end()
    return
  }
  if (!trusted(ctx, req)) {
    send(res, 403, { code: 'forbidden', message: 'untrusted origin' })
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
  if (!trusted(ctx, req)) {
    send(res, 403, { code: 'forbidden', message: 'untrusted origin' })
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

  const controller = new AbortController()
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS)

  try {
    const raw = await rewrite(ctx, selection, text, localeOf(payload.locale), controller.signal)
    const output = clean(raw)
    if (!output) {
      send(res, 502, { code: 'model', message: 'empty after clean: rawLen=' + String(raw).length })
      return
    }
    send(res, 200, { text: output })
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
