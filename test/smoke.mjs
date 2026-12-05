// 无浏览器冒烟测试：伪造 window.__ModuleLoader__ / React / DOM，验证包元数据、
// 槽位注册、芯片渲染与禁用逻辑、portal 浮层、规则引擎与能力探测。
// 运行：ELECTRON_RUN_AS_NODE=1 "/d/dsh/DeepSeek Harness.exe" test/smoke.mjs
import { readFileSync, statSync } from 'node:fs'

let passed = 0
const assert = (cond, msg) => {
  if (!cond) throw new Error('断言失败：' + msg)
  passed += 1
}
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))

// ---------------------------------------------------------------- 1. 包元数据
const pkg = readJson('package.json')
assert(pkg.name === '@local/prompt-enhance', '包名')
assert(pkg.type === 'module' && pkg.private === true, 'ESM + private')
assert(pkg.main === undefined, '无 main（由 exports 决定入口）')
assert(pkg.exports['.'] === './index.js', 'exports .')
assert(pkg.exports['./client'] === './client.js', 'exports ./client')
assert(pkg.exports['./locale/*.json'] === './locale/*.json', 'exports locale')
assert(pkg.exports['./icon'] === './icon.svg', 'exports icon')
assert(pkg.dsh.bundle.patch === './cordis.patch.yml', 'bundle patch')
assert(pkg.dsh.client.platform === 'web', 'client platform')
assert(pkg.dsh.client.immediately === true, 'client immediately')
assert(JSON.stringify(pkg.dsh.client.inject) === JSON.stringify(['@deepseek-ai/dsh-client-ui-conversation']), 'client inject')
for (const f of ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'locale/zh.json', 'locale/en.json', 'docs/DETAIL.md']) {
  assert(statSync(f).size > 0, '存在且非空：' + f)
}
assert(statSync('icon.svg').size <= 256 * 1024, 'icon ≤ 256 KiB')
assert(statSync('docs/DETAIL.md').size <= 1024 * 1024, 'DETAIL ≤ 1 MiB')

const zh = readJson('locale/zh.json')
const en = readJson('locale/en.json')
assert(zh.meta.title === '提示词增强', 'zh 标题')
assert(zh.meta.description.length > 10, 'zh 描述')
assert(zh.meta.detail === 'docs/DETAIL.md', 'zh 详情链接')
assert(en.meta.title === 'Improve prompt', 'en 标题')
assert(/^[A-Z]/.test(en.meta.title), 'en 标题句首大写')

assert(readFileSync('cordis.patch.yml', 'utf8').includes("name: '@local/prompt-enhance'"), 'patch 引用包名')
assert(readFileSync('icon.svg', 'utf8').trim().startsWith('<svg'), 'icon 是 SVG')
assert(!readFileSync('client.js', 'utf8').includes('composer.dock'), 'client.js 无旧槽位残留')

const idx = await import('../index.js')
assert(typeof idx.apply === 'function', 'Host 半导出 apply')

// ---------------------------------------------------------------- 2. 浏览器替身
const styleEls = []
const makeEl = (tag) => ({
  tagName: tag,
  parentNode: null,
  setAttribute() {},
  remove() { this.parentNode = null },
})
globalThis.window = {
  innerWidth: 1280,
  innerHeight: 900,
  addEventListener() {},
  removeEventListener() {},
  __ModuleLoader__: { load(mod) { globalThis.__captured = mod } },
}
globalThis.document = {
  documentElement: { lang: 'zh' },
  head: { appendChild(el) { el.parentNode = this; styleEls.push(el) } },
  body: {},
  createElement: makeEl,
  addEventListener() {},
  removeEventListener() {},
}

const hooks = []
let cursor = 0
const React = {
  Fragment: 'Fragment',
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat(Infinity) }
  },
  useState(init) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = { v: typeof init === 'function' ? init() : init }
    return [hooks[i].v, (next) => {
      hooks[i].v = typeof next === 'function' ? next(hooks[i].v) : next
    }]
  },
  useRef(init) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = { v: { current: init } }
    return hooks[i].v
  },
  useEffect() {},
  useMemo(fn) { return fn() },
}
const createPortal = (children, container) => ({ type: 'portal', props: { children, container } })

globalThis.__captured = null
await import(new URL('../client.js', import.meta.url).href)
const mod = globalThis.__captured
assert(mod, 'client.js 调用了 __ModuleLoader__.load')
assert(mod.id === '@local/prompt-enhance', '模块 id 与包名一致')
const api = mod.factory((spec) => {
  if (spec === 'react') return React
  if (spec === 'react-dom') return { createPortal }
  throw new Error('未预期的模块：' + spec)
})
assert(JSON.stringify(api.inject) === JSON.stringify(['slots', 'locale']), 'inject 列表')
assert(typeof api.apply === 'function', '导出 apply')

// ---------------------------------------------------------------- 3. apply 装配
let injected = null
let registered = null
const injections = []
const registeredBy = {}
let dicts = null
const cleanups = []
const ctx = {
  effect(fn) { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
  locale: {
    register(ns, d) { dicts = d; return () => {} },
    // 与真实 locale 服务一致：扁平查表，缺 key 时回显 key 本身
    bind() { return (key) => (dicts && (dicts.zh[key] ?? dicts.en[key])) ?? key },
  },
  slots: {
    inject(key, cb) {
      injected = injected || { key, cb }
      injections.push({ key, cb })
    },
    register(opts, comp) {
      if (opts.name === 'conversation.input.left') registered = { opts, comp }
      registeredBy[opts.name] = { opts, comp }
      return () => {}
    },
  },
}
api.apply(ctx)
assert(dicts && dicts.zh && dicts.en, '注册了 zh/en 字典')
assert(dicts.zh['panel.title'] === '提示词增强', '文案已摊平为点分 key')
assert(dicts.zh['trigger.label'] === '优化提示词', 'trigger.label 可解析')
assert(dicts.en['panel.title'] === 'Improve prompt', 'en 文案已摊平')
assert(!Object.values(dicts.zh).some((v) => typeof v === 'object'), '字典值均为字符串')
assert(injected && injected.key === 'conversation.input.left', '注入 conversation.input.left')
injected.cb()
assert(registered.opts.name === 'conversation.input.left', '注册槽位名')
assert(registered.opts.id === 'prompt-enhance', '注册 id')
assert(registered.opts.order === 10, 'order = 10')
assert(cleanups.length >= 2, 'effect 登记了清理函数')
assert(styleEls.length === 1, '注入一份样式')
assert(styleEls[0].textContent.includes('.pe-popover'), '样式含浮层规则')
assert(styleEls[0].textContent.includes('var(--dsw-specific-menu)'), '浮层使用原生菜单底色')
assert(styleEls[0].textContent.includes('var(--dsw-elevation-panel)'), '浮层使用原生 elevation')
assert(styleEls[0].textContent.includes('var(--dsw-radius-lg)'), '浮层圆角对齐原生面板')
assert(!styleEls[0].textContent.includes('var(--dsw-alias-brand-primary)'), '不再用品牌色自绘强调色')
assert(styleEls[0].textContent.includes('@container (max-width: 560px)'), '窄卡片降级')

// ---------------------------------------------------------------- 4. 渲染
function expand(node, out = []) {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((n) => expand(n, out)); return out }
  if (typeof node.type === 'function') return expand(node.type(node.props), out)
  if (node.type === React.Fragment) { expand(node.children, out); return out }
  if (node.type === 'portal') { out.push(node); expand(node.props.children, out); return out }
  out.push(node)
  expand(node.children, out)
  return out
}
const find = (tree, pred) => expand(tree).find(pred)
const byClass = (cls) => (n) => n.props && n.props.className === cls

const draftState = (patch = {}) => ({
  draft: '帮我改一下这段代码',
  phase: 'plain',
  draftRev: 1,
  occurrences: [],
  ...patch,
})
function mount(inputState) {
  cursor = 0
  const props = { useInput: (sel) => sel(inputState), inputActions: { setDraft() {} } }
  return expand(registered.comp(props))
}

let nodes = mount(draftState())
const chip = nodes.find(byClass('pe-trigger'))
assert(chip, '渲染出芯片')
assert(chip.props.disabled === false, '草稿正常时可用')
assert(chip.props['aria-haspopup'] === 'dialog', 'aria-haspopup')
assert(chip.props['aria-expanded'] === false, '初始未展开')
assert(chip.props['aria-label'] === '优化提示词', '芯片无障碍标签已本地化')

assert(mount(draftState({ draft: '   ' })).find(byClass('pe-trigger')).props.disabled === true, '空草稿禁用')
assert(mount(draftState({ phase: 'sending' })).find(byClass('pe-trigger')).props.disabled === true, '发送中禁用')
assert(mount(draftState({ occurrences: [{}] })).find(byClass('pe-trigger')).props.disabled === true, '含 chips 禁用')

// 命令/引用前缀：`/goal` 这类芯片会把 phase 置为 claimed；此时只优化前缀后的正文，写回时保留前缀。
const commandState = (patch = {}) => draftState({
  draft: '/goal 帮我改一下这段代码',
  phase: 'claimed',
  claim: { name: 'goal', token: '/goal ' },
  occurrences: [{ offset: 0, length: 5, source: 'command', clipboardText: '/goal' }],
  ...patch,
})
assert(mount(commandState()).find(byClass('pe-trigger')).props.disabled === false, '命令 + 正文时可用')
assert(mount(commandState({ draft: '/goal ', occurrences: [{ offset: 0, length: 5 }] })).find(byClass('pe-trigger')).props.disabled === true, '只有命令没有正文时禁用')
assert(mount(commandState({ occurrences: [{ offset: 0, length: 5 }, { offset: 7, length: 6 }] })).find(byClass('pe-trigger')).props.disabled === true, '命令后还有引用芯片时禁用')
// 有命令芯片就能定位前缀，claim 缺失不影响写回（claimed 不是冻结态）。
assert(mount(commandState({ claim: undefined })).find(byClass('pe-trigger')).props.disabled === false, '有命令芯片时 claim 缺失仍可用')
assert(mount(draftState({ phase: 'claimed' })).find(byClass('pe-trigger')).props.disabled === true, 'claimed 却既无命令也无 claim 时禁用')

// 点击展开 → portal 浮层
chip.props.onClick()
nodes = mount(draftState())
const portal = nodes.find((n) => n.type === 'portal')
assert(portal && portal.props.container === document.body, '浮层 portal 到 body')
const pop = nodes.find(byClass('pe-popover'))
assert(pop && pop.props.role === 'dialog', '浮层 role=dialog')
assert(pop.props.style.position === 'fixed', '浮层 fixed 定位')
assert(nodes.some((n) => n.props && n.props.className === 'pe-status-title'), '状态行渲染')
assert(nodes.some((n) => n.props && n.props.className === 'pe-muted'), '生成中提示')
const title = nodes.find(byClass('pe-status-title'))
assert(title.children[1] === '提示词增强', '状态行标题是中文而不是 key')
assert(nodes.some((n) => n.type === 'svg'), '图标为内联 SVG（跟随主题色）')
const texts = nodes.flatMap((n) => (n.children || []).filter((c) => typeof c === 'string'))
assert(!texts.some((s) => s.includes('✨')), '文案不再使用 emoji')
assert(texts.some((s) => s.startsWith('尚未调用模型')), '打开面板先进入确认态（不发请求）')
assert(texts.includes('开始优化'), '确认态提供"开始优化"按钮')
assert(!nodes.some((n) => n.props && n.props.className === 'pe-loading'), '确认态不进入生成中')
assert(!texts.some((s) => /^(panel|trigger)\./.test(s)), '没有回显原始文案 key')

// 模型选择器：右上角按钮 → 下拉容器（目录在打开时异步拉取）
const modelBtn = nodes.find(byClass('pe-model-btn'))
assert(modelBtn, '面板右上角有模型选择按钮')
assert(modelBtn.props['aria-haspopup'] === 'listbox', '模型按钮打开 listbox')
assert(modelBtn.children.some((c) => c && c.props && c.props.className === 'pe-model-name'), '按钮显示当前模型名')
assert(modelBtn.children.some((c) => c && c.type === 'svg'), '按钮带下拉箭头图标')
modelBtn.props.onClick()
nodes = mount(draftState())
const modelOpen = nodes.find(byClass('pe-model-btn'))
assert(modelOpen.props['aria-expanded'] === 'true', '点击后展开模型下拉')
assert(nodes.some(byClass('pe-model-menu')), '渲染下拉容器')
assert(nodes.flatMap((n) => (n.children || []).filter((c) => typeof c === 'string')).includes('加载模型列表…'), '未拉到目录时显示加载中')
modelOpen.props.onClick()
nodes = mount(draftState())
assert(!nodes.some(byClass('pe-model-menu')), '再次点击收起下拉')

// ---------------------------------------------------------------- 5. 引擎
const { enhanceWithRules, cleanModelText, probe, enhance } = api.__test__
const r1 = enhanceWithRules('帮我改一下这段代码，快一点')
assert(r1.text !== '帮我改一下这段代码，快一点', '规则命中')
assert(JSON.stringify(r1.notes.map((n) => n.id)) === JSON.stringify(['format', 'constraint']), 'format+constraint 同时命中')
assert(r1.notes.every((n) => n.label.startsWith('panel.note.')), 'notes 走文案 key')
const again = enhanceWithRules(r1.text)
assert(again.text === r1.text && again.notes.length === 0, '幂等')
assert(enhanceWithRules('你好，帮我写个函数').text.startsWith('帮我写个函数'), '去句首寒暄')
assert(enhanceWithRules('快一点！！！').text === '快一点！', '压缩重复标点')
assert(enhanceWithRules('  多  空白 \n\n\n 尾  ').text === '多  空白 \n\n 尾', 'trim 折叠空行')
assert(enhanceWithRules('帮我看看这段报错').text.endsWith('不要解释修改过程。'), '缺格式线索时追加输出要求')
assert(enhanceWithRules('把文档翻译成英文').text === '把文档翻译成英文', '无代码线索不追加格式要求')

assert(cleanModelText('```\n增强后：你好\n```') === '你好', '清洗围栏与前缀')
assert(cleanModelText('a'.repeat(20000)).length === 12000, '截断超长模型输出')

const savedFetch0 = globalThis.fetch
globalThis.fetch = undefined
assert(probe() === 'rules', '无 fetch 环境 probe=rules')
const fallbackT = api.__test__.makeT((key) => key)
assert(fallbackT('panel.title') === '提示词增强', 'locale 服务查不到时本地字典兜底（zh）')
assert(Object.keys(api.__test__.ZH).every((k) => k.includes('.')), '文案 key 全部为点分扁平 key')
const auto = await enhance({ text: '帮我改一下这段代码' })
assert(auto.channel === 'rules' && auto.degraded === true && auto.degradedCode === 'unsupported', '无通道时 auto 降级到规则并标记 unsupported')
globalThis.fetch = savedFetch0
await enhance({ text: 'x'.repeat(8001) }).then(
  () => { throw new Error('超长输入应被拒绝') },
  (e) => assert(e.code === 'too_long', '超长输入 code=too_long'),
)
await enhance({ text: '   ' }).then(
  () => { throw new Error('空输入应被拒绝') },
  (e) => assert(e.code === 'empty', '空输入 code=empty'),
)

// ---------------------------------------------------------------- 6. 模型通道（HTTP 桥）
const realFetch = globalThis.fetch
globalThis.location = { protocol: 'http:' }
assert(probe() === 'model', 'HTTP 页面探测到模型通道')

let seen = null
globalThis.fetch = async (url, init) => {
  seen = { url, init }
  return { ok: true, status: 200, json: async () => ({ text: '```\n增强后：更准确的提示词\n```' }) }
}
const httpModel = await enhance({ text: '帮我写个函数', mode: 'model', locale: 'zh' })
assert(httpModel.channel === 'model', 'model 模式走 HTTP 通道')
assert(httpModel.text === '更准确的提示词', '模型输出被清洗')
assert(seen.url === '/api/prompt-enhance/enhance', '请求打到插件 Host 路由')
assert(seen.init.method === 'POST' && seen.init.credentials === 'same-origin', 'POST + 同源凭据')
assert(JSON.parse(seen.init.body).text === '帮我写个函数', '请求体带原文')
assert(JSON.parse(seen.init.body).locale === 'zh', '请求体带 locale')

globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })
await enhance({ text: '你好', mode: 'model' }).then(
  () => { throw new Error('缺少路由应报 unsupported') },
  (e) => assert(e.code === 'unsupported', '404 → unsupported'),
)

// api-gateway 的 /api 前缀路由会先命中并返回文本 401 unauthorized —— 不是本插件路由
globalThis.fetch = async () => ({
  ok: false,
  status: 401,
  json: async () => { throw new SyntaxError('unexpected token') },
})
await enhance({ text: '你好', mode: 'model' }).then(
  () => { throw new Error('网关 401 应报 unsupported（未接线）') },
  (e) => assert(e.code === 'unsupported', '网关 401（非 JSON）→ unsupported'),
)

globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ code: 'forbidden', message: 'untrusted origin' }) })
await enhance({ text: '你好', mode: 'model' }).then(
  () => { throw new Error('跨源应报 forbidden') },
  (e) => assert(e.code === 'forbidden', '403 {code:forbidden} → forbidden'),
)

globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => ({ code: 'model', message: 'model failure' }) })
await enhance({ text: '你好', mode: 'model' }).then(
  () => { throw new Error('模型失败应报 model') },
  (e) => assert(e.code === 'model', '502 → model'),
)

// 主路由被网关接管（非本插件路由）→ 自动换备用路由
{
  const hits = []
  globalThis.fetch = async (url) => {
    hits.push(url)
    if (url.startsWith('/api/')) return { ok: false, status: 401, json: async () => { throw new SyntaxError('not json') } }
    return { ok: true, status: 200, json: async () => ({ text: '备用路由结果' }) }
  }
  const viaAlt = await enhance({ text: '帮我写个函数', mode: 'model' })
  assert(viaAlt.channel === 'model' && viaAlt.text === '备用路由结果', '主路由失效时走备用路由')
  assert(hits[0].startsWith('/api/') && hits[1].startsWith('/x-'), '先试主路由、再试备用路由')
}

globalThis.fetch = async () => { throw new TypeError('fetch failed') }
const degraded = await enhance({ text: '帮我改一下这段代码' })
assert(degraded.channel === 'rules' && degraded.degraded === true, 'auto 模型失败 → 规则结果 + degraded')
assert(degraded.degradedCode === 'offline', 'degraded 记录失败码')

// ---------------------------------------------------------------- 6.1 模型选择
{
  globalThis.fetch = async (url) => {
    if (String(url).includes('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          default: { provider: 'deepseek', model: 'deepseek-chat' },
          models: [
            { provider: 'deepseek', model: 'deepseek-chat', name: 'DeepSeek Chat' },
            { provider: 'deepseek', model: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
          ],
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({ text: '改写后' }) }
  }
  const catalog = await api.__test__.fetchModels()
  assert(catalog && catalog.models.length === 2, 'fetchModels 拉到两个模型')
  assert(catalog.default && catalog.default.model === 'deepseek-chat', 'fetchModels 带默认模型')
  assert(catalog.models[1].name === 'DeepSeek Reasoner', 'fetchModels 保留可读名称')

  let body = null
  globalThis.fetch = async (url, init) => {
    body = init && init.body ? JSON.parse(init.body) : null
    return { ok: true, status: 200, json: async () => ({ text: '改写后' }) }
  }
  const picked = { provider: 'deepseek', model: 'deepseek-reasoner', name: 'DeepSeek Reasoner' }
  const pickedRes = await enhance({ text: '帮我写个函数', mode: 'model', locale: 'zh', selection: picked })
  assert(pickedRes.channel === 'model' && pickedRes.text === '改写后', '指定模型时走模型通道')
  assert(body.provider === 'deepseek' && body.model === 'deepseek-reasoner', '请求体带所选模型')
  assert(body.text === '帮我写个函数' && body.locale !== undefined, '请求体仍带原文与 locale')
}

{
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: (k) => { store.delete(k) },
  }
  api.__test__.storeModel({ provider: 'deepseek', model: 'deepseek-reasoner', name: 'DeepSeek Reasoner' })
  const restored = api.__test__.readStoredModel()
  assert(restored && restored.model === 'deepseek-reasoner', '模型选择写入 localStorage')
  api.__test__.storeModel(null)
  assert(api.__test__.readStoredModel() === null, '清除选择后回落到默认模型')
  delete globalThis.localStorage
}
delete globalThis.location
globalThis.fetch = undefined
assert(probe() === 'rules', '无 http 环境回落到规则通道')
globalThis.fetch = realFetch

// ---------------------------------------------------------------- 8. 齿轮入口与插件设置页
{
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: (k) => { store.delete(k) },
  }
  const t = api.__test__.normalizeSettings
  assert(t({}) .fontSize === 'follow', '默认字号跟随界面')
  assert(t({ fontSize: 'weird' }).fontSize === 'follow', '非法字号被忽略')
  assert(t({ mode: 'model' }).mode === 'model', '增强方式可读回')
  assert(t({ timeoutSec: '30' }).timeoutSec === 30, '超时秒数字符串被归一')
  assert(t({ timeoutSec: 99 }).timeoutSec === 20, '非法超时回落默认')
  assert(t({ debug: true }).debug === true, '调试开关可读回')
  assert(t({}).language === 'auto', '默认语言跟随 DSH')
  assert(t({ language: 'en' }).language === 'en', '语言可锁定为 EN')
  assert(t({ language: 'zh' }).language === 'zh', '语言可锁定为 CN')
  assert(t({ language: 'fr' }).language === 'auto', '不支持的语言回落跟随')

  api.__test__.updateSettings({ fontSize: 'compact', mode: 'rules' })
  assert(store.get('prompt-enhance:settings') !== undefined, '设置写入 localStorage')
  assert(api.__test__.readSettings().fontSize === 'compact', '设置可读回')
  assert(api.__test__.readSettings().mode === 'rules', '模式写入后读回')

  // 语言锁定后 t() 立刻切换（DSH 是 zh，锁定 en 应输出英文）
  const serviceT = (key) => key
  api.__test__.updateSettings({ language: 'auto' })
  assert(api.__test__.activeLanguage() === 'zh', 'auto 时跟随 DSH（当前 zh）')
  const zhT = api.__test__.makeT(serviceT)
  assert(zhT('trigger.label') === '优化提示词', 'auto 时输出中文')
  api.__test__.updateSettings({ language: 'en' })
  assert(api.__test__.activeLanguage() === 'en', '锁定 EN 后生效语言为 en')
  const enT = api.__test__.makeT(serviceT)
  assert(enT('trigger.label') === 'Improve prompt', '锁定 EN 后输出英文')
  assert(api.__test__.promptLocale() === 'en', '锁定 EN 时请求语言为 en')
  api.__test__.updateSettings({ language: 'auto' })
  assert(api.__test__.promptLocale() !== '', '跟随模式仍下发 DSH locale')

  api.__test__.resetSettings()
  assert(api.__test__.readSettings().fontSize === 'follow', '恢复默认字号')
  assert(api.__test__.readSettings().mode === 'auto', '恢复默认模式')
  assert(api.__test__.readSettings().language === 'auto', '恢复默认语言（跟随）')
  delete globalThis.localStorage
}

// 设置栏里也注册了一节
const sectionInject = injections.find((i) => i.key === 'settings.section')
assert(sectionInject, '注入 settings.section')
sectionInject.cb()
const section = registeredBy['settings.section']
assert(section && section.opts.id === 'prompt-enhance', '设置节 id')
assert(section.opts.order === 30, '设置节 order = 30')
assert(typeof section.opts.label === 'function', '设置节 label 为 thunk（随语言重读）')
assert(section.opts.label() === '提示词增强', '设置节标题已本地化')

// 齿轮：确认态底部左侧
injected.cb()
hooks.length = 0
cursor = 0
mount(draftState()).find(byClass('pe-trigger')).props.onClick()
nodes = mount(draftState())
const gear = nodes.find(byClass('pe-gear'))
assert(gear, '确认态左下角渲染齿轮')
assert(gear.props['aria-label'] === '提示词增强设置', '齿轮有无障碍标签')
const footer = nodes.find(byClass('pe-footer'))
assert(footer, '底部一行收纳齿轮与动作按钮')
assert(gear.props.onClick === undefined || typeof gear.props.onClick === 'function', '齿轮可点击')

// 浮层字号档位与缩放
assert(pop.props['data-pe-font'] === 'follow', '浮层默认字号跟随界面')
assert(styleEls[0].textContent.includes('--pe-scale'), '样式含字号缩放变量')
assert(styleEls[0].textContent.includes('var(--dsh-content-font-size'), '字号跟随 DSH 内容字号')
assert(styleEls[0].textContent.includes('.pe-gear'), '样式含齿轮按钮')
assert(styleEls[0].textContent.includes('.pe-seg'), '样式含分段控件')

// 设置页渲染（齿轮进入后由 view 状态切换；直接渲染组件）
const settingsTree = expand(registeredBy['settings.section'].comp())
const isSeg = (n) => n.props && typeof n.props.className === 'string' && n.props.className.split(' ')[0] === 'pe-seg-item'
const segItems = settingsTree.filter(isSeg)
assert(segItems.filter((n) => n.props.className.includes('pe-seg-on')).length === 4, '每组各有一个当前选中项')
assert(settingsTree.some(byClass('pe-row')), '设置项按行渲染')

// 语言选项卡：只有 CN / EN 两项，且跟随模式下不出现"恢复跟随"链接
const langLabels = segItems.map((n) => (Array.isArray(n.children) ? n.children.join('') : String(n.children)))
assert(langLabels.includes('CN') && langLabels.includes('EN'), '语言选项卡含 CN / EN')
assert(segItems.length === 11, '四个分段控件共 11 个选项（字号 3 + 语言 2 + 方式 3 + 超时 3）')
const hasFollow = (tree) => tree.some((n) => n.props && typeof n.props.className === 'string' && n.props.className.includes('pe-lang-follow'))
assert(!hasFollow(settingsTree), '跟随模式下不显示恢复跟随链接')

// 锁定语言后：EN 高亮、出现"恢复跟随 DSH 语言"
api.__test__.updateSettings({ language: 'en' })
const pinnedTree = expand(registeredBy['settings.section'].comp())
const pinnedOn = pinnedTree.filter(isSeg).filter((n) => n.props.className.includes('pe-seg-on'))
assert(pinnedOn.some((n) => String(n.children) === 'EN'), '锁定 EN 时 EN 选项卡高亮')
const followLink = pinnedTree.find((n) => n.props && typeof n.props.className === 'string' && n.props.className.includes('pe-lang-follow'))
assert(followLink, '锁定后出现"恢复跟随"链接')
assert(String(followLink.children) === 'Follow DSH language', '锁定 EN 后链接文案跟随语言')
followLink.props.onClick()
assert(api.__test__.readSettings().language === 'auto', '点"恢复跟随"回到 auto')

// ---------------------------------------------------------------- 10. 命令模式（/goal、/plan 等）
const { analyzeDraft, planWrite } = api.__test__
const CMD_DRAFT = '/goal 帮我改一下这段代码，快一点'
const cmdView = analyzeDraft({
  draft: CMD_DRAFT,
  phase: 'claimed',
  claimToken: '/goal ',
  occurrences: [{ offset: 0, length: 5 }],
})
assert(cmdView.kind === 'command', '识别命令前缀')
assert(cmdView.prefix === '/goal ', '前缀保留命令与分隔空格')
assert(cmdView.body === '帮我改一下这段代码，快一点', '正文不含命令')
assert(cmdView.start === 6 && cmdView.end === CMD_DRAFT.length, '写回区间正好覆盖正文')
const cmdPlan = planWrite({ text: CMD_DRAFT, rev: 7, view: cmdView }, '请修改以下代码')
assert(cmdPlan.mode === 'insert', '命令模式用 insertText 而不是整段 setDraft')
assert(cmdPlan.span.start === 2 && cmdPlan.span.end === 2 + cmdView.body.length, 'span 用 detect 坐标且只覆盖正文')
assert(cmdPlan.span.draftRev === 7, 'span 带 draftRev 做 CAS')
assert(cmdPlan.text === '请修改以下代码', '只写回正文部分')
assert(planWrite({ text: 'x', rev: 3, view: { kind: 'plain' } }, 'y').mode === 'set', '普通模式仍整段替换')
const cmdOnly = analyzeDraft({ draft: '/plan', phase: 'claimed', claimToken: '/plan ', occurrences: [{ offset: 0, length: 5 }] })
assert(cmdOnly.kind === 'blocked' && cmdOnly.reason === 'empty', '只有命令时不可优化')
const cmdFree = analyzeDraft({ draft: '帮我改一下这段代码', phase: 'plain', claimToken: '', occurrences: [] })
assert(cmdFree.kind === 'plain' && cmdFree.body === '帮我改一下这段代码', '普通草稿整段优化')

// 引用芯片作为前缀（没有命令）同样可用：只替换前缀后面的正文。
const refDraft = '@src/a.md 帮我改一下这段代码'
const refView = analyzeDraft({
  draft: refDraft,
  phase: 'plain',
  claimToken: '',
  occurrences: [{ offset: 0, length: 9 }],
})
assert(refView.kind === 'command' && refView.body === '帮我改一下这段代码', '引用前缀只优化正文')
assert(refView.start === 10, '引用前缀的正文起点（clipboard 坐标）')
const refPlan = planWrite({ text: refDraft, rev: 4, view: refView }, '请修改代码')
assert(refPlan.mode === 'insert' && refPlan.span.start === 2, '引用前缀用 insertText（detect 坐标）')
assert(refPlan.span.end === 2 + refView.body.length, '引用前缀的写回区间只覆盖正文')
const twoChips = analyzeDraft({
  draft: '@a.md @b.md 改写这段',
  phase: 'plain',
  claimToken: '',
  occurrences: [{ offset: 0, length: 5 }, { offset: 6, length: 5 }],
})
assert(twoChips.kind === 'command' && twoChips.body === '改写这段', '多个前缀芯片仍可用')
const midChip = analyzeDraft({
  draft: '改一下 @a.md 这段',
  phase: 'plain',
  claimToken: '',
  occurrences: [{ offset: 4, length: 5 }],
})
assert(midChip.kind === 'blocked' && midChip.reason === 'chips', '正文中间有引用仍禁用')
const offChip = analyzeDraft({
  draft: '@a.mdx 帮我改这段',
  phase: 'plain',
  claimToken: '',
  occurrences: [{ offset: 0, length: 5 }],
})
assert(offChip.kind === 'blocked' && offChip.reason === 'chips', '芯片边界不在词边界时保守禁用')

// 面板确认态：明确告诉用户命令会保留、只优化正文
hooks.length = 0
const cmdState = commandState()
mount(cmdState).find(byClass('pe-trigger')).props.onClick()
const cmdNodes = mount(cmdState)
const cmdTexts = cmdNodes.flatMap((n) => (n.children || []).filter((c) => typeof c === 'string'))
assert(cmdTexts.some((s) => s.includes('只优化它们后面的正文')), '确认态提示命令模式')
const cmdOriginal = cmdNodes.find((n) => n.props && n.props.className === 'pe-block pe-block-original')
assert(String(cmdOriginal.children) === '/goal 帮我改一下这段代码', '原文块显示完整草稿（含命令）')

// 回归：DSH 规范化命令芯片会推进 draftRev 但不改文本，不能因此判"草稿被修改过"
const { bodyOf } = api.__test__
const opened = analyzeDraft({ ...cmdState, draftRev: 7 })
const normalized = analyzeDraft({ ...cmdState, draftRev: 8 })
assert(bodyOf(opened) === bodyOf(normalized), 'revision 推进但正文未变 → 不算冲突')
assert(bodyOf(normalized) === '帮我改一下这段代码', '正文取值跳过命令前缀')
const edited = analyzeDraft({ ...cmdState, draft: '/goal 换个说法', draftRev: 8 })
assert(bodyOf(normalized) !== bodyOf(edited), '正文变了才算冲突')
assert(bodyOf(analyzeDraft({ ...cmdState, draft: '/goal ', draftRev: 8 })) === null, '正文为空时视为不可用')
// 写回用"当前" revision，而不是打开面板时的旧快照
const fresh = { text: '/goal 帮我改一下这段代码', rev: 8, view: normalized }
const freshPlan = planWrite(fresh, '请修改这段代码', 8)
assert(freshPlan.mode === 'insert' && freshPlan.span.draftRev === 8, '写回 span 带当前 draftRev')
// 区间必须是 detect 坐标：命令芯片在 detect 投影里只占 1 个字符（clipboard 坐标是 5 个）
assert(normalized.start === 6, 'clipboard 坐标的正文起点')
assert(normalized.detectStart === 2, 'detect 坐标的正文起点（芯片折算为 1 字符）')
assert(normalized.detectEnd === 11, 'detect 坐标的正文终点')
assert(freshPlan.span.start === 2 && freshPlan.span.end === 2 + normalized.body.length, '写回区间用 detect 坐标并且只覆盖正文')
// 引用芯片前缀同理：'@a.md' 在 detect 坐标里也只占 1 个字符
const atState = { draft: '@a.md 帮我改这段', phase: 'plain', claimToken: '', occurrences: [{ offset: 0, length: 5 }] }
const atView = analyzeDraft(atState)
assert(atView.kind === 'command' && atView.start === 6, '引用芯片前缀的 clipboard 起点')
assert(atView.detectStart === 2 && atView.detectEnd === 7, '引用芯片前缀的 detect 区间')
// 正文里换行不会改变折算（两种投影都各占 1 个字符）
const multi = analyzeDraft({ draft: '/goal 第一段\n第二段', phase: 'claimed', claimToken: '/goal ', occurrences: [] })
assert(multi.detectStart === 2 && multi.detectEnd === 2 + '第一段\n第二段'.length, '多行正文的 detect 区间')

console.log(`\n✅ smoke 通过：${passed} 项断言`)