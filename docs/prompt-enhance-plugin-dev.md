# DeepSeek Harness 提示词增强插件 · 开发文档

> 版本：v0.1（设计稿，待评审）
> 状态：设计文档，不含可直接安装的成品包
> 本文是开发过程文档，保留逐轮实测记录；文中出现的本机路径、端口（如 `127.0.0.1:xxxx`）均为示例，请以你本机的实际环境为准。
>
> 目标环境：DeepSeek Harness Desktop 发行版（Electron，Web GUI 于 `http://127.0.0.1:7443`）
> 适用读者：本插件的实现者与评审者

---

## 0. 阅读指引

本文档描述一个"提示词增强"（Prompt Enhance）插件的完整设计，重点回答四个问题：

1. 怎样改？——插件读取用户输入框里的草稿，改写得更准确，再写回输入框（§4、§6、§7）。
2. 用户怎么知道？——输入框卡片内、工具行里（与"权限"控件同一行、紧随其右）有一个小按钮，点开后在按钮上方浮出确认面板，展示"原文 → 增强后"与变动说明，用户确认后才写入（§5）。
3. 怎样最简洁？——只要一个客户端脚本 + 一份极薄的宿主代码，不新增构建步骤（§2、§8、§9）。
4. 为什么用 JS？——纯 JS 实现，可直接被 Harness 的 `__ModuleLoader__` 加载，无需 TypeScript 编译链（§9）。

文中每个关键结论都在 §13.2 标注了源码位置（`文件:行号`），§13.3 给出"已验证 / 未验证"清单，避免把推测当事实。

---

## 1. 背景与目标

### 1.1 要解决的问题

用户常在输入框里写下模糊、口语化、缺少约束的提示词，例如：

> "帮我改一下这段代码，快一点"

这类提示词缺少：输出格式、约束条件、上下文、长度要求。模型需要用户反复补充，交互成本高。

本插件在**提交之前**，把草稿改写成更结构化、更准确的提示词，并且**把改动摊开给用户看**，由用户决定是否采用。它不替用户发消息，只改草稿。

### 1.2 验收标准

| 编号 | 验收标准 | 判定方式 |
| --- | --- | --- |
| A1 | 能读取当前输入框草稿，改写后写回输入框，且不破坏引用标签（chips）、不误伤正在发送的状态 | 手动用例 §11.1 第 1、6、7 条 |
| A2 | 用户能看到"原文 / 增强后 / 改了什么"，并明确点击"应用"后才写入 | 手动用例 §11.1 第 2、3 条 |
| A3 | 入口在输入框卡片内、与权限控件同一行的工具行里，折叠时只是一枚小芯片；点击在芯片上方浮出确认面板，`Esc` 收起，且不改变窗口/卡片布局 | 手动用例 §11.1 第 4、5 条 |
| A4 | 纯 JavaScript 实现，单个客户端脚本约 300–400 行，无需前端构建，宿主侧代码极薄 | 代码评审 + §8.1 |

### 1.3 非目标

- 不做"自动发送"：插件不调用 `submit()`，改写结果只落在草稿里。
- 不做多轮对话式优化（v1 单次改写；"重新生成"只是再跑一次）。
- 不接管全局快捷键，不做侧边栏、不做独立设置页。
- 不修改用户已发送的历史消息，不写会话日志。
- 不引入第三方依赖（不使用 npm 包），避免构建与授权面。

---

## 2. 范围与交付形态

### 2.1 插件包形态

DSH 的持久化插件以 **bundle** 形式交付：一个普通目录包，`package.json` 里声明 `dsh.bundle.patch`，通过 `plugin_manager` 的 `install_bundle`（target 传绝对包目录）安装。安装动作会写入当前 profile 的 `package.json` 与 `cordis.patch.yml`，**不要手工改 profile**（`references/plugin-development.md`）。

本插件是 **Host + Client 双半包**：

- Host 半（`index.js`）：v1 只有一个空 `apply()`，或最多暴露一个供通道 A 使用的服务方法（§6.4）。
- Client 半（`client.js`）：全部界面与规则引擎都在这里，由 DSH 的模块加载器在 Web 端执行。

### 2.2 目录结构

```text
prompt-enhance/                  # 包目录（工作区内，最后用绝对路径安装）
├── package.json                 # 清单：dsh.bundle + dsh.client + exports
├── cordis.patch.yml             # 插入插件行
├── index.js                     # Host 半：v1 空实现（export function apply() {}）
├── client.js                    # Client 半：全部逻辑（唯一真正的代码文件）
├── rules.js                     # 可选：规则引擎；若坚持"单文件"可并入 client.js
├── locale/
│   ├── zh.json                  # meta.title / meta.description + 界面文案
│   └── en.json
├── docs/
│   ├── DETAIL.md                # 可选：插件详情页文档（meta.detail 指向它）
│   └── preview.svg              # 可选：详情页配图
└── icon.svg                     # 插件图标（≤256 KiB，原创或可再分发）
```

`client.js` 之外的 JS 文件只在"引擎需要独立演化"时才拆出；默认按 §12.3 的"单文件优先"策略合并。

### 2.3 运行位置与生命周期

- Client 半在 **Web 端**运行，`dsh.client.platform = "web"`，`immediately: true`（`references/ui-plugin.md` 的装饰器模板约定）。
- 它**不是**普通浏览器脚本：由 `window.__ModuleLoader__.load({ id, factory(require) })` 加载，`require('react')` 由宿主提供，但没有 JSX 编译，因此一律用 `React.createElement`（下称 `h`）。
- 生命周期：`factory` 只做纯声明（不产生副作用）；真正的注册放在返回对象的 `apply(ctx)` 里，并用 `ctx.effect` / `ctx.on` 登记清理函数（`references/ui-plugin.md`）。
- 风格约束：只用 `--dsw-alias-*` 主题令牌，不替换应用根节点、不往 `document.body` 追加节点、不读其它插件的 DOM。

---

## 3. 关键约束（实测）

这一节是本文档最重要的一节。下面的约束不是设计偏好，而是本运行时里**被源码或实测证伪**的边界；绕过它们的设计都不可行。

| # | 约束 | 证据 | 对本设计的影响 |
| --- | --- | --- | --- |
| C1 | Client 端**不能新增 Remote 命名空间**。可调用能力在构建期由 `@deepseek-ai/dsh-api-remotes` 的价值导入静态确定，Client 不在运行时发现 Host 的 Service。 | `node_modules/@deepseek-ai/dsh-api-remotes/README.md`："The capability set is fixed by explicit build-time value imports; the Client does not discover the Host's active Services or Remote definitions at runtime. Additional capabilities require an explicit `/remote` value import and mount in this assembly." | 纯 bundle 形态下，浏览器端拿不到 `ctx.llm`，也**没有**现成的 `llm/stream` 远程方法（其客户端装配只挂载了 Commands、settings、Session/Workspace Controller、动态 Cordis 等）。 |
| C2 | `host.call(method, args)` / `harness.handle(method, fn)` **只对动态 Cordis 插件开放**，普通 bundle 的 client 半没有这对沙箱动词。 | `@deepseek-ai/dsh-cordis-client-runner/src/client/index.ts:132-170`；`@deepseek-ai/dsh-cordis-host-runner/src/host/guard.ts:595-620`；`sandbox.ts:105` 注入 `harness: { defineTool, registerTool, ... }` | 想要"Client 半问 Host 半要改写结果"，要么走通道 A（重构建），要么走通道 B（动态插件）。 |
| C3 | Typert 远程方法需要**生成产物**（`typert.host.js` / `typert.remote-client.js`）与 Typert 生成器、`@deepseek-ai/dsh-typert-loader`，只能在构建期产出。 | `@deepseek-ai/dsh-typert-loader`；生成的 client 产物扫描可见 `typert.remote-client.js` | 手写纯 JS 无法补上通道 A；通道 A 必须改 app 仓库并重新构建（§9.7）。 |
| C4 | 会话命令**不回传文本**。`session.command(line)` 只返回 `{ matched: boolean }`，结果只能以流程节点形式渲染。 | `@deepseek-ai/dsh-api-session-controller/src/client/sessions/session.ts:406-417`，注释明确 "outcomes render as flow nodes, never as a response echo" | 不能借命令机制当"改写函数"的返回值通道。 |
| C5 | `inputActions.setDraft(text)` 会**抹掉行内引用 chips**；公共接口对 `phase` 没有冻结保护。 | `dsh-client-ui-conversation/src/client/input/facade.ts:229`；`InputState.occurrences` 为只读，`occurrences.length > 0` 即存在 chips | 整段替换只用于"普通文本且无 chips"；命令前缀改用 `insertText(body, { start, end, draftRev })` 只替换正文（§5.8、§7.4）。 |
| C6 | 工具行在**任务活动面板展开时被隐藏**；`.row` 是 `container-type: inline-size`，卡片窄于 560px 时内置控件按 `@container` 收窄。 | `InputBar.tsx:504-534`（`.tools` 上 `hidden={activity}`）；`InputBar.module.css:273-289`（`container-type: inline-size`）、`:327-333`（`@container (max-width: 560px)`） | activity 展开期间入口随整行隐藏（用户主动展开的活动面板，可接受，§10 第 2 条）；本插件按钮在窄卡片下必须降级为纯图标，不得撑破工具行。 |
| C7 | 输入框相关 slot 的官方说明要求：**固定定位浮层必须 portal 到 `document.body`**，因为输入框卡片容器有裁剪。 | `contract/slots.ts:320`（`conversation.input.left` 的 purpose："fixed overlays must portal to the document body because the docked composer contains them"）；`ModelSelect.tsx:479-488` 同一做法 | 展开面板不得就地 `position:absolute`，必须 `createPortal` 并自行计算 fixed 坐标（§5.2、§9.2）。 |
| C8 | 插件必须在 `apply` 内注册、用 `ctx.effect` 清理；`factory` 不得产生副作用。 | `references/ui-plugin.md` | 结构固定为 `load({ factory }) → { inject, apply }`。 |

### 3.1 由此推导的设计结论

1. **入口放在 `conversation.input.left`**：它渲染在输入框卡片工具行里、权限控件右侧（`InputBar.tsx:529` 权限 → `:534` left），与权限"同一行"；不新增行、不改变卡片高度与窗口布局（§5.1 给出登记参数）。
2. **展开面板必须 portal 成浮层**：锚定触发按钮上方，超出可视区时自动 clamp；这是"不改变窗口布局"的唯一稳定做法（C7、§5.2）。
3. **读取草稿用 `useInput` 选择器，写入用 `inputActions.setDraft`**：这是唯一稳定、无需构建的输入通路。
4. **模型改写必须显式选择一条通道**（A 重构建 / B 动态插件），bundle 本身只能跑规则引擎（C）。三条通道在 §4.2 用一张决策表给出，v1 的"开箱即用"范围是 C。
5. **一切写回都要带版本校验**：`InputState.draftRev` 是唯一可用的乐观锁（§7.3）。

---

## 4. 总体架构

### 4.1 模块图

```text
┌─────────────────────────── Web 端（client.js） ───────────────────────────┐
│                                                                           │
│  conversation.input.left  （工具行内，权限控件右侧，与权限同一行）          │
│    └─ <EnhanceTrigger> 28px 芯片 ──点击──▶ <EnhancePanel>（portal 浮层）    │
│         │  useInput(s => s.draft / s.phase / s.draftRev / s.occurrences)  │
│         │  inputActions.setDraft(...)                                     │
│         ▼                                                                 │
│  enhance({ text, locale, signal })  ← 统一引擎契约                          │
│    ├─ 探测：probe() → model(H/A/B) 可用？                                   │
│    ├─ channel C：rules.js       （永远可用，模型失败时自动降级）             │
│    ├─ channel H：fetch('/api/prompt-enhance/enhance')（本插件 Host 半，默认）│
│    ├─ channel B：host.call(...) （仅动态 Cordis 插件形态可用）               │
│    └─ channel A：ctx.remote.xxx（需重新构建 app 后才存在）                  │
└───────────────────────────────────────────────────────────────────────────┘
                                │ 仅 H / B / A
┌───────────────────────────────▼───────────────────────────────────────────┐
│ Host 端                                                                   │
│  H：ctx.webServer.register({ path: '/api/prompt-enhance/enhance' })        │
│     → ctx.agentDefaultModel.currentSelection() → ctx.llm.stream(...)       │
│  B：harness.handle('prompt-enhance/enhance', fn) → ctx.llm.stream(...)     │
│  A：Host Service 方法 + Typert Remote 声明 → Client 生成物调用              │
└───────────────────────────────────────────────────────────────────────────┘
```

### 4.2 四条通道与决策表

| 通道 | 是否调用模型 | 是否需要构建 | 适用形态 | 本版状态 |
| --- | --- | --- | --- | --- |
| **H 插件 Host 半 + HTTP 路由** | 是 | 否 | 普通 bundle：Host 半注册同源路由，Client 半 `fetch` | ✅ v1 默认通路（§6.5、§9.6） |
| **C 规则引擎** | 否 | 否 | 任何形态，兜底 | ✅ v1 降级实现（§6.6） |
| **B 动态 Cordis 插件** | 是 | 否 | 由 `cordis_define` 挂载的双半动态包，Host 半用 `ctx.llm.stream`，Client 半用 `host.call` | ⚠️ 代码骨架（§6.5b），挂载流程未在本环境验证 |
| **A Typert Remote** | 是 | 是（改 app 源码 + 重新构建） | 要随发行版分发的正式插件 | ⚠️ 仅给出步骤（§6.4、§9.7），未在本环境验证 |

**给用户的明确结论**：通道 H 让"装个插件就默认走 LLM"成立 —— Client 半拿不到模型，但插件自己的 Host 半能拿到 `ctx.llm`，两者用一条仅回环的同源 HTTP 路由连接。规则引擎（C）只在模型失败时自动降级，且界面如实标注"本地规则增强"并给出"改用模型重试"（§5.2）。

v1 的实际行为（`mode: 'auto'`）：点开面板先用规则在毫秒级占位，同时发起模型请求；模型返回后**原位替换**预览并标注来源（§4.4、§6.7）。模型失败时保留规则结果并标记 `degraded`。

规则引擎与模型引擎共用同一个 `enhance()` 契约，所以日后接入 A/B 时，界面代码一行都不用改。

### 4.3 统一引擎契约

```js
/**
 * 提示词增强引擎。
 * @param {object}   opts
 * @param {string}   opts.text    当前草稿纯文本（已展开 chips）
 * @param {string}   opts.locale  'zh' | 'en' | ...
 * @param {string}   [opts.mode]  'auto' | 'model' | 'rules'（默认 'auto'，§4.4）
 * @param {AbortSignal} [opts.signal] 取消信号（面板关闭、用户点取消、超时）
 * @param {(partial: object) => void} [opts.onPartial] 规则结果先行交付（'auto' 下毫秒级可见）
 * @returns {Promise<{ text: string, notes: Array<{id:string, label:string, kind:'detail'|'constraint'|'context'|'length'|'style'}>, channel: 'model'|'rules', elapsedMs: number, degraded?: boolean }>}
 *   notes[].label 是文案 key（由界面用 t() 解析），不是给用户看的成品文案。
 */
async function enhance({ text, locale, mode = 'auto', signal, onPartial }) { /* 见 §9.5 */ }
```

约定：

- **纯函数视角**：给定相同输入与同一引擎，输出确定（规则引擎严格确定；模型引擎受采样影响）。
- **不做 I/O 之外的事**：不读 DOM、不写草稿、不改 store。写回由界面层负责。
- **失败即抛错**：用 `throw new EnhanceError(code, message)`，`code ∈ {empty, too_long, busy, timeout, offline, unauthorized, model, unsupported, aborted}`，由界面映射文案（`unsupported`：未探测到任何模型通道，`model`：模型返回异常）。
- **可取消**：任何通道都必须响应 `signal.aborted`，超时默认 8000 ms（§6.7）。

### 4.4 通道探测与降级（`probe()`）

"能不能用模型"不能靠猜，也不能靠用户配置——首次使用时做一次**能力探测**（同步、毫秒级、不阻塞首帧），结果按会话缓存；探测不到不缓存，用户点"重试模型"会重新探测。

```js
/**
 * 探测模型通道是否可用。同步判断，不发起任何请求。
 * @returns {'model' | 'rules'} 两者都不可用时返回 'rules'
 */
function probe() { /* 完整实现见 §9.5 */ }
```

判定顺序：

1. 通道 A：`ctx.remote` 上是否存在 `prompt-enhance` 命名空间（装好 A 才有）；
2. 通道 B：全局是否存在动态 Cordis 注入的、带 `call` 方法的插件能力对象（§9.6）；
3. 都不是 → `'rules'`。

`enhance({ text, locale, mode, signal, onPartial })` 的 `mode`：

| mode | 行为 |
| --- | --- |
| `'auto'`（默认） | 先同步跑规则并经 `onPartial` 立刻交付（毫秒级）；随后 `probe()` 判定，可用则继续请求模型，成功后**原位替换**预览并改写来源；模型失败/超时且用户尚未应用时，保留规则结果并标 `degraded` |
| `'model'` | 用户点"重试模型"后强制走模型；失败直接报错，不再自动兜底 |
| `'rules'` | 只跑规则（调试与离线场景） |

`auto` 下的界面时序（与 §5.3 状态机对应）：`click → loading → preview(channel:'rules', 来源"本地规则增强")`；若 `probe()` 为 `'model'`，面板停在 preview 并显示"模型生成中…"轻提示，模型返回后原位替换为 `preview(channel:'model')`。若用户在 `preview(rules)` 时就点了"应用"，晚到结果按 `signal.aborted` 丢弃，**绝不覆盖已写入的草稿**。

---

## 5. 界面与交互设计

### 5.1 折叠态：工具行里的一枚 28px 芯片（与权限同一行）

**位置**：`conversation.input.left`（列表型 slot，会话作用域；`ownerProps = []`，`standardProps` 含 `useInput` 与 `inputActions`）。它渲染在输入框卡片底部工具行的 `.tools` 段内，紧跟权限控件之后（`InputBar.tsx:529` 渲染 `conversation.input.permission`，`:534` 才渲染 `conversation.input.left`），因此视觉上就是"和权限一边"，且**不新增行、不改变卡片高度、不改变窗口布局**。

**登记参数**（`ctx.slots.register`）：

```js
ctx.slots.inject('conversation.input.left', () =>
  ctx.slots.register(
    { name: 'conversation.input.left', id: 'prompt-enhance', order: 10 },
    Component,
  ),
)
```

- `id` 必须唯一；left 槽目前没有其他占用者（权限、plan、模型各自是独立 slot），取 `order: 10` 为后续共存留余地。
- 只登记**一个**芯片；展开的面板是同一组件的内部状态 + portal 浮层，**不**是第二个 slot 条目（既"简洁"，也避免出现两处界面）。

**外观**（与同行的 `.select`/`.add` 高度、胶囊形状对齐）：

```text
┌─ 输入框卡片 ───────────────────────────────────────────────────────┐
│  …                                                                │
│                                                                    │
│  (+) [权限: 完全访问 ▾] ✨ 优化提示词              [模型 ▾]  [➤]     │  ← 工具行
└────────────────────────────────────────────────────────────────────┘
                            ↑ 与权限同一行，紧随其右
```

- 高 28px、`padding: 0 8px`、`border-radius: var(--dsw-radius-sm)`、`font-size: 13px; line-height: 20px; font-weight: 500`、`border: none`、`background: transparent`、`color: var(--dsw-alias-label-secondary)` —— 全部对齐工具行里原生 `.select` 的取值（逐项对照见 §5.6.1）。
- 悬停 / 展开态：`background: var(--dsw-alias-interactive-bg-hover)`（包在 `@media (hover: hover)` 里）；图标 14px 单色 SVG，和原生图标同尺寸同着色。
- **禁用条件**（任一成立即 `disabled` 并给 `title` 提示，不渲染额外说明文字）：
  1. `draft.trim() === ''` → "先输入一些内容"；
  2. `phase !== 'plain'` → "正在发送或排队中，稍后再试"；
  3. `occurrences.length > 0` → "草稿里有引用标签，改写会丢失标签"（§7.4）。
- 禁用态 `opacity:.45; cursor:not-allowed`，仍可聚焦以读出 `aria-disabled`。
- **窄卡片降级**：`.row` 自身是 `container-type: inline-size`，注入样式用与内置一致的匿名容器查询，窄宽度下只留图标：

```css
@container (max-width: 560px) {
  .pe-trigger .pe-label { display: none; }
  .pe-trigger { padding: 0 8px; }
}
```

  这样窄窗口下按钮退化为 `✨` 单图标，不会撑破工具行（C6）；`title`/`aria-label` 仍完整。

### 5.2 展开态：portal 浮层预览面板

点击芯片后，面板不是"原位展开占一行"，而是以 `position: fixed` 浮层出现在**输入卡片外侧**，用 `createPortal(..., document.body)` 渲染（C7）：

- **不遮挡输入（v1.4 修正）**：定位锚点是整张输入卡片（`chip.closest('[data-composer-card]')`），不是芯片本身。面板优先落在卡片**下方 8px**；下方剩余空间不足 200px 时翻到卡片**上方 8px**，高度按可用空间收敛（最大 480px，超出内部滚动）。无论哪一侧，面板都不会压住正在输入的草稿——这正是 v1.3 之前"往下展开遮住输入框"的修复。
- **不改布局**：面板脱离文档流，输入框卡片高度、工具行位置、页面滚动条都不变（满足"尽量不要改动用户窗口"）；关闭后界面与点击前完全一致。
- **不被裁剪**：输入框卡片容器有 `overflow`，就地绝对定位会被裁掉；portal 到 body 才能完整显示（与内置模型选择浮层 `ModelSelect.tsx:479-488` 同一做法）。
- **实色底（v1.4 修正）**：贴着输入卡片的面板用 `--dsw-specific-sidebar-fill`（浅 `#f6f7f9` / 深 `#1e1f23`）实色底 + `0.5px` 描边 + `--dsw-elevation-panel`，而不是 `--dsw-specific-menu` 的半透明底 + 毛玻璃——后者是"浮在内容之上"的菜单底，贴在输入框边上会透出底下颜色，看起来发灰发白。
- **宽度对齐卡片**：面板宽度取输入卡片宽度（`280px ~ 640px`），左边缘与卡片对齐，视觉上像卡片的"延伸"而不是另起一块。
- **三步式（v1.1 起）**：①展开只做确认——面板显示原文与"点开始优化才会调用模型，取消不产生消耗"；②点「开始优化」才真正发起一次模型请求；③生成完展示差异，点「应用修改」才写入草稿。点面板外部、`Esc` 或「取消」都只是关闭，不写入、也不消耗 token。
- **左下角齿轮（v1.4）**：面板底部左侧一枚 26px 齿轮按钮，点击在浮层内切到插件设置页（见 §5.7）。
- **右上角模型选择器（v1.3）**：状态行右侧显示当前模型名，点开是一份 `role="listbox"` 的模型清单（首项「跟随默认」，其余来自 Host 半的 `GET /api/prompt-enhance/models`），选中项打勾。**切换模型只改变下一次请求用的 `provider/model`，不发起请求、不消耗 token**；切换会让进行中的请求作废并回到确认态，选择记在 `localStorage`，下次打开面板沿用。

```text
                     ┌───────────────────────────────────────────┐
                     │ ✨ 提示词增强   尚未调用模型  [DeepSeek-V4.1-Flash ▾] │ ← 第一步：确认
                     ├───────────────────────────────────────────┤
                     │ 原文                                       │
                     │ ┌───────────────────────────────────────┐ │
                     │ │ 帮我改一下这段代码，快一点             │ │
                     │ └───────────────────────────────────────┘ │
                     │ 点"开始优化"才会调用模型；取消不产生消耗。 │
                     ├───────────────────────────────────────────┤
                     │ ⚙                      [取消] [开始优化]  │
                     └───────────────────────────────────────────┘
```

点「开始优化」后进入生成态：

```text
                     ┌───────────────────────────────────────────┐
                     │ ✨ 提示词增强  模型增强 · 1477 ms [停止]  [DeepSeek-V4.1-Flash ▾] │  ← 浮层（fixed）
                     ├───────────────────────────────────────────┤
                     │ 改动 [ + 补充输出格式 ] [ ~ 合并重复标点 ] │
                     ├───────────────────────────────────────────┤
                     │ 原文                                       │
                     │ ┌───────────────────────────────────────┐ │
                     │ │ 帮我改一下这段代码，快一点             │ │
                     │ └───────────────────────────────────────┘ │
                     │ 增强后                                     │
                     │ ┌───────────────────────────────────────┐ │
                     │ │ 请修改下面的代码……输出要求：……约束：…  │ │
                     │ └───────────────────────────────────────┘ │
                     ├───────────────────────────────────────────┤
                     │ ⚙                  [重新生成] [应用修改]   │
                     └───────────────────────────────────────────┘
                                     面板位于输入卡片外侧（下方优先，空间不足翻到上方），与卡片间距 8px
┌─ 输入框卡片 ────────────────────────────────────────────────────────┐
│  …                                                                 │
│  (+) [权限: 完全访问 ▾] ✨ 优化提示词             [模型 ▾]   [➤]     │
└────────────────────────────────────────────────────────────────────┘
```

上图为**模型通道**的示意效果；规则通道通常只在原文末尾追加"输出要求…""约束…"两句，只有原文含寒暄、重复标点或首尾空白时才会改动原文本身（§6.6、§9.5）。

**定位算法**（v1.4；打开时计算，`resize` / 面板所在滚动容器 `scroll` 时重算）：

1. 锚点取芯片所在输入卡片：`card = chip.closest('[data-composer-card]')`，`rect = card.getBoundingClientRect()`；
2. 面板宽度 `w = clamp(280, rect.width, min(640, window.innerWidth - 16))`，左边缘 `left = clamp(8, rect.left, window.innerWidth - w - 8)`（与卡片左对齐，贴右边界时不溢出）；
3. 下方空间 `spaceBelow = window.innerHeight - rect.bottom - 16`；`spaceBelow ≥ 200` 时面板在卡片下方：`top = rect.bottom + 8`；
4. 否则翻到卡片上方：`spaceAbove = rect.top - 16`，高度 `h = min(实测高度, min(480, spaceAbove))`，`top = rect.top - 8 - h`；
5. 高度上限 `min(480px, 可用空间)`，内容超出在面板内 `overflow:auto`；无论上下，面板都不会与输入卡片重叠（这是"不遮挡输入框"的硬约束）。

规格：

| 元素 | 规格 |
| --- | --- |
| 浮层 | `position:fixed`；`border:0` + `--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)`（0.5px 发丝描边）；`border-radius: var(--dsw-radius-lg)`；`background: var(--dsw-specific-sidebar-fill)` 实色；`box-shadow: var(--dsw-elevation-panel)`；`z-index:40`；`padding:10px 12px`；字号 `calc(13px * var(--pe-scale))`；`display:flex;flex-direction:column` |
| 定位 | 锚定输入卡片 `[data-composer-card]`；宽 `clamp(280px, 卡片宽, 640px)`，与卡片左对齐；默认在卡片下方 8px，空间不足 200px 翻到卡片上方（见上面算法） |
| 底部行 | 左：26px 齿轮按钮（`aria-label` = 设置页标题）；右：动作按钮；`.pe-footer` 一行 flex |
| 状态行 | 左：标题 + 通道标签（"本地规则增强" / "模型增强"）+ 耗时；右：模型选择器；生成中额外一个"停止"链接 |
| 变动 chips | 每个 note 一个小标签，`background: var(--dsw-alias-interactive-bg-hover)`，`border-radius: var(--dsw-radius-sm)`，`font-size: calc(11px * var(--pe-scale))`；`kind` 只决定图标：`detail`/`constraint`/`context`/`length` 用 `+`，`style` 用 `~` |
| 原文块 | `color: var(--dsw-alias-label-secondary)`，`white-space:pre-wrap`，`max-height:12em; overflow:auto` |
| 增强块 | 默认正文色；`white-space:pre-wrap`；`max-height:16em; overflow:auto` |
| 操作区 | 右对齐；主按钮 `background: var(--dsw-alias-button-primary-fill)`、文字 `--dsw-alias-label-primary-foreground`；次按钮 `0.5px` 描边 + 透明底 |
| 错误态 | 单行提示 + "重试"按钮；`color: var(--dsw-alias-state-error-primary)` |
| 已应用 | 生成区折叠为一行 "✓ 已应用（撤销）"，撤销仅一次有效，5 秒后自动收起 |
| 窄屏 | `@container (max-width:560px)` 时芯片只留图标；面板宽度按卡片宽度收敛；长行 `overflow-wrap:anywhere`；高度受 `min(480px, 可用空间)` 约束 |

### 5.3 状态机

```text
        click(trigger)                 click("开始优化")          resolve(engine)
 idle ───────────────▶ confirm ───────────────▶ loading ──────────────────▶ preview ──apply──▶ applied
   ▲  │                  │  │                      │  │                       │  │              │
   │  │                  │  └──cancel/Esc──▶ idle   │  └──error/timeout──▶ error ──┘              │
   │  │   cancel/Esc     │                          │                                regenerate   │ undo/5s
   │  └──────────────────┴◀─────────────────────────┴◀───────────────────────────────────────────┘
   └──────────────────────────────────────────────────────────────────────────────────────────────┘
```

规则：

- `confirm` 态**不发请求**：面板只展示原文与"点开始优化才会调用模型"的提示，取消/`Esc`/外点直接回 `idle`，零 token 消耗。
- `loading` 中按 `Esc` 或点"停止" → `abort()` → 回 `idle`（丢弃结果，绝不晚到写入）。
- `preview` 中点"重新生成" → 回 `loading`（清空上一版差异）。
- `applied` 之后只有"撤销"一个动作；撤销后回 `idle`。
- 面板外点击 / `Esc` / "取消"三者等价：关闭面板并 `abort()` 在途请求，**不写入草稿**；`applied` 态关闭会同时结束撤销窗口（已写入的文本保留）。
- 会话切换（`sessionId` 变化）→ 强制回 `idle` 并 `abort()`。
- `auto` 下 `preview` 可被**同状态的模型结果原位替换**（不回到 `loading`），状态行来源随之从"本地规则增强"变为"模型增强"。

### 5.4 文案表

`locale/zh.json` 与 `locale/en.json` 同时提供，全部通过 Client locale 服务绑定（`ctx.locale.register(...)` + `ctx.locale.bind('prompt-enhance')`），不硬编码中文字面量。

| key | zh | en |
| --- | --- | --- |
| `trigger.label` | 优化提示词 | Improve prompt |
| `trigger.tip.empty` | 先输入一些内容 | Type something first |
| `trigger.tip.busy` | 正在发送或排队中，稍后再试 | Sending — try again in a moment |
| `trigger.tip.chips` | 草稿里有引用标签，改写会丢失标签 | Draft has reference chips that a rewrite would drop |
| `panel.title` | 提示词增强 | Improve prompt |
| `panel.channel.rules` | 本地规则增强 | Local rules |
| `panel.channel.model` | 模型增强 | Model |
| `panel.status.loading` | 生成中… | Improving… |
| `panel.confirm.meta` | 尚未调用模型 | Model not called yet |
| `panel.confirm.hint` | 点"开始优化"才会调用模型改写；取消不会产生消耗。 | The model only runs after you click Start; cancelling costs nothing. |
| `panel.action.start` | 开始优化 | Start |
| `panel.retryModel` | 重试模型 | Retry with model |
| `panel.model.hint` | 选择用于改写的模型 | Model used for rewriting |
| `panel.model.default` | 默认模型 | Default model |
| `panel.model.follow` | 跟随默认 | Follow default |
| `panel.model.loading` | 加载模型列表… | Loading models… |
| `panel.model.failed` | 模型列表不可用 | Model list unavailable |
| `panel.model.switched` | 已切换模型，点开始优化用新模型改写。 | Model switched; click Start to rewrite with it. |
| `panel.diff.original` | 原文 | Original |
| `panel.diff.enhanced` | 增强后 | Improved |
| `panel.action.apply` | 应用修改 | Apply |
| `panel.action.regenerate` | 重新生成 | Regenerate |
| `panel.action.cancel` | 取消 | Cancel |
| `panel.action.stop` | 停止 | Stop |
| `panel.applied` | 已应用 | Applied |
| `panel.undo` | 撤销 | Undo |
| `panel.note.format` | 补充输出格式 | Added output format |
| `panel.note.constraint` | 增加约束条件 | Added constraints |
| `panel.note.context` | 补充背景上下文 | Added context |
| `panel.note.length` | 明确长度要求 | Clarified length |
| `panel.note.style` | 收紧语气与标点 | Tightened wording |
| `panel.error.timeout` | 增强超时，请重试 | Enhancement timed out |
| `panel.error.offline` | 无法连接模型服务 | Model service unreachable |
| `panel.error.unauthorized` | 当前账号未授权该模型 | Model not authorized for this account |
| `panel.error.too_long` | 草稿太长，暂不支持增强 | Draft too long to improve |
| `panel.error.model` | 模型返回异常，请重试 | The model returned an error |
| `panel.error.unsupported` | 未检测到模型通道，已使用本地规则 | No model channel detected; used local rules |
| `panel.error.generic` | 增强失败 | Could not improve the prompt |
| `panel.conflict` | 草稿在你确认前被修改过 | The draft changed while you were reviewing |

`meta.title` / `meta.description` 也写在这两个文件里（英文句首大写、句子化），例如：

```json
{
  "meta": {
    "title": "Improve prompt",
    "description": "Suggests a clearer, more complete rewrite of the composer draft and applies it only after you confirm.",
    "detail": "docs/DETAIL.md"
  }
}
```

### 5.5 键盘、焦点与可访问性

- 折叠芯片：`<button type="button" aria-expanded={open} aria-haspopup="dialog">`；窄卡片只显示图标时用 `aria-label` 提供完整文字。
- 浮层：`role="dialog" aria-label={t('panel.title')}`（portal 到 body，代码见 §9.2）；打开时把焦点移到面板状态行（`tabIndex={-1}`），关闭时焦点回到触发芯片（`useEffect` 清理时 `el.focus()`）。
- `Esc`：关闭面板（在 `keydown` 中处理，仅当面板打开且事件目标在面板内或芯片上，避免抢全局快捷键）。
- **面板外点击关闭**：`document` 上的 `mousedown` 监听，若事件目标既不在面板内也不在芯片内则关闭（与内置 `ModelSelect.tsx:158-168` 同一判定：同时检查 root/panel 两个 ref）；portal 出来的节点用 `panelRef.contains(target)` 判断，不能用 `closest('[data-composer]')` 之类依赖 DOM 层级的写法。
- `Ctrl/Cmd + Enter`：在 `preview` 态等同"应用修改"。
- 所有可点元素有 `:focus-visible` 描边：`outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px`。
- 深色/浅色主题都只引用 `--dsw-alias-*` 令牌，不写死颜色值。

### 5.6 样式落地方式

不引入 CSS 文件与构建。在 `apply` 内用 `ctx.effect` 插入一个 `<style>` 节点并返回移除函数（`ctx.effect(() => { const el = document.createElement('style'); el.textContent = CSS; document.head.append(el); return () => el.remove() })`），CSS 字符串常量定义在 `client.js` 顶部；类名统一加 `pe-` 前缀以免污染。样式里可以使用匿名容器查询 `@container`（输入框工具行的 `.row` 已是尺寸容器），无需给节点加 `container-name`。

> 不使用"组件内渲染 `<style>`"的写法：面板经 portal 渲染后，组件可能在多处挂载，组件内 `<style>` 会造成重复插入与卸载顺序问题；`ctx.effect` 一次性插入与插件生命周期严格对应（C8）。

#### 5.6.1 视觉对齐原生界面（v1.2）

第一版自绘了边框、999px 胶囊和硬阴影，和 DSH 原生控件放在一起明显"外来"。v1.2 起所有视觉值改为复用原生控件的配方（来源见 §13.2）：

| 元素 | 原生参照 | 采用的取值 |
| --- | --- | --- |
| 入口芯片 | `InputBar.module.css` 的 `.select`、`StatsPills.module.css` 的 `.pill` | 高 28px、`13px/20px` 字重 500、`--dsw-radius-sm`(8px)、**无边框**、`--dsw-alias-label-secondary`；悬停与展开态用 `--dsw-alias-interactive-bg-hover` |
| 图标 | 原生 14px 单色内联 SVG | 自绘火花图标（`currentColor`），不再用 `✨` emoji（emoji 自带彩色字形，和单色图标并列很突兀） |
| 浮层容器 | `TodoPanel.module.css` / `ContextMeter.module.css` / `stat-dialog.module.css` | `background: var(--dsw-specific-menu)` + `backdrop-filter: var(--dsw-menu-backdrop-filter)`、`--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)`、`box-shadow: var(--dsw-elevation-panel)`、`--dsw-radius-lg`(16px)、`padding: 10px 12px`、`gap: 8px` |
| 状态行 | `TodoPanel` 的 `.title` / `.progress` | 标题 `13px/500` + `label-primary`；元信息 `12px` + `label-tertiary` |
| 改动标签（notes） | 原生 tag/pill | `11px/16px`、`--dsw-radius-sm`、`--dsw-alias-interactive-bg-hover` 底 |
| 原文/增强块 | `action-cards/Card.module.css` 的 `.card` | `0.5px solid var(--dsw-alias-border-l2)`、`--dsw-radius-md`(12px)、`--dsw-alias-bg-layer-1` 底、`20px` 行高 |
| 按钮 | `settings-models` 的 `.primaryButton` / `.secondaryButton` | 高 28px、`13px/20px`、`--dsw-radius-md`；主按钮 `--dsw-alias-button-primary-fill` → hover `--dsw-alias-button-primary-hover`，文字 `--dsw-alias-label-primary-foreground`；次按钮 `0.5px solid var(--dsw-alias-border-l3)` + 透明底 |
| 焦点环 | `ui-theme/styles/focus.css` | 交给全局 `:focus-visible`（宽 2px、颜色 `state-business-primary`），组件内不再自绘 outline |
| 滚动条 | `TodoPanel` 的 elevation 约定 | 浮层内声明 `--dsh-scrollbar-thumb(-hover): var(--dsw-alias-scrollbar-*-l2)` |

三个容易踩的点：

1. 原生没有全局 `box-sizing: border-box` 重置，所以每个带边框的控件都要显式声明，否则 0.5px/1px 描边会让按钮比相邻的实心按钮高 2px。
2. `--dsw-elevation-*` 是**逐元素展开**的：只改 `--dsw-elevation-stroke-color` 不会自动生效，必须让元素自己读 `var(--dsw-elevation-panel)`（见 `gradient-shadow-text.css` 的注释）。
3. 菜单底色是半透明 + 毛玻璃（`rgba(...)` + `blur(40px)`），不要换成不透明的 `bg-overlay`，否则浮在内容上会显得比原生菜单"更实"。

#### 5.6.2 跟随 DSH 外观设置（v1.3）

要求：用户在外观设置里切换亮/暗、调整字号时，插件的芯片与面板必须立刻跟着变，不能出现"界面是暗色、插件是亮色"。

**原生是怎么下发外观的**（`dsh-client-ui-layout/src/client/theme-presenter.ts` 的 `apply(snapshot)`）：

| 通道 | 原生写法 | 对本插件的影响 |
| --- | --- | --- |
| 亮/暗 | `document.documentElement.style.colorScheme = scheme` + `body[data-ds-dark-theme]` 开关 + 覆盖令牌以内联 `--dsw-*` 写在 `body` 上 | 浮层 portal 到 `body`，令牌天然继承；但 `color-scheme` 不会自动继承到 portal 容器，必须显式再设一次 |
| 字号 | `body.style.setProperty('--dsh-content-font-size', N + 'px')`（正文）、`--dsh-code-font-size`、`--dsh-terminal-font-size` | 原文/增强块属于"内容"，字号应跟 `--dsh-content-font-size`（不是固定 13px） |
| 字体 | `body.style.setProperty('--dsh-font-family-*')` | 浮层已显式 `font-family: var(--dsw-font-family)` |
| 主题服务 | `ctx.get('theme').getTheme()` 返回 `ThemeSnapshot`（`active.colorScheme`、`fontSizes`、`revision`），并派发 `theme/change` | 首选读快照，事件驱动更新 |

**实现要点**（`client.js` 的 `appearance` / `readAppearance` / `publishAppearance` / `useAppearance`）：

- 读优先序：主题服务快照 → `body[data-ds-dark-theme]`（DOM 兜底）→ 上次的值。
- `apply(ctx)` 里第一帧读一次，然后 `ctx.on('theme/change', …)` 订阅；同时用 `MutationObserver` 观察 `body` 的 `data-ds-dark-theme` 与 `style`，因为 layout 的 presenter 只写 DOM、不派发事件——只订阅事件会漏掉"顺手改个内联变量"的情况。
- 浮层根节点写 `data-pe-scheme={colorScheme}` 和 `style.colorScheme`：前者供自绘部件做分支，后者让 **UA 绘制的原生滚动条/下拉箭头**跟着变暗（CSS 里 `color-scheme` 不继承，这是唯一可靠的下发点）。
- 监听器与 observer 都在 `ctx.effect` 的清理函数里移除，避免热更新后重复叠加。

**不要做的事**：不要自己解析主题偏好（`light`/`dark`/`system` 的解析是 layout 的职责）；不要把颜色硬编码成 `#fff`/`#1f1f1f`；不要给浮层套第二套令牌——原生令牌已经写在 `body` 上，覆盖只会让两处颜色分叉。

---

#### 5.6.3 字号跟随 DSH（v1.4）

要求：展开栏的字号必须跟着 DSH「外观 → 字体大小」走，而不是自己写死 13px。

**做法**：浮层根节点在 `--pe-scale` 里把 DSH 的正文尺寸折算成缩放系数，所有字号都用 `calc(Npx * var(--pe-scale))`：

```css
.pe-popover { --pe-scale: calc(var(--dsh-content-font-size, 15px) / 15); }
.pe-popover[data-pe-font='compact']  { --pe-scale: 0.88; }
.pe-popover[data-pe-font='standard'] { --pe-scale: 1; }
.pe-status-title { font-size: calc(13px * var(--pe-scale)); }
.pe-block        { font-size: calc(15px * var(--pe-scale)); } /* 草稿正文 */
```

- `--dsh-content-font-size` 由 layout 的 presenter 写在 `body` 上，portal 到 `body` 的面板天然继承；默认 15px 时 `--pe-scale` 恰好为 1，字号与旧版一致。
- 设置页给三档：**跟随界面**（默认，`follow`）/ **紧凑**（`0.88`）/ **标准**（`1`），通过 `data-pe-font` 属性下发。
- 为什么不用 `em` 层层推导：组件里大量内联样式与 `font: inherit`，用单一缩放变量最不容易跑偏；也便于单测断言"样式里存在 `--pe-scale`"。

面板尺寸同样以 `.pe-block` 的 `1.6` 行高与 `max-height: 12em/16em` 表达，字号变大时块高按比例跟随，不会出现"字变大但框不变"。

#### 5.6.4 语言跟随 + CN/EN 选项卡（v1.6）

要求：插件文案**默认跟随 DSH 的语言设置**；同时给一个选项卡让用户手动选语言，**选项只有 CN 和 EN**。

**为什么用"两项选项卡 + 一条恢复链接"表达"跟随"**：选项卡本身只有 CN/EN，`language` 设置仍是三值 `'auto' | 'zh' | 'en'`。`auto` 时选项卡高亮"DSH 当前语言"那一项（DSH 是中文就高亮 CN），并随 DSH 语言变化实时移动；用户点了 CN 或 EN 就锁定，同时设置页出现一条"恢复跟随 DSH 语言"的链接把它改回 `auto`。这样既满足"选项卡只有两项"，又保留了"默认跟随、可一键回到跟随"。

**实现**：

| 层 | 做法 |
| --- | --- |
| 生效语言 | `activeLanguage()`：`settings.language` 是 `zh`/`en` 就用它，否则 `detectedLanguage()` |
| 探测 DSH 语言 | `ctx.locale.getLocale()`（取 `snap.id`/`snap.locale`，如 `zh-CN`），拿不到再退回 `document.documentElement.lang`，最后兜底 `zh` |
| 文案 | `t(key)` 每次调用读最新设置：锁定语言时直接用本地字典（`ZH`/`EN`），否则先问 locale 服务、再用 `detectedLanguage()` 选本地字典兜底 |
| 请求语言 | `promptLocale()`：锁定 `en` 就传 `en`（Host 据此选英文 system prompt），`auto` 时传 DSH 的完整 locale |
| 重渲染 | 设置变化由 `useSettings()` 订阅；DSH 切语言由 `ctx.on('locale/change')` + 观察 `<html lang>` 的 `MutationObserver` 触发 `publishLocaleChange()` |
| 选项卡 | `LANGUAGE_OPTIONS = [{ value:'zh', label:'CN' }, { value:'en', label:'EN' }]`，复用 `.pe-seg` 分段控件 |

注意点：

- 选项卡的 `value` 传的是 `activeLanguage()` 而不是 `settings.language`：`auto` 时也要有一项高亮，否则用户看不出"现在是什么语言"。
- 设置页里"跟随"不是一个选项，而是 `language === 'auto'` 的另一种状态；链接只在锁定后出现，避免和两项选项卡抢位置。
- `t` 必须是**函数内读设置**，不能闭包缓存：语言切换后旧组件树里仍持有同一个 `t` 引用，靠它重新求值来换文案。
- 语言只影响 UI 文案与模型 system prompt，不影响草稿内容本身。

### 5.7 插件设置页（齿轮 + 设置栏）

两个入口、同一个组件（`SettingsView`）：

| 入口 | 触发 | 呈现 |
| --- | --- | --- |
| 展开面板左下角齿轮 | 浮层面板底部左侧 26px 按钮 | 面板内切换到设置页，「← 返回」回到增强面板 |
| DSH「设置」栏 | `ctx.slots.inject('settings.section', …)`，`{ id: 'prompt-enhance', order: 30, label: () => t('settings.nav') }` | 设置弹窗左侧多一节「提示词增强」 |

**为什么齿轮不直接打开 DSH 设置弹窗**：设置弹窗的开关状态在 `dsh-client-ui-settings-general/src/client/shell-store.ts`（`defineStore` 的 `open/close/select`），store 只在 `sidebar.settings` 注册时内部创建，插件拿不到；`settings.launcher` 槽位虽有 `openSettings(sectionId)`，但它是 single 槽且被官方抢占（`replaceRisk: shadows-shipped-ui`）；`ctx.layout.selectPanel(id)` 只接受已注册的 main panel，而 Settings 不是 main panel；`ctx.shortcuts` 只有注册能力、没有 `run`。所以采用"面板内设置页 + 设置栏挂载"两条入口，能力等价、实现最简单。

**设置项**：

| 分组 | 设置 | 取值 | 落点 |
| --- | --- | --- | --- |
| 基本外观 | 字号 | 跟随界面 / 紧凑 / 标准 | `data-pe-font` → `--pe-scale` |
| 基本外观 | 语言 | CN / EN（默认跟随 DSH，锁定后出现“恢复跟随”） | `language` → `activeLanguage()` / `t()` / `promptLocale()` |
| 详细设置 | 增强方式 | 自动 / 仅模型 / 仅规则 | `enhance({ mode })` |
| 详细设置 | 请求超时 | 10 / 20 / 30 秒 | `enhance({ timeoutMs })` |
| 详细设置 | 显示调试信息 | 开关 | 结果下方诊断行（等价于 URL 带 `#pe-debug`） |
| 详细设置 | 恢复默认 | 按钮 | 四项一起复位 |

**存储与副作用**（`client.js` 的 `readSettings/updateSettings/resetSettings/useSettings`）：

- 单一 key `prompt-enhance:settings`，值 `{ fontSize, language, mode, timeoutSec, debug }`；读入时用 `normalizeSettings` 白名单校验，脏数据（旧版本残留、手改过的 JSON）一律回落默认值，不抛错。
- `localStorage` 不可用（隐私模式/配额满）时只在内存生效，不影响主流程。
- 设置变化通过订阅通知所有使用它的组件（面板、设置栏、浮层），立即重渲染；改「增强方式」不会自动重跑请求，仍需点「开始优化」。

### 5.8 前缀装饰节点（`/goal` 命令、开头的 `@文件` 引用）

草稿以斜杠命令开头时，DSH 会把命令渲染成一个原子装饰节点，并把输入状态推进到 `phase = 'claimed'`；开头的引用芯片（`@文件`）同理，只是 `phase` 仍是 `plain`：

```
InputState.draft        "/goal 帮我改一下这段代码"      ← clipboard 投影，命令在内
InputState.occurrences  [{ offset: 0, length: 5, clipboardText: '/goal', … }]
InputState.phase        'claimed'
InputState.claim        { name: 'goal', token: '/goal ', … }
```

**为什么之前会"不可用"**：早期实现只认 `phase === 'plain'`，`claimed` 一律当"忙"禁用，芯片变灰——而 `claimed` 恰恰是命令已认领后的**稳定可编辑态**（`SubmitMachine.followCommand()` → `machine.ts:99-102`），并不冻结输入。

**正确处理**（`client.js` 的 `prefixChipEnd()` + `analyzeDraft()`）：只要能确定"从开头开始的连续芯片前缀"，就允许优化，只替换前缀之后的正文。

| 草稿形态 | 判定 | 行为 |
| --- | --- | --- |
| `/goal ` + 正文 | `command` | 可用；只把**正文**送模型，命令原样保留 |
| `@a.md 帮我改…`（开头引用芯片） | `command` | 同上，引用芯片原样保留 |
| `@a.md @b.md 帮我改…`（多个前缀芯片，仅隔空白） | `command` | 同上；前缀边界取最后一个芯片的结束位置 |
| 前缀后没有正文 | `blocked('empty')` | 禁用，提示先写需求 |
| 前缀芯片之间夹了正文 / 正文中间夹引用 | `blocked('chips')` | 禁用（偏移不可靠，宁可不做） |
| `claimed` 但没有 `claim`、也没有可定位的芯片 | `blocked('busy')` | 禁用，按忙处理 |
| 普通文本 | `plain` | 整段替换（原行为） |

**写回方式**（`planWrite()`，两种形态不同）：

- 普通模式：`inputActions.setDraft(text)` 整段替换。
- 前缀模式：`inputActions.insertText(text, { start, end, draftRev })` 只替换正文区间。`insertText` 走 `$replaceDetectSpanWithText`，命令芯片、引用 chip 都不动；`setDraft` 会按纯文本重建草稿、把装饰节点一并清掉（`facade.ts:229-237` 只有带 `command` 的 `DraftSnapshot` 才会 `restoreCommand()`），所以前缀模式下**必须**用 `insertText`。
- **区间是 detect 坐标，不是 clipboard 坐标**（最容易踩的坑）：`InputState.draft` 是 clipboard 投影，芯片在这里展开成 `/目标`、`@a.md`；而 `insertText` 的 `TokenSpan` 走 detect 投影，每个芯片只占 1 个字符（`ATOMIC_CHAR`）。用 clipboard 偏移会整体偏大、`end` 超过 `detectLength`，`selectSpan()` 判越界返回 `null`，写回静默失败（v1.9 修的正是这个，见 §14.10）。
- `start/end`（clipboard）：前缀下界由 `occurrences` 依次累加得到（无 `occurrences` 时回退 `claimToken.trimEnd().length`），再跳过其后的空白；用于面板展示与"正文有没有变"的比较。
- `detectStart/detectEnd`（detect）：`analyzeDraft()` 由 `chipExcess()` 折算得出（每个芯片减去 `length - 1`，命令芯片按 `claimToken.trimEnd().length - 1`），写回时用它；与 DSH 的 `detectOffsetOfClipboardOffset()` 等价。
- `draftRev`：写回时用**当前** revision 做 CAS（不是打开面板时的快照值）。

**面板提示**：确认态与生成态都会显示一行「草稿开头有命令或引用：只优化它们后面的正文，前缀原样保留。」（`panel.command.note`），避免用户以为前缀被吃掉。

**撤销**：`applied.snap` 记录前缀形态，撤销时同样走 `insertText` 只回填正文；`canUndo` 在前缀模式下额外要求 `phase === 'claimed'`（命令被取消后不再提供撤销）。

**冲突判定**：只看**正文**是否变了（`bodyOf(draftView) !== bodyOf(snapRef.current.view)`），不看 `draftRev`。命令 chip 的 claim 落定、编辑器失焦、IME 提交都会推进 revision 却不改文本，用 revision 判冲突会误报并导致写回用旧 revision 而必然失败（详见 §14.10）。写回时用**当前** revision 重算区间。

**已知限制**：前缀芯片之间只能隔空白；正文中间夹引用时保守禁用；命令本身（包括其参数分隔符）永不被改写，因为改写命令名会让 DSH 认不出命令。

## 6. 提示词增强算法

### 6.1 输入输出

- 输入：草稿纯文本（`InputState.draft` 已是 chips 展开后的投影）、当前界面语言、`mode`（`auto`/`model`/`rules`，§4.4）、`onPartial` 回调（`auto` 下先交付规则结果）。
- 输出：改写后的纯文本 + `notes`（"改了什么"的说明，`label` 是文案 key，结构见 §4.3），用于面板 chips；外加 `channel`、`elapsedMs`、可选 `degraded`。**不输出**解释性前言，否则会污染草稿（提示词里明确禁止）。

### 6.2 系统提示词（模型通道共用）

```text
把 <draft> 改写成一条更清晰、更可执行的请求。
改写要求：1) 点明任务目标与交付物；2) 保留并显式化草稿里已有的约束；3) 删掉寒暄、口语与重复；
4) 只在草稿本身有线索时，补充可验证的格式、长度或边界要求。
输出约束：保持原语言与原意；不执行任务、不回答问题；不虚构路径、代码或数据；
长度不超过原文 1.6 倍；只输出改写后的请求文本本身，不要说明你做了什么，不要给建议，不要引号或围栏。
示例：草稿「帮我看看这段报错」→ 输出「请分析下面这段报错：指出根本原因与影响范围，给出修复步骤，并附上可直接替换的代码。」
```

要点：把"不要解释"写成输出契约并用一个示例锚定风格。早期版本只说"你是提示词编辑器"，模型容易回一段"请把……改写为……"的**元指令**（描述该怎么改，而不是给出改好的提示词）；示例能显著压低这种漂移。

### 6.3 变动说明（notes）怎么来

- 规则引擎：每条规则命中并改动文本时，追加对应 note（`id` 固定，`label` 走文案表）。
- 模型引擎：v1 只要求模型返回改写后的纯文本，因此模型通道通常没有 notes；改动差异由面板的"原文/增强后"两块直接呈现。若日后让模型额外返回 `{"text","notes"}`，解析失败应退化为"无变动说明"，不报错、不阻塞应用。
- 无论哪条通道，`notes` 只作为"提示"展示，不作为写入内容。

### 6.4 通道 A：Host Service + Typert Remote（正式发行版路线）

适用：愿意改 Harness 应用源码并重新构建的场景。**这是唯一能让普通 bundle 的 Client 半合法调用模型的路径**（C1/C3）。

步骤（参考 `references/user-actions.md` 的推荐形态：能力实现一次为 Host 服务方法，UI 通过 Client 可调用的 Host 入口访问）：

1. 在 Host 侧新增服务（或拓展现有服务），实现 `enhance(text, locale, signal)`：组装 §6.2 的 system prompt，调用 `ctx.llm.stream(options)` 收集 `text-delta`，聚合为字符串；错误与中止转为对应 `code`。
2. 在 Host Remote 表面声明该方法，并按 Typert 生成器要求写声明源，生成 `typert.host.js` 与 `typert.remote-client.js`。
3. 在 `@deepseek-ai/dsh-api-remotes` 的 Client 装配中显式 `/remote` 导入并挂载该命名空间（C1 的硬要求）。
4. Client 半把 `enhance()` 的通道 A 实现替换为 `ctx.remote.<namespace>.enhance(...)`；其余代码不变。

`GenerateOptions` 关键字段（`dsh-llm/src/types.ts:564-606`）：`provider`、`model`、`reasoningEffort?`、`messages: RequestMessage[]`、`system?`、`tools?`、`toolHistory?`、`temperature?`、`maxTokens?`、`stop?`、`signal?`、`sessionId?`、`purpose?`。其中 `messages` 的文本内容形态为 `[{ role:'user', content: [{ type:'text', text }] }]`（`types.ts:531-536` + `message.ts:143`）。流式返回 `StreamChunk`（`types.ts:496-508`），收集 `type === 'text-delta'` 的 `text`；`finish` 且 `reason.kind === 'error'` 时取 `reason.failure` 报错。

### 6.5 通道 H：插件 Host 半 + 同源 HTTP 路由（v1 默认，免构建）

普通 bundle 的 Client 半拿不到模型，但**插件自己的 Host 半可以**：Host 半在 `ctx.webServer` 上注册一条 exact 路由，Client 半用同源 `fetch` 调用。这是 v1 实际交付的模型通路，也是"装完即用、默认走 LLM"的落点。

- 路由：`POST /api/prompt-enhance/enhance`（主）+ `POST /x-prompt-enhance/enhance`（备用），均 `{ kind: 'exact' }`；主路由可能被 api-gateway 的 `/api` 前缀路由先接管，Client 收到非 `{ code }` 响应时会自动换备用路由重试一次。成功返回 `{ text }`，失败返回 `{ code, message }` 并带状态码（400/403/405/413/499/502/503）。
- 模型清单：`GET /api/prompt-enhance/models`（主）+ `GET /x-prompt-enhance/models`（备用）返回 `{ default, models: [{ provider, model, name }] }`，`default` 就是 `agentDefaultModel.currentSelection()`（目录来自 `llm.listProviders()` + `llm.listModels(id)`，逐条失败忽略、最多 60 条；目录为空则 502）。改写请求体可带 `provider`/`model` 覆盖默认；Host 半用 `resolveSelection()` 校验——只给一半、或组合不在目录里 → `400 { code: 'bad_model' }`；都不给 → 回落默认模型。
- 模型选择：`ctx.get('agentDefaultModel').currentSelection()` → `{ provider, model, reasoningEffort? }`，与界面选中的默认模型一致，插件不另存配置。
- 调用：优先 `ctx.llm.prepareCall({ provider, model, temperature: 0.2, maxTokens }, signal, (controls, model) => …)` —— 由运行时解析鉴权与路由默认值，并用模型元数据 `model.reasoning.efforts[0].id` 选**最低思考档**（改写不需要深度推理，也避免思考先把输出预算吃光）；随后 `call.stream({ ...call.config, system, messages, purpose: 'prompt-enhance', signal })`。老运行时没有 `prepareCall` 时退回裸 `ctx.llm.stream({ provider, model, temperature: 0.2, maxTokens, ... })`。
- 文本收集：累加 `type === 'text-delta'` 的 `text`；部分适配器只在 `block-end` 的 `block.text` 里给全文，按 `index` 兜底拼接（`test/host.mjs` 覆盖两种形状）。
- 预算与重试：`maxTokens = clamp(ceil(len × 1.6) + 256, 512, 4096)`。若 `finish.reason.kind === 'max-tokens'` 却没有任何文本（思考耗尽预算的典型症状），把预算翻倍重试一次（上限 8192）；仍为空则 502，`message` 带 `{ via, kinds, finish, maxTokens }` 诊断，能一眼区分"适配器没走流式"与"思考吃光预算"。
- 失败映射：`finish.reason.kind === 'error'` → 502 + `failure.message`；`'aborted'` 与运行时抛出的 `AbortError`（`name === 'AbortError'`）→ 499 `aborted`；空输出 → 502 `model`。
- 取消：Client 的 `AbortController` 中断 fetch → 连接 `close`；Host 在 `res.on('close')` 里 abort，停止继续生成（不浪费额度）。
- 来源校验：服务器默认只绑回环；路由校验 `Origin` 等于 `ctx.webServer.getOrigin()` 或本机回环地址，跨源一律 403。带 `Origin` 的非浏览器客户端不能冒充。
- 非 Web profile：`export const inject = ['webServer']`，没有该服务时插件停在 pending，不注册也不报错。
- 生效条件（实测）：首次安装即装载；**改动 Host 代码后在 Plugin Manager 里把 `include:prompt-enhance` 禁用再启用即可重新装载新模块，无需重启 DSH**（2026-12-05 实测：改完 `index.js` 禁用→启用，接口立刻从 `502` 变为 `200`）。Client 半走 HMR，刷新页面即生效。若 Host 半未装载，请求落到 `api-gateway` 的 `/api` 前缀路由并返回文本 `401 unauthorized`，Client 看到非 `{ code }` 响应即判定 `unsupported`，自动降级为规则结果。

### 6.5b 通道 B：动态 Cordis 插件（备选路线）

适用：自用 / 原型，不想动 app 源码。动态双半插件由 Host 半注册 `harness.handle(method, fn)`，Client 半用 `host.call(method, args)` 调用，**双向只传 JSON**（`dsh-cordis-client-runner/src/client/index.ts:132-170`、`guard.ts:595-620`）。

- Host 半：`harness.handle('prompt-enhance/enhance', async (args) => { ... ctx.llm.stream(...) ... return { text, notes } })`，内部同样按 §6.2 编译提示词。
- Client 半：`const res = await host.call('prompt-enhance/enhance', { text, locale })`，返回 `{ text, notes }`（纯 JSON，不含函数）。
- 取消：`host.call` 本身不传递 `AbortSignal`（JSON 只能载数据），因此超时以 Client 侧 `Promise.race` 实现，晚到结果直接丢弃（§6.7）。
- 限制：该形态依赖动态插件的挂载与沙箱生命周期，本环境未验证其安装/启停入口；实现时以运行中的 DSH 为准（§13.3）。

### 6.6 通道 C：规则引擎（v1 默认，纯本地）

目标不是"比模型聪明"，而是在零依赖、可预测、毫秒级完成的前提下，把最常见的"模糊提示词"补齐。规则按数组顺序执行，幂等，单一职责。下表给出完整规则集；**v1 只启用 `trim` / `greeting` / `punct` / `format` / `constraint`**（实现见 §9.5），`imperative` / `context` / `length` 三条会改变语义或需要用户显式选择，留待 v1.1：

| id | 规则 | 示例 |
| --- | --- | --- |
| `trim` | 去掉首尾空白与全角空格，压缩连续空行 | `" 帮我看看\n\n\n"` → `"帮我看看"` |
| `greeting` | 删除客套前缀（你好/在吗/我想问一下/hi/please 开头的寒暄） | `"你好，帮我写个函数"` → `"帮我写个函数"` |
| `punct` | 合并重复标点与省略号（`。。。`→`。`、`!!!!`→`!`、`...`→`…`） | `"快一点！！！"` → `"快一点！"` |
| `imperative` | 把"帮我…"/"能不能…"/"麻烦…"改写为直接的祈使句干 | `"能不能帮我改一下这个函数"` → `"请修改这个函数"` |
| `format` | 原文无输出格式线索时，按意图追加一句输出要求（代码类/文本类/问答类三选一） | 追加"输出要求：直接给出完整代码。" |
| `constraint` | 原文无约束词（"只/不要/必须/保持"）时，追加一句最小约束 | 追加"约束：只改动必要的部分，保持现有命名与代码风格一致。" |
| `context` | 原文 < 40 字且无"背景/场景"说明时，追加占位提示（**只在用户勾选"补充背景"时**） | 追加"背景：<在此补充>" |
| `length` | 原文含"简短/详细/几个字"等模糊词但无数字时，量化为默认值 | `"简单说一下"` → `"简单说明，不超过 5 句"` |

实现要点：

- 每条规则形如 `{ id, test(text), apply(text) }`，`apply` 返回新文本；`test` 用正则快速判断，命中且文本变化才产生 note。
- v1 不引入任何复选框（简洁优先）：启用的规则只在"原文缺该类线索"时追加，绝不改写用户原句；删除只发生在句首寒暄（`greeting`）与首尾空白（`trim`）上，不触碰句子内部语义。语义性补充（背景、量化长度）留待 v1.1 以显式选项开放。
- 规则表外置为 `RULES` 数组，新增规则不改界面代码；`notes` 的 `kind` 决定 chips 图标。
- 严格确定性：同输入同输出，便于单测（§11.2）。

#### 6.6.1 规则通道的定位与降级语义（`channel: 'rules'`）

规则通道不是"模型不可用时的最后手段"这么含糊，它在 v1 里有明确的、可验收的语义：

| 维度 | 规则通道的行为 | 为什么这样定 |
| --- | --- | --- |
| 保证 | **永远可用**：纯本地、无网络、无 API Key、无超时；单次 < 5 ms | 用户点开就有结果，不会出现"插件坏了"的空面板 |
| 改动范围 | 只做 5 类**低风险**改动：去空白/重复标点/句首寒暄（`trim`/`punct`/`greeting`）+ 缺线索时**追加**两句（`format`/`constraint`） | 语义不被改写，用户读原文仍认得出自己写了什么 |
| 不保证 | 不保证"比模型改得更准"；不补背景、不量化长度、不换句式 | 这些需要语义判断，属于模型通道或 v1.1 的显式选项 |
| 何时出现 | ① 引擎在 `mode: 'auto'` 下 `probe()` 返回 `'rules'`；② 模型调用失败/超时且用户尚未应用（此时标 `degraded`）；③ `'model'` 结果到达之前，先用规则结果经 `onPartial` 占位 | 面板永远有内容可看，同时状态行如实标注来源 |
| 用户如何升级 | 面板状态行显示"本地规则增强 · 未使用模型 ▸ 重试模型"，点一下即切到模型通道重跑 | 不自动反复重试（省 token），把选择权留给用户 |

要求：**规则通道的结果与模型结果使用同一个契约**（`{ text, notes, channel, elapsedMs }`），界面代码不为通道分叉，只有状态行文案与"重试模型"入口按 `channel` 显示（§5.2）。

### 6.7 超时、长度与取消

| 项 | 值 | 说明 |
| --- | --- | --- |
| 超时 | 15000 ms（Host 路由，模型通道）、1000 ms（规则通道，实际毫秒级） | 超时即 `abort()` + `EnhanceError('timeout')`；Client 侧另有 20 s 兜底 |
| 最大输入 | 8000 字符 | 超过直接 `EnhanceError('too_long')`，不发送到模型 |
| 输出截断 | 12000 字符 | 模型返回超出则截断并在状态行标注 |
| 取消 | `AbortController` | 面板关闭、会话切换、点"停止"都触发；晚到结果一律丢弃（用 `if (signal.aborted) return` 守卫） |
| 并发 | 全局单选 | 同一时刻只允许一个进行中的请求；新请求先 abort 旧的 |

---

## 7. 数据流与时序

### 7.1 状态快照（只读订阅）

组件里只订阅需要的切片，避免整棵输入状态变化引起重渲染：

```js
const draft = useInput((s) => s.draft)
const phase = useInput((s) => s.phase)
const rev = useInput((s) => s.draftRev)
const chips = useInput((s) => s.occurrences.length)
```

`InputState` 关键字段（`dsh-client-ui-conversation/src/client/contract/input.ts`）：`draft`、`attachmentIds`、`draftRev`、`phase`（`plain` / `adjudicating` / `claimed` / `submitting` / `sending`）、`claim`、`occurrences`、`queue`。

`phase !== 'plain'` 时不开放入口这条**在 v1.7 已被更精确的判定取代**：入口由 `analyzeDraft()` 决定（§5.8）——`plain` 与"命令 + 正文"的 `claimed` 都可用，只有 `adjudicating`/`submitting`/`sending` 这类真正冻结的相位、以及"命令后无正文 / 命令后还有其它引用 / `claimed` 却无 `claim`"才禁用。`phase` 本身只用来区分冻结与稳定态，不再单独做门禁。

模型通道是否可用由 `probe()` 判定（§4.4）：它是同步的能力检查（`ctx.remote` 命名空间 / `host.call` 是否存在），不阻塞首帧；结果按会话缓存，探测失败不缓存，用户点"重试模型"会重新探测。

### 7.2 生成时序

```text
用户点芯片
  → analyzeDraft({ draft, phase, claimToken, occurrences }) 得到 plain / command / blocked
      └─ blocked → 芯片禁用（title 说明原因），到此为止
  → 记录快照 { text: draft, rev: draftRev, view }
  → 打开浮层，状态 confirm（不调用模型）
  → 用户点「开始优化」→ 状态 loading，abortController = new AbortController()
  → enhance({ text: view.body, locale, mode: 'auto', signal, onPartial })
      ├─ onPartial(规则结果) → 状态 preview（毫秒级，面板立刻可读）
      ├─ 模型通道失败 → 保留规则结果，标 degraded（给"重试模型"）
      └─ 模型通道成功 → 原位替换为 preview(channel:'model')
  → 用户点"应用" → planWrite 校验 draftRev
      ├─ plain   → setDraft(text)
      └─ command → insertText(text, { start, end, draftRev })（只换正文，命令保留）
  → 中止：直接回 idle 不显示错误；其它失败：显示 error 行
```

### 7.3 应用与撤销（`draftRev` 竞态）

`setDraft` 没有版本保护，所以由插件自己比较；命令形态还必须走区间替换：

```js
function apply(result, snapshot, current) {
  // 冲突只看正文：命令芯片规范化会推进 draftRev 但不改文本（§14.10）
  if (bodyOf(current.view) !== bodyOf(snapshot.view)) return 'conflict'
  if (current.view.kind === 'blocked') return 'conflict'
  const plan = planWrite(snapshot, result.text, current.rev)   // 用当前 revision
  if (!plan) return 'conflict'
  if (plan.mode === 'insert') {
    if (!inputActions.insertText(plan.text, plan.span)) return 'conflict'  // CAS 失败
  } else {
    inputActions.setDraft(plan.text)
  }
  return 'applied'
}
```

- `conflict` 时在面板底部显示一行提示（`panel.conflict`）与三个选项：`仍然应用` / `基于新文本重算` / `取消`。默认焦点在"取消"。判据是**正文**而不是 `draftRev`：前者是内容，后者只是写回令牌。
- **撤销**：应用后记住 `{ before: snapshot.text, after: result.text, snap: snapshot }`。撤销仅在 `draft === after` 时可用（证明用户此后没再改）；命令模式额外要求 `phase === 'claimed'`。否则隐藏撤销入口，避免覆盖用户新输入。5 秒后自动收起"已应用"行。
- 撤销同样走 `planWrite`：普通模式 `setDraft(before)`，命令模式 `insertText(正文)`，`draftRev` 用**当前**值（撤销不做历史版本校验）。

### 7.4 边界：行内引用 chips

`setDraft` 会抹掉 chips（C5），而 chips 承载了引用文件/片段这类不可重建的上下文。v1.7 起按"能否安全定位正文"分情况处理：

1. **前缀都是芯片**（`/goal …`、`@a.md …`、或多个仅隔空白的前缀芯片）：可用。预览正文 → `insertText` 只替换前缀之后的正文区间，装饰节点原样保留（§5.8）。
2. **芯片夹在正文中间**（`改一下 @a.md 这段`）：入口禁用（`blocked('chips')`）。此时无法确定一个"安全可替换区间"，宁可不动。
3. **普通文本 + 引用芯片**（无前缀）：同上禁用；若将来放开，唯一安全的写回方式是 `captureInsertion()` + `insertText(text, span)`（`span.draftRev` 做乐观锁，版本变化或编辑器锁定时返回 `false`）。

原则不变：**宁可不支持，也不静默丢 chips**；文档与 `title` 提示都要写明。

---

## 8. 工程结构与安装

### 8.1 `package.json`

```json
{
  "name": "@local/prompt-enhance",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "description": "Improve the composer draft and apply it after confirmation.",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": [
    "index.js",
    "client.js",
    "cordis.patch.yml",
    "locale/*.json",
    "docs",
    "icon.svg"
  ],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": {
      "platform": "web",
      "immediately": true,
      "inject": ["@deepseek-ai/dsh-client-ui-conversation"]
    }
  }
}
```

要点：

- `dsh.bundle.patch` 指向补丁；`dsh.client` 告诉宿主把 `./client` 作为 Web 端半包加载；`inject` 只用于决定激活顺序，**不是**模块依赖声明，不能借此 `require` 到 Harness 的 Client 包。
- `files` 必须包含运行时文件、图标与 `docs`；本地目录安装是软链，但发布/打包时清单决定实际内容。
- 不声明任何 `dependencies`，因此没有安装脚本、没有构建步骤（C 通道的全部实现都在 `client.js`）。

### 8.2 `cordis.patch.yml`

```yaml
- insert:
    - id: prompt-enhance
      name: '@local/prompt-enhance'
      config: {}
```

### 8.3 `index.js`（Host 半，v1 空实现）

```js
export function apply() {}
```

若走通道 A，则在此导出 `inject = ['llm']` 并提供服务方法（§9.7）；若走通道 B，不在 bundle 里实现，而是另写动态插件。

### 8.4 安装与验证

1. 在**工作区**内完成包（不要往 profile 目录里写文件）。
2. 用 `plugin_manager` 的 `install_bundle`，`target` 传包的**绝对目录**；安装影响整个 profile，需要审批。
3. 安装结果以返回的 `application` 与 `warnings` 为准：`applied` 才算生效；`restart-required` 表示需要重启才能加载新的 JS 模块代。
4. 在 **Plugins** 里确认插件行、标题、描述与图标；在**新会话**里验证：工具行里、权限控件右侧出现"优化提示词"芯片（hero 欢迎态也有）。
5. 用 `references/verification.md` 做用户体验检查；安装成功与 slot 注册成功**不等于**用户能看到，必须实际操作一遍。

---

## 9. 关键代码片段

以下片段拼起来即是 `client.js` 的骨架（约 350 行）。为避免 JSX，一律用 `h()`。

### 9.1 入口与 slot 注册

```js
window.__ModuleLoader__.load({
  id: '@local/prompt-enhance',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')   // web shell 种子模块，可直接 require
    const h = React.createElement
    const SLOT = 'conversation.input.left'          // 工具行内，权限控件右侧
    const NS = 'prompt-enhance'
    const REMOTE_NS = 'prompt-enhance'

    let runtime = null   // apply 内赋值，供引擎探测 ctx.remote（通道 A）

    // ……（组件与引擎，见下）

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        runtime = ctx
        ctx.effect(() => ctx.locale.register(NS, {
          zh: { trigger: { label: '优化提示词' /* … */ } },
          en: { trigger: { label: 'Improve prompt' /* … */ } },
        }))
        const t = ctx.locale.bind(NS)
        ctx.slots.inject(SLOT, () =>
          ctx.slots.register(
            { name: SLOT, id: 'prompt-enhance', order: 10 },
            (props) => h(EnhanceTrigger, { ...props, t }),
          ),
        )
      },
    }
  },
})
```

### 9.2 工具行芯片与 portal 浮层

芯片只管开关，浮层单独一个组件，靠 ref 拿芯片位置：

```js
function EnhanceTrigger(props) {
  const { useInput, inputActions, t } = props
  const draft = useInput((s) => s.draft)
  const phase = useInput((s) => s.phase)
  const rev = useInput((s) => s.draftRev)
  const chips = useInput((s) => s.occurrences.length)
  const [open, setOpen] = React.useState(false)
  const btnRef = React.useRef(null)

  const disabledReason =
    draft.trim() === '' ? t('trigger.tip.empty')
    : phase !== 'plain' ? t('trigger.tip.busy')
    : chips > 0 ? t('trigger.tip.chips')
    : ''

  return h(React.Fragment, null,
    h('button', {
      ref: btnRef,
      type: 'button',
      className: 'pe-trigger',
      disabled: Boolean(disabledReason),
      title: disabledReason || undefined,
      'aria-label': t('trigger.label'),
      'aria-expanded': open,
      'aria-haspopup': 'dialog',
      onClick: () => { if (!disabledReason) setOpen((v) => !v) },
    },
      h('span', { className: 'pe-icon', 'aria-hidden': 'true' }, '✨'),
      h('span', { className: 'pe-label' }, t('trigger.label')),
    ),
    open ? h(EnhancePopover, {
      t, inputActions, draft, rev, phase, anchorRef: btnRef, onClose: () => setOpen(false),
    }) : null,
  )
}
```

定位与关闭（面板挂到 `document.body`，不参与输入框卡片的布局与裁剪）：

```js
function useAnchoredStyle(anchorRef, popRef, open) {
  const [style, setStyle] = React.useState(null)

  React.useEffect(() => {
    if (!open) return
    const place = () => {
      const el = anchorRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const w = Math.max(240, Math.min(560, window.innerWidth - 16))
      const maxHeight = Math.min(window.innerHeight * 0.6, 480)
      const h = popRef.current ? Math.min(popRef.current.offsetHeight, maxHeight) : 0
      const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8))
      let top = r.top - 8 - h                                   // 优先放在芯片上方（不遮挡输入区）
      if (h === 0 || top < 8) top = Math.min(r.bottom + 8, window.innerHeight - maxHeight - 8)
      if (top < 8) top = 8
      setStyle({ position: 'fixed', left, top, width: w, maxHeight })
    }
    place()
    // 面板自身高度变化（换行、loading→preview）后重新定位
    const ro = typeof ResizeObserver !== 'undefined' && popRef.current ? new ResizeObserver(place) : null
    if (ro) ro.observe(popRef.current)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)   // 捕获阶段：聊天区内部滚动也能跟上
    return () => {
      if (ro) ro.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  return style
}

function EnhancePopover({ t, inputActions, draft, rev, phase, anchorRef, onClose }) {
  const ref = React.useRef(null)
  const style = useAnchoredStyle(anchorRef, ref, true)

  // 打开后把焦点移进面板（Esc 才能可靠收到），关闭时由触发器的 effect 归还焦点
  React.useEffect(() => { ref.current?.focus() }, [])

  // 面板外点击 = 关闭（不写草稿）；portal 节点用 ref.contains 判断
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
  }, [])

  return createPortal(
    h('div', {
      ref,
      className: 'pe-popover',
      role: 'dialog',
      'aria-label': t('panel.title'),
      tabIndex: -1,
      style: style || { position: 'fixed', left: 0, top: 0, visibility: 'hidden' },
    },
      h(EnhancePanel, { t, inputActions, draft, rev, phase, onClose }),
    ),
    document.body,
  )
}
```

> 首帧 `popRef` 高度还不可测（`h === 0`）时先按"下方"兜底，`ResizeObserver` 量到真实高度后自动改到上方；这样打开瞬间不会闪，也不会遮住正在看的输入区。

### 9.3 预览面板（生成 → 预览 → 应用）

```js
function EnhancePanel({ t, inputActions, draft, rev, phase, onClose }) {
  const [state, setState] = React.useState({ kind: 'loading' })
  const [gen, setGen] = React.useState(0)          // "重新生成"自增，触发 effect 重跑
  const [mode, setMode] = React.useState('auto')   // 'auto' | 'model'（点"重试模型"后强制）
  const abortRef = React.useRef(null)
  const snapshotRef = React.useRef({ text: draft, rev })

  React.useEffect(() => {
    const ctrl = new AbortController()
    abortRef.current = ctrl
    let alive = true
    const accept = (res) => { if (alive && !ctrl.signal.aborted) setState({ kind: 'preview', res }) }
    enhance({
      text: snapshotRef.current.text,
      locale: document.documentElement.lang || 'zh',
      mode,
      signal: ctrl.signal,
      onPartial: accept,        // 规则结果先出：面板立刻可读（§4.4 auto 时序）
    })
      .then(accept)             // 终版：模型结果，或规则终版
      .catch((err) => {
        if (!alive || ctrl.signal.aborted || err.code === 'aborted') return
        setState({ kind: 'error', code: err.code || 'generic' })
      })
    return () => { alive = false; ctrl.abort() }
  }, [gen, mode])

  const onApply = () => {
    if (state.kind !== 'preview') return
    // 生成期间用户已经在输入框里继续打字或提交：不覆盖
    if (phase !== 'plain' || rev !== snapshotRef.current.rev) { setState({ kind: 'conflict' }); return }
    inputActions.setDraft(state.res.text)
    abortRef.current?.abort()   // 已应用：丢弃可能还在路上的模型结果，绝不覆盖
    setState({ kind: 'applied', res: state.res, before: snapshotRef.current.text })
  }

  const retryModel = () => { setMode('model'); setGen((n) => n + 1) }

  return h('div', {
    className: 'pe-panel',
    onKeyDown: (e) => { if (e.key === 'Escape') { abortRef.current?.abort(); onClose() } },
  },
    h(StatusRow, { t, state, onRetryModel: retryModel, onStop: () => { abortRef.current?.abort(); onClose() } }),
    state.kind === 'preview' ? h(Notes, { t, notes: state.res.notes }) : null,
    state.kind === 'preview' ? h(Diff, { t, before: snapshotRef.current.text, after: state.res.text }) : null,
    h(Actions, { t, state, onApply, onClose, onRetry: () => { setState({ kind: 'loading' }); setGen((n) => n + 1) } }),
  )
}
```

`Notes` / `Diff` / `Actions` 是纯展示子组件（样式规格见 §5.2 表）：`Actions` 按 `state.kind` 条件渲染 —— preview 态显示"重新生成""应用修改"，error 态显示"重试"，applied 态显示"✓ 已应用（撤销）"，撤销逻辑见 §9.4。

`StatusRow` 显示通道与耗时：

```js
const ERROR_CODES = new Set(['timeout', 'offline', 'unauthorized', 'too_long', 'model'])

function StatusRow({ t, state, onRetryModel, onStop }) {
  const res = state.kind === 'preview' ? state.res : null
  const errorKey = 'panel.error.' + (ERROR_CODES.has(state.code) ? state.code : 'generic')
  const label = res
    ? (res.channel === 'model' ? t('panel.channel.model') : t('panel.channel.rules'))
    : state.kind === 'error' ? t(errorKey)
    : t('panel.status.loading')
  const ms = res ? res.elapsedMs + ' ms' : ''
  const degraded = Boolean(res && res.channel === 'rules' && res.degraded)
  return h('div', { className: 'pe-status' },
    h('span', { className: 'pe-status-title' }, '✨ ' + t('panel.title')),
    h('span', { className: 'pe-status-meta' }, label + (ms ? ' · ' + ms : '')),
    state.kind === 'loading'
      ? h('button', { type: 'button', className: 'pe-link', onClick: onStop }, t('panel.action.stop'))
      : null,
    degraded ? h('button', {
      type: 'button', className: 'pe-link', onClick: onRetryModel,
    }, t('panel.retryModel')) : null,
  )
}
```

`degraded` 为真只有一种情况：`auto` 下模型探测成功但调用失败/超时，且用户尚未应用 —— 此时展示规则结果并给"重试模型"入口（§4.4、§6.6.1）。

### 9.4 应用与撤销（含 `draftRev` 校验）

```js
function useUndo(inputActions, useDraft, usePhase) {
  const draft = useDraft((s) => s.draft)
  const phase = usePhase((s) => s.phase)
  // 只在“当前草稿仍等于应用后的文本”时才允许撤销，避免覆盖用户新输入
  return (before, after) => {
    if (draft !== after || phase !== 'plain') return false
    inputActions.setDraft(before)
    return true
  }
}
```

撤销入口 5 秒后隐藏：

```js
React.useEffect(() => {
  if (state.kind !== 'applied') return
  const id = setTimeout(() => setState({ kind: 'idle' }), 5000)
  return () => clearTimeout(id)
}, [state.kind])
```

### 9.5 引擎：`enhance()` 与规则实现

```js
class EnhanceError extends Error {
  constructor(code) { super(code); this.code = code }
}

const MAX_INPUT = 8000
const MODEL_TIMEOUT = 8000

/** @returns {Promise<{text:string, notes:Array, channel:'model'|'rules', elapsedMs:number, degraded?:boolean}>} */
async function enhance({ text, locale, mode = 'auto', signal, onPartial }) {
  const t0 = Date.now()
  if (!text.trim()) throw new EnhanceError('empty')
  if (text.length > MAX_INPUT) throw new EnhanceError('too_long')
  if (signal?.aborted) throw new EnhanceError('aborted')

  const rulesResult = () => ({ ...enhanceWithRules(text, locale), channel: 'rules', elapsedMs: Date.now() - t0 })

  if (mode === 'rules') return rulesResult()

  if (mode === 'model') {
    const out = await runModel(text, locale, signal)
    return { ...out, channel: 'model', elapsedMs: Date.now() - t0 }
  }

  // auto：先把规则结果交给界面（毫秒级可见），再尝试模型（§4.4）
  const quick = rulesResult()
  if (onPartial) onPartial(quick)
  if (probe() !== 'model') return quick
  try {
    const out = await runModel(text, locale, signal)
    return { ...out, channel: 'model', elapsedMs: Date.now() - t0 }
  } catch (err) {
    if (err.code === 'aborted') throw err
    return { ...quick, degraded: true }   // 模型失败：保留规则结果，状态行给"重试模型"
  }
}

function enhanceWithRules(text, locale) {
  const origin = text          // 所有 test 都针对原文判断，避免规则互相干扰
  let cur = text
  const notes = []
  for (const rule of RULES) {
    if (!rule.test(origin)) continue
    const next = rule.apply(cur, locale)
    if (next !== cur) { cur = next; notes.push({ id: rule.id, kind: rule.kind, label: 'panel.note.' + rule.note }) }
  }
  return { text: cur, notes }
}

// —— 通道探测（同步能力检查，毫秒级；不等待网络）——
function httpChannelAvailable() {
  return typeof fetch === 'function'
    && typeof location !== 'undefined'
    && /^https?:$/.test(String(location.protocol || ''))
}

function probe() {
  let ns = null
  try { ns = runtime?.remote?.[REMOTE_NS] } catch { ns = null }   // 未声明的命名空间会抛
  if (ns && typeof ns.enhance === 'function') return 'model'        // 通道 A 已装配
  if (typeof host !== 'undefined' && host && typeof host.call === 'function') return 'model'  // 通道 B
  if (httpChannelAvailable()) return 'model'                        // 通道 H：本插件 Host 路由
  return 'rules'
}

async function enhanceWithModel(text, locale, signal) {
  let ns = null
  try { ns = runtime?.remote?.[REMOTE_NS] } catch { ns = null }
  if (ns && typeof ns.enhance === 'function') {
    return normalizeModelResult(await ns.enhance({ text, locale }))                        // 通道 A
  }
  if (typeof host !== 'undefined' && host && typeof host.call === 'function') {
    return normalizeModelResult(await host.call('prompt-enhance/enhance', { text, locale })) // 通道 B
  }
  if (httpChannelAvailable()) return enhanceViaHttp(text, locale, signal)                  // 通道 H
  throw new EnhanceError('unsupported')
}

/** 通道 H：同源 POST，本插件 Host 半负责真正调用 ctx.llm.stream。 */
async function enhanceViaHttp(text, locale, signal) {
  let res
  try {
    res = await fetch('/api/prompt-enhance/enhance', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, locale }),
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
    })
  } catch (err) {
    if (err && err.name === 'AbortError') throw new EnhanceError('aborted')
    throw new EnhanceError('offline')
  }
  if (!res.ok) {
    // 只有本插件 Host 半会返回 { code } 形状；api-gateway 的前缀路由给的是文本 401 unauthorized，
    // 说明 exact 路由未注册（Host 半未装载 / 未重启）→ 统一判为 unsupported。
    let body = null
    try { body = await res.json() } catch { body = null }
    const code = body && typeof body.code === 'string' ? body.code : ''
    if (!code) throw new EnhanceError('unsupported')
    if (code === 'aborted') throw new EnhanceError('aborted')
    throw new EnhanceError(ERROR_CODES.has(code) ? code : 'model')
  }
  return normalizeModelResult(await res.json())
}

async function runModel(text, locale, signal) {
  try {
    return await withTimeout(enhanceWithModel(text, locale, signal), MODEL_TIMEOUT, signal)
  } catch (err) {
    if (err && (err.code === 'aborted' || err.code === 'timeout')) throw err
    if (err instanceof EnhanceError) throw err
    throw new EnhanceError('model_error')
  }
}

function withTimeout(promise, ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(new EnhanceError('timeout')), ms)
    const onAbort = () => { clearTimeout(id); reject(new EnhanceError('aborted')) }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => { clearTimeout(id); resolve(v) },
      (e) => { clearTimeout(id); reject(e) },
    )
  })
}

function normalizeModelResult(res) {
  if (!res || typeof res.text !== 'string' || !res.text.trim()) throw new EnhanceError('model_error')
  return {
    text: res.text,
    notes: Array.isArray(res.notes)
      ? res.notes.map((n) => ({ id: String(n), kind: 'detail', label: 'panel.note.' + n }))
      : [],
  }
}

const RULES = [
  {
    id: 'trim', kind: 'style', note: 'style',
    test: (s) => /^\s|\s$|\n{3,}/.test(s),
    apply: (s) => s.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '').replace(/\n{3,}/g, '\n\n'),
  },
  {
    id: 'punct', kind: 'style', note: 'style',
    test: (s) => /([。！？!?，,.])\1{1,}|\.\.\./.test(s),
    apply: (s) => s.replace(/([。！？!?，,])\1+/g, '$1').replace(/\.\.\./g, '…'),
  },
  {
    id: 'greeting', kind: 'style', note: 'style',
    test: (s) => /^(你好|您好|在吗|我想问一下|请问|hi|hello|hey)[\s，,。.!！]*/i.test(s),
    apply: (s) => s.replace(/^(你好|您好|在吗|我想问一下|请问|hi|hello|hey)[\s，,。.!！]*/i, ''),
  },
  {
    id: 'format', kind: 'detail', note: 'format',
    test: (s) => /代码|函数|报错|bug|code|function|error/i.test(s) && !/输出|格式|完整|只给|output/i.test(s),
    apply: (s) => s + '\n\n输出要求：直接给出完整代码，不要解释修改过程。',
  },
  {
    id: 'constraint', kind: 'constraint', note: 'constraint',
    test: (s) => /改|优化|重构|fix|refactor/i.test(s) && !/只|不要|必须|保持|only|must|keep/i.test(s),
    apply: (s) => s + '\n约束：只改动必要的部分，保持现有命名与代码风格一致。',
  },
]
```

> 规则顺序即优先级；`format`/`constraint` 的 `test` 用"是否已有同类线索"做幂等保护，避免二次增强时重复追加。

### 9.6 通道 H：Host 半完整实现（v1 默认）

```js
// index.js —— Host 半：注册同源路由，内部调用 ctx.llm.stream
export const inject = ['webServer']

const ROUTES = ['/api/prompt-enhance/enhance', '/x-prompt-enhance/enhance']
const MAX_INPUT = 8000
const CALL_TIMEOUT_MS = 15000
const MAX_OUTPUT = 12000

const SYSTEM = {
  zh: '把 <draft> 改写成一条更清晰、更可执行的请求……(完整文本与示例见 §6.2)',
  en: 'Rewrite <draft> into a clearer, more actionable request……(见 §6.2)',
}

export function apply(ctx) {
  // 主路由在 /api 下，可能被 api-gateway 的前缀路由先接管 → 再挂一条绕开网关的备用路由
  ctx.effect(() => {
    const offs = ROUTES.map((path) => ctx.webServer.register({
      kind: 'exact',
      path,
      handler: (req, res) => { void handle(ctx, req, res) },
    }))
    return () => { for (const off of offs) try { off() } catch { /* 关闭期忽略 */ } }
  })
}

async function handle(ctx, req, res) {
  if (req.method !== 'POST') return send(res, 405, { code: 'not_allowed', message: 'POST only' }, { allow: 'POST' })
  if (!trusted(ctx, req)) return send(res, 403, { code: 'forbidden', message: 'untrusted origin' })

  const body = await readJson(req).catch(() => null)
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) return send(res, 400, { code: 'empty', message: 'text is required' })
  if (text.length > MAX_INPUT) return send(res, 413, { code: 'too_long', message: `text exceeds ${MAX_INPUT} chars` })

  const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
  if (!selection || !selection.provider || !selection.model) {
    return send(res, 503, { code: 'model', message: 'no default model selected' })
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS)
  res.on('close', () => { clearTimeout(timer); controller.abort() })

  try {
    const text = await rewrite(ctx, selection, {
      text,
      locale: body?.locale === 'en' ? 'en' : 'zh',
      signal: controller.signal,
    })
    send(res, 200, { text })
  } catch (err) {
    const aborted = err?.code === 'aborted' || err?.name === 'AbortError'
    send(res, aborted ? 499 : 502, { code: aborted ? 'aborted' : 'model', message: String(err?.message || err) })
  } finally {
    clearTimeout(timer)
  }
}

/** 按模型元数据取最低思考档：改写不需要深度推理，也避免思考先把输出预算吃光。 */
function leastEffort(model) {
  const first = model?.reasoning?.efforts?.[0]
  return typeof first?.id === 'string' ? first.id : undefined
}

/** 收集一个流：text-delta 累加；只有 block-end 给全文的适配器按 index 兜底。 */
async function collect(stream) {
  let output = ''
  let finish = null
  const byIndex = new Map()
  const kinds = {}
  for await (const chunk of stream) {
    kinds[chunk.type] = (kinds[chunk.type] || 0) + 1
    if (chunk.type === 'text-delta') output += chunk.text
    else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && chunk.block.text) {
      byIndex.set(chunk.index, chunk.block.text)
    } else if (chunk.type === 'finish') {
      finish = chunk.reason?.kind || null
      if (finish === 'aborted') throw Object.assign(new Error('aborted'), { code: 'aborted' })
      if (finish === 'error') throw new Error(String(chunk.reason.failure?.message || 'model failure'))
    }
  }
  if (!output && byIndex.size > 0) output = [...byIndex.values()].join('')
  return { output, finish, kinds }
}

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
      // prepareCall 由运行时解析鉴权/默认值；configure 里把思考档压到该模型的最低档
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
      // 老运行时没有 prepareCall：退回裸 stream（拿不到模型元数据，只能沿用路由默认思考档）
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
    // 思考吃光预算：finish=max-tokens 且无文本 → 预算翻倍重试一次
    if (attempt === 0 && result.finish === 'max-tokens') {
      maxTokens = Math.min(8192, maxTokens * 2)
      continue
    }
    throw Object.assign(
      new Error('empty model output ' + JSON.stringify({ via, kinds: result.kinds, finish: result.finish, maxTokens })),
      { code: 'model' },
    )
  }
}
```

Client 半的调用侧（完整实现见 §9.5 的 `enhanceWithModel` / `enhanceViaHttp`，此处只强调契约）：

```js
// 同源 POST；Host 半未加载时这里是 404 → unsupported（提示重启 DSH）
const res = await fetch('/api/prompt-enhance/enhance', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text, locale }),
  signal,
  credentials: 'same-origin',
  cache: 'no-store',
})
```

> 注意：`provider` / `model` 取自 `agentDefaultModel.currentSelection()`，与界面右上角一致；未选模型时返回 503 → `panel.error.model`。改动 Host 半后在 Plugin Manager 里禁用再启用本插件即可重载（实测无需重启 DSH）。

### 9.6 补充：模型清单路由与选择校验

```js
// index.js —— 与 handle() 并列注册，供面板右上角的选择器读取目录
const MODEL_PATHS = ['/api/prompt-enhance/models', '/x-prompt-enhance/models']

async function availableModels(ctx) {
  const llm = ctx.get('llm')
  if (!llm) return null
  const entries = []
  for (const info of llm.listProviders()) {
    try {
      const models = await llm.listModels(info.id)
      for (const m of models) entries.push({ provider: m.provider, model: m.id, name: m.name || m.id })
    } catch { /* 单个 provider 取不到就跳过，不整体失败 */ }
  }
  return entries.length === 0 || entries.length > MAX_MODELS ? null : entries.slice(0, MAX_MODELS)
}

/** 请求里带了 provider/model 就校验；只给一半或不在目录里直接拒绝，避免静默换模型。 */
async function resolveSelection(ctx, payload) {
  const { provider, model } = payload
  if (provider === undefined && model === undefined) return defaultSelection(ctx)
  if (typeof provider !== 'string' || typeof model !== 'string') throw { code: 'bad_model' }
  const list = await availableModels(ctx)
  const hit = list === null ? undefined : list.find((m) => m.provider === provider && m.model === model)
  if (!hit) throw { code: 'bad_model' }
  return { provider, model, name: hit.name }
}

async function handleModels(ctx, req, res) {
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  const send = (code, body) => { res.statusCode = code; res.end(JSON.stringify(body)) }
  if (req.method !== 'GET') { res.setHeader('allow', 'GET'); return send(405, { code: 'method', message: 'GET only' }) }
  if (!trusted(ctx, req)) return send(403, { code: 'forbidden', message: 'untrusted origin' })
  const selection = defaultSelection(ctx)
  if (selection === null) return send(503, { code: 'model', message: 'no default model selection available' })
  const models = await availableModels(ctx)
  if (models === null) return send(502, { code: 'model', message: 'model catalog unavailable' })
  send(200, { default: selection, models })
}

// apply() 里四条 exact 路由
mount(ROUTE_PATHS, handle)
mount(MODEL_PATHS, handleModels)
```

### 9.7 通道 A：落地步骤（需重构建）

1. `dsh-llm` 的 `GenerateOptions`/`StreamChunk` 无需改动，直接复用（§6.4）。
2. 在承载该能力的 Host 包里新增服务方法并声明 Remote 方法（Typert 声明源）。
3. 运行 Typert 生成器产出 `typert.host.js` / `typert.remote-client.js`。
4. 在 `@deepseek-ai/dsh-api-remotes` 的 Client 装配里新增显式 `/remote` 导入与挂载（C1）。
5. 重新构建 Web 产物并刷新页面。安装完成后 `probe()` 会自动发现该命名空间并返回 `'model'`，**Client 半代码无需改动**（`enhanceWithModel` 已按 `ctx.remote[REMOTE_NS]` 分支实现，§9.5）。
6. 回归：`plugin_manager` 安装的 bundle 仍可正常加载（Remote 命名空间与 bundle 无关，仅由装配决定）。

---

## 10. 边界与失败模式

| # | 场景 | 行为 |
| --- | --- | --- |
| 1 | 草稿为空 / 只有空白 | 按钮禁用，提示"先输入一些内容" |
| 2 | 任务活动面板展开 | 工具行整体 `hidden={activity}`，芯片随之隐藏；收起后自动恢复，不报错（C6） |
| 3 | `phase !== 'plain'`（发送/排队/裁决中） | 入口禁用，不吞掉发送流程 |
| 3b | 草稿以命令或引用芯片开头（`/goal …`、`@a.md …`） | 可用：只优化前缀后的正文，写回用 `insertText` 区间替换；面板提示前缀原样保留（§5.8） |
| 3c | 前缀后没有正文、或芯片夹在正文中间 | 禁用并说明原因（`blocked('empty')` / `blocked('chips')`） |
| 4 | 草稿含引用 chips（非前缀） | 入口禁用并说明；不静默丢 chips（§7.4） |
| 5 | 生成过程中用户继续输入 | 允许；应用时 `draftRev` 不一致 → 冲突三选一（§7.3） |
| 6 | 生成过程中切换会话 | `abort()` + 回 `idle`，晚到结果丢弃 |
| 7 | 模型探测成功但调用超时 / 断网 / 未授权 | `auto` 下保留规则结果并标"未使用模型 ▸ 重试模型"（`degraded`）；用户点重试后 `mode:'model'`，失败才显示 `timeout`/`offline`/`unauthorized` 错误行 |
| 8 | 模型返回带前言或代码围栏 | 客户端剥离围栏与前缀后展示；剥不干净也照常展示，用户可见 |
| 9 | 草稿超过 8000 字符 | `too_long`，不发请求 |
| 10 | 用户连点触发芯片 | 开关语义：已开则关；同一次生成内只允许一个请求，旧的 `abort()` |
| 11 | `Esc` 被其它全局快捷键占用 | 仅在面板打开且事件源在面板/芯片上时拦截，`stopPropagation` 不越界 |
| 12 | 规则引擎把文本改坏（例如寒暄被删） | 预览可见 + 取消/撤销兜底；规则集合保持"最小改动"，语义性补充默认关闭 |
| 13 | 插件被禁用或卸载 | `ctx.effect` 返回的清理函数注销 slot 与词典、移除 `<style>`；无残留 DOM |
| 14 | 深色主题 | 只用 `--dsw-alias-*`，无需额外适配 |
| 15 | 卡片宽度 < 560px（窄窗口/侧栏） | 芯片按 `@container` 降级为 `✨` 单图标，`title`/`aria-label` 给全称；不换行、不横向溢出 |
| 16 | 浮层超出视口（贴边/窗口很矮） | 按 §5.2 定位算法 clamp：先翻到下方，再上下夹紧；面板内滚动，绝不把页面撑出横向滚动条 |
| 17 | 浮层打开时页面/聊天区滚动 | `scroll`（捕获阶段）与 `resize` 触发重定位，浮层始终贴住芯片 |
| 18 | 用户在 `preview(rules)` 就点"应用" | 立即 `abort()` 在途模型请求，模型结果即使随后到达也被 `signal.aborted` 丢弃，不覆盖草稿 |

---

## 11. 测试计划

### 11.1 手工用例矩阵

| # | 步骤 | 期望 |
| --- | --- | --- |
| 1 | 输入"帮我改一下这段代码，快一点" → 点按钮 → 应用 | 草稿被替换为含输出格式/约束的文本；原文字符不回显 |
| 2 | 同上前提，观察面板 | 原文与增强后同时可见；变动 chips 非空；通道标签为"本地规则增强" |
| 3 | 点"取消" / 点面板外 / `Esc` | 三者都只关闭面板，草稿**一字节不变**；在途请求被 abort |
| 4 | 点按钮后按 `Esc` | 面板收起（若在 loading 则同时中止） |
| 5 | 位置与布局 | 芯片在工具行内、紧邻权限控件右侧；**点击前后输入框卡片高度、窗口滚动条、聊天区位置均不变**（截图对比）；深/浅色主题均可读 |
| 6 | 草稿里插入引用 chip 后点按钮 | 按钮禁用，`title` 说明原因 |
| 7 | 发送中（`phase !== 'plain'`）点按钮 | 按钮禁用，不影响发送 |
| 7b | 草稿写成 `/goal 帮我改一下这段代码` → 点按钮 → 开始优化 → 应用 | 面板出现「只优化它们后面的正文」；应用后命令芯片仍在、正文被替换为改写文本；撤销只还原正文 |
| 8 | 展开面板后继续输入，再点"应用" | 出现冲突提示；选"取消"草稿保持新输入 |
| 9 | 应用后立即撤销 | 恢复原文；若期间改过草稿则撤销不可用 |
| 10 | 新会话 hero 态 | **同样有入口**（`input.left` 无 variant 限制）；点击正常浮出面板 |
| 11 | 切换会话时面板打开 | 面板关闭、请求中止，无晚到写入 |
| 12 | 语言切到 English | 按钮与面板文案全英文，无中文残留 |
| 13 | 连续点击触发芯片 10 次 | 只有一个请求在飞；无重复写回 |
| 14 | 禁用插件 | 芯片消失，工具行恢复原样、无残留间距 |
| 15 | 窗口缩到卡片 < 560px | 芯片降级为 `✨` 单图标，不换行、不撑破工具行、不出现横向滚动 |
| 16 | 卡片贴近视口右侧 / 底部 | 浮层按定位算法 clamp，不出视口；内容在浮层内滚动 |
| 17 | 面板打开时滚动聊天区 | 浮层跟随芯片重新定位，不出现"错位悬空" |
| 18 | 任务活动面板展开（`.tools` 隐藏） | 芯片随工具行一起隐藏；活动面板收起后恢复 |

### 11.2 规则引擎单测

规则引擎是纯函数，可脱离浏览器测试（Node 24 直接跑）：

```js
import assert from 'node:assert/strict'

void (async () => {
  // 幂等：二次增强不再变化
  const once = enhanceWithRules('帮我改一下这段代码，快一点', 'zh')
  const twice = enhanceWithRules(once.text, 'zh')
  assert.equal(twice.text, once.text)

  // 规则独立：format 追加的"不要…"不得抑制 constraint 的判定
  // （`test` 一律针对原文 origin，这是回归测试的固定断言）
  assert.deepEqual(once.notes.map((n) => n.id), ['format', 'constraint'])

  // 保真：不增删用户未提供的事实
  assert.ok(!/https?:\/\/|版本号|文件路径/.test(once.text))

  // 空输入：被拒绝而不是返回空串（enhance 是 async，必须用 rejects）
  await assert.rejects(() => enhance({ text: '   ' }), /empty/)
})()
```

建议覆盖：每条规则一条正例 + 一条反例；中英混排；全角空格；emoji；超长文本；`format` 与 `constraint` 的幂等性。

---

## 12. 风险与后续

### 12.1 主要风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 通道 A 需要改 app 源码并重构建 | 普通用户无法自行升级到模型改写 | 文档明确区分"C 开箱即用 / A、B 需额外条件"；不承诺做不到的能力 |
| 通道 B 的动态插件挂载流程未验证 | 免构建路线的落地成本未知 | 先按 C 发布，B 作为实验分支；§13.3 标注未验证 |
| 窄卡片塞不下芯片文字 | 工具行在窄窗口下被压缩，芯片可能挤压权限控件 | 注入 `@container (max-width:560px)` 规则收起文字只留图标（§5.1、C6）；芯片 `flex:none` 不参与收缩 |
| 规则引擎质量上限 | 增强效果有限，可能"看起来像套模板" | 预览先给用户判断；规则可配置；后续接模型 |
| 模型输出带前言/围栏 | 污染草稿 | 客户端剥离 + 预览可见 + 可撤销 |

### 12.2 后续版本

- v1.1：规则可配置（插件 `config` 里开关每条规则）。
- v1.2：通道 B 打通后，`notes` 由模型以 JSON 返回，chips 更精确。
- v1.3：`captureInsertion` + `insertText` 支持 chips 场景（§7.4）。
- v2：多候选（3 选 1）、自定义系统提示词、按会话记忆开关。

### 12.3 单文件优先策略

"尽量简洁"是硬约束：默认把规则引擎内联进 `client.js`，不拆 `rules.js`、不加 CSS 文件、不加依赖、不写构建脚本。只有当规则数量超过 ~15 条或需要独立单测时才拆文件——拆出后仍不引入构建。

---

## 13. 附录

### 13.1 术语

| 术语 | 含义 |
| --- | --- |
| bundle | 带 `dsh.bundle.patch` 的插件包，用 `install_bundle` 安装 |
| slot | 界面的命名扩展位，如 `conversation.input.left` |
| chips / occurrence | 输入框里的引用标签（文件、片段），`InputState.occurrences` |
| `draftRev` | 草稿版本号，用于乐观锁 |
| Typert | DSH 的 Host↔Client 类型化远程生成体系 |
| 动态 Cordis 插件 | 由 `cordis_define` 挂载的双半插件，Host/Client 通过 `harness.handle` / `host.call` 通信 |
| hero 态 | 新会话的欢迎页（大输入框），此时 `variant === 'hero'` |
| portal | `react-dom` 的 `createPortal`，把 DOM 挂到 `document.body` 下以脱离裁剪容器 |

### 13.2 源码索引

| 结论 | 位置 |
| --- | --- |
| Client 能力集构建期固定，不能新增 Remote | `node_modules/@deepseek-ai/dsh-api-remotes/README.md` |
| `host.call` / `harness.handle` 仅动态插件 | `dsh-cordis-client-runner/src/client/index.ts:132-170`；`dsh-cordis-host-runner/src/host/guard.ts:595-620` |
| 命令不回传文本 | `dsh-api-session-controller/src/client/sessions/session.ts:406-417` |
| `GenerateOptions` | `dsh-llm/src/types.ts:564-606` |
| `StreamChunk`（text-delta / finish） | `dsh-llm/src/types.ts:496-508` |
| `RequestUserInput` / 消息内容块 | `dsh-llm/src/types.ts:531-536`；`dsh-llm/src/message.ts:143` |
| `InputState` / `InputActions` | `dsh-client-ui-conversation/src/client/contract/input.ts` |
| `setDraft` 抹掉 chips、无 phase 保护 | `dsh-client-ui-conversation/src/client/input/facade.ts:229` |
| 输入框工具行结构（权限 → plan → left → 右侧 model） | `dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:504-545` |
| 工具行样式（容器查询、芯片尺寸、activity 隐藏） | `dsh-client-ui-conversation/src/client/skeleton/InputBar.module.css:273-333`、`:335-372` |
| slot `conversation.input.left` / `input.right` / `input.permission` 声明 | `dsh-client-ui-conversation/src/client/contract/slots.ts:320`、`:325`、`:352-355` |
| portal 浮层先例（外部点击、Escape、锚定） | `dsh-client-ui-model-selection/src/client/ModelSelect.tsx:35`、`:158-168`、`:276-278`、`:479-488` |
| `react-dom` 在 web 模块种子表内（可 `require`） | `@deepseek-ai/dsh-web-frontend/dist/assets/index-Ciz7DZxv.js`（`staticModules`/`qJ()`）；`dsh-client-modules/src/client/system.ts:330` |
| locale 服务 `register` / `bind` | `dsh-client-locale/src/client/index.ts:403-460` |
| Client 加载器契约、主题令牌 | `dsh-doc` 技能：`references/ui-plugin.md`、`references/host-plugin.md`、`references/plugin-development.md` |

### 13.3 验证状态清单

| 结论 | 状态 |
| --- | --- |
| `conversation.input.left` 存在、参数与渲染位置（权限之后） | ✅ 运行时 inspect + 源码确认 |
| `useInput` / `inputActions` 是 `input.left` 的 standardProps | ✅ 运行时 inspect 确认 |
| `react-dom`（`createPortal`）可在客户端半 `require` | ✅ 模块种子表确认 |
| 固定浮层必须 portal 到 body | ✅ `slots.ts:320` purpose 原文确认 |
| 芯片与权限控件的实际视觉间距（28px 对齐） | ⚠️ 需实现后目视核对 |
| `setDraft` 语义与 chips 丢失 | ✅ 源码确认 |
| Client 无法新增 Remote 命名空间 | ✅ README 明文确认 |
| `host.call`/`harness.handle` 语法与 JSON 限制 | ✅ 源码确认（未实测运行） |
| `ctx.llm.stream` 与 `GenerateOptions` / `StreamChunk` | ✅ 类型定义确认 + 单测 mock；**并已在真实运行实例上实测**（禁用→启用重载后返回 200 模型改写文本） |
| `ctx.llm.prepareCall(config, signal, configure)` 与最低思考档 | ✅ 源码（`dsh-llm/src/index.ts`）+ 单测；实测主链路 |
| `ctx.webServer.register({kind:'exact'})` 与 `WebRoute` | ✅ 源码（`dsh-host-webserver`）+ 单测注册/处置 + 真实实例注册成功 |
| `ctx.webServer.getOrigin()` / `WebAccess` | ✅ 源码确认 |
| `ctx.agentDefaultModel.currentSelection()` | ✅ 源码确认 + 单测（`{provider,model,reasoningEffort?}`）+ 实测取到界面默认模型 |
| `ctx.get('theme').getTheme()` 快照与 `theme/change` 事件 | ✅ 源码确认（`dsh-client-ui-theme/src/client/index.ts`）+ layout 的 `theme-presenter.ts` 确认 `body` 上的内联变量与 `data-ds-dark-theme` 开关 |
| `ctx.locale.getLocale()` / `locale/change`（语言跟随） | ✅ 源码确认（`dsh-client-locale/src/client/index.ts` 的 `getLocale`/`bind`）；实现另加 `<html lang>` 观察兼底，单测覆盖 auto/zh/en 三态与 `t()` 切换 |
| `api-gateway` 的 `/api` 前缀路由与 exact 路由优先级 | ✅ 实测：未注册 exact 时落到 gateway 返回 401 `unauthorized`；注册后 exact 优先，主路由 200 |
| 禁用→启用插件可重新装载 Host 半（无需重启 DSH） | ✅ 实测：改前 502 → 禁用后 405 → 启用后 200 |
| 输入卡片根节点带 `data-composer-card`（浮层可据此锚定并避开卡片） | ✅ 源码确认（`InputBar.tsx:458-462`）+ 实现采用 |
| `settings.section` 可挂载（`{id, order, label}`）且 `label` 支持 thunk | ✅ 运行时 inspect + 单测注册断言；设置弹窗内可见「提示词增强」节 |
| DSH 字号以 `--dsh-content-font-size` 内联在 `body` 上、portal 可继承 | ✅ 源码（`theme-presenter.ts` `apply()`）+ 实现采用（`--pe-scale`） |
| `--dsw-specific-sidebar-fill` 为实色（贴近 composer 的面板底色） | ✅ 源码（`design-platform.css`）确认；实机深色下替换后不再发灰 |
| 动态 Cordis 插件的安装/启停入口 | ⚠️ 未验证 |
| `insertText(text, span)` 只替换区间、保留命令与引用芯片 | ✅ 源码（`facade.ts:151-155` → `$replaceDetectSpanWithText`；`prefixChipEnd` 由 `occurrences` 累加得到前缀区间）+ smoke 201 项断言 |
| `phase === 'claimed'` 仍可写回（`frozen` 只覆盖 adjudicating/submitting/sending） | ✅ 源码（`guardOf`）+ smoke 命令模式用例 |
| Typert 生成器与重构建步骤 | ⚠️ 未验证 |
| 插件在运行中页面的最终视觉效果 | ⚠️ 已安装运行，但芯片位置/浮层/文案需用户目视核对（§15） |

本文档自身的可执行性检查（2026-12-05，Node 24 / Electron 内置 Node 实测）：

| 结论 | 状态 |
| --- | --- |
| 文档内 18 段 JS 片段语法 | ✅ `vm.Script` 逐段编译通过（含签名占位段） |
| 设置存取、`settings.section` 注册、`--pe-scale` 样式与齿轮渲染 | ✅ smoke 201 项断言覆盖（设置白名单归一、注册项 `order:30` 与 `label` thunk、`.pe-footer`/`.pe-gear`、`data-pe-font`、分段项选中态、CN/EN 两项与锁定后的恢复链接；命令前缀的 `analyzeDraft`/`planWrite` 分流） |
| 规则引擎行为（`mode:'rules'` 与 `'auto'` 降级） | ✅ 实际执行：`format` + `constraint` 同发（顺序 format→constraint）、二次增强幂等、空输入抛 `empty`、去寒暄、压缩标点、无模型能力时 `auto` 落 `rules` |
| §11.2 单测断言 | ✅ 以 `node:assert/strict` 实际跑通 |

---

## 14 工作区落地记录（v1 实现）

本设计的 v1 已按本工作区结构落地为可直接安装的 bundle，与本文档的差异如下（以代码为准）：

| 项 | 文档 | 实现 | 原因 |
| --- | --- | --- | --- |
| 结果字段 | `{ text, notes, channel, elapsedMs, degraded }` | 同；规则结果不含 `degraded`（缺省视为 false） | 避免把"未降级"与"未知"混为一谈 |
| 错误码 | `model_error` | `model` + 新增 `unsupported` | 与 `panel.error.*` 文案 key 一一对应；`unsupported` 表示探测不到任何模型通道 |
| 引擎导出 | 仅 `enhance` | 额外导出 `__test__`（规则、清洗、探测、`enhance`） | 允许无浏览器冒烟测试；加载器只读取 `inject/apply`，忽略未知字段 |
| 样式注入 | `ctx.effect` 插 `<style>` | 同（`data-plugin` 标记，卸载时移除） | — |
| 芯片文案 | `✨ 优化提示词` | `✨ 优化提示词`（`zh`）/ `✨ Improve`（`en`） | 窄卡片下只留图标 |

已落地文件（`D:\prompt_enhance`）：

| 文件 | 说明 |
| --- | --- |
| `package.json` | `@local/prompt-enhance@1.0.0`；`dsh.bundle.patch` + `dsh.client`（web / immediately / inject ui-conversation） |
| `cordis.patch.yml` | `insert: [{ id: prompt-enhance, name, config: {} }]` |
| `index.js` | Host 半（304 行）：注入 `webServer`、注册主/备两条 exact 路由、解析/校验请求、取 `agentDefaultModel.currentSelection()`、`prepareCall`（最低思考档 + `maxTokens` 预算与翻倍重试）聚合文本、超时与断开取消、状态码映射 |
| `client.js` | 817 行单文件：芯片、portal 浮层、状态机、规则/模型/HTTP 探测、样式、zh/en 文案 |
| `locale/{zh,en}.json` | Plugins 列表标题/描述/详情链接（`docs/DETAIL.md`） |
| `icon.svg` | 48×48 原创图标（< 256 KiB） |
| `docs/DETAIL.md` | 面向使用者的详情页 |
| `README.md` | 定位、安装、目录、测试命令 |
| `test/host.mjs` | Host 半单测（伪造 `ctx`/`req`/`res`/`prepareCall`），**42 项断言** |
| `test/smoke.mjs` | 假 ModuleLoader/React/DOM/data-slot 的冒烟测试，**98 项断言** |
| `.dsh` 链接 | 已通过 `plugin_manager install_bundle` 装入 `desktop` profile（`link:D:/prompt_enhance`），改 Client 代码刷新页面即生效；改 Host 代码禁用→启用插件即重载（无需重启） |

自测命令（无需浏览器、无需安装）：

```bash
ELECTRON_RUN_AS_NODE=1 "/d/dsh/DeepSeek Harness.exe" test/host.mjs
ELECTRON_RUN_AS_NODE=1 "/d/dsh/DeepSeek Harness.exe" test/smoke.mjs
```

覆盖面：Host 侧——路由注册（主 + 备两条 exact）、`inject: ['webServer']`、200 文本、默认模型、消息形状、`temperature 0.2`、`maxTokens` 下限、中/英 system、`purpose` 标记、`prepareCall` 优先且拿到取消信号、按模型元数据选最低思考档（`high` 默认也压到 `low`）、无元数据时不传字段、无 `prepareCall` 时退回 `stream`、`max-tokens` 空输出翻倍重试、`clean` 清洗、GET→405、坏 JSON→400、空→400、8001 字→413、未选模型→503、跨源→403、同源→200、`finish.reason.kind==='error'`→502、`aborted`→499、`AbortError`→499、流抛错→502、空输出→502。Client 侧——包元数据与 `files`/`exports`；locale 字段；`apply` 注入 `conversation.input.left` 且 `order=10`；芯片在空草稿/发送中/含 chips 三种情况下禁用；点击后 `createPortal` 到 `document.body` 且 `role="dialog"`；规则命中组合与幂等；模型输出清洗（围栏/前缀/截断）；`probe()` 在无通道时返回 `rules`；HTTP 通道的路径/凭据/404 与网关 401→`unsupported`、403 `{code:forbidden}`→`forbidden`、502→`model`、网络错误→`degraded`；`enhance` 的 `empty`/`too_long` 拒绝；**文案扁平 key 与本地兜底**（见下）。

### 14.1 安装后首次实测修正（重要）

首次安装到真实 GUI 后，面板把 `panel.title`、`panel.action.cancel` 等**原始 key** 直接显示，且增强报 `panel.error.generic`。两个根因都已修掉：

1. **文案查表是扁平的**。`@deepseek-ai/dsh-client-locale/src/client/index.ts` 的 `lookup`（:480-487）执行 `locales.get(localeKey(locale))?.[key]`，`translate`（:470-478）查不到时**回显 key 本身**，不会自动展开嵌套对象。原字典写成嵌套结构（`{ panel: { title: … } }`），因此全部 miss。
   - 修法：`flattenDict()` 把 `ZH_NESTED`/`EN_NESTED` 递归摊平成 `panel.title` 这类点分 key；`makeT()` 再加一层保护——服务返回 `=== key`（说明当前语言不在回退链上，例如 `active='zh-CN'`）时按 `currentLocale()` 用本地字典兜底，绝不把 key 抛给用户。
2. **`probe()` 抛在 try 之外**。`ctx.remote[PKG]` 对未声明的命名空间可能直接抛错；auto 流程是「先 `onPartial(规则结果)`、后 `probe()`」，于是面板先闪一下预览再整体变成 error，且非 `EnhanceError` 导致 `code` 为空 → 显示 `panel.error.generic`。
   - 修法：`probe()` 整体 `try/catch`（异常视为 `'rules'`）；`EnhancePanel` 的 catch 记录 `detail: String(err.message || err).slice(0, 200)` 并在面板底部以 11px muted 显示，方便回报真实原因。
3. **健壮性**：`apply` 中对 `ctx.locale.register`/`bind` 做存在性与异常保护（热重载残留的 "already has locale" 只退化为本地字典，不拖垮整块 UI）。
4. **模型通道改为插件 Host 半 + 同源路由**（见 §6.5 / §9.6）。原设计假设 Client 半能直接调用模型，实测不可行；v1 改为 Host 半 `ctx.webServer.register` + `ctx.llm`，Client 半 `fetch`。由此新增一条运维事实：**Host 半改动后无需重启，禁用→启用插件即可重新装载**；未装载时路由 404，`enhance()` 自动降级为规则结果并置 `degraded: true` / `degradedCode`，状态行提示原因。

自测覆盖新增：`dicts.zh['panel.title']==='提示词增强'`、`dicts.en['panel.title']==='Improve prompt'`、`makeT((k)=>k)('panel.title')==='提示词增强'`、状态行标题 `✨ 提示词增强`、渲染文本中不含 `^(panel|trigger)\.` 的原始 key。

### 14.2 第二轮实测：模型通道 502 `empty model output`

重启后 Host 半已装载（主/备路由都返回 JSON，而不是网关那条文本 `401 unauthorized`），但两条路由都在 1~2 秒内返回 `502 {"code":"model","message":"empty model output"}`。定位与结论：

- 已排除：路由注册、`agentDefaultModel.currentSelection()`、请求校验都正常——错误发生在"模型跑完但没有文本"，不是 404/503。
- 根因：界面默认模型是 `DeepSeek V4.1 Flash`、思考档 **High**；旧实现把 `reasoningEffort: 'high'` 原样透传，而 `maxTokens` 下限只有 256，思考过程把预算吃光 → `finish.reason.kind === 'max-tokens'` 且没有任何 `text-delta`。这与"1~2 秒就返回"完全吻合（真正生成会明显更久）。
- 修法（`index.js`）：
  1. 改用 `ctx.llm.prepareCall(config, signal, configure)`：由运行时解析鉴权与路由默认值，并在 `configure` 里用 `model.reasoning.efforts[0].id` 把思考档压到该模型**最低档**（`efforts` 按由低到高排列）；
  2. `maxTokens = clamp(ceil(len × 1.6) + 256, 512, 4096)`，比原来的 256 下限宽松得多；
  3. `finish === 'max-tokens'` 且无文本时，预算翻倍**重试一次**（上限 8192）；
  4. 文本收集兼容只在 `block-end.block.text` 给全文的非流式适配器；
  5. 空输出错误带上 `{ via, kinds, finish, maxTokens }`，由面板底部 `detail` 行展示，下次能一眼分清"适配器没走流式"和"思考吃光预算"。
- 附带修正：Host 侧把运行时抛出的 `AbortError`（`name === 'AbortError'`，超时/断连都会抛）也映射成 499，避免被误报为 502。
- 运维事实（已实测修正）：Host 半**不需要重启 DSH**——改完 `index.js` 后在 Plugin Manager 里把 `include:prompt-enhance` 禁用再启用，宿主会重新导入模块（改前接口稳定 502，禁用后路由 405 消失，启用后立即 200 返回改写文本）；Client 半刷新页面即可。
- 验证结果（2026-12-05）：主路由 `POST /api/prompt-enhance/enhance` → `200 {"text":"请写一个函数，并说明其功能、输入参数、返回值及边界条件。"}`；备用路由同样 200；跨源 → `403 {"code":"forbidden"}`；空文本 → `400 {"code":"empty"}`。

### 14.3 第三轮实测：默认两步交互 + 提示词加固

第三轮用户反馈两点：①"还是要问用户是否优化再展开，避免浪费 token"；②模型输出偶尔是在描述"该怎么改"（元指令），而不是给出改好的提示词。

- **默认两步交互**（`client.js`，BUILD `2026-12-05.7`）：点芯片只展开**确认态**——显示原文 + "点'开始优化'才会调用模型改写；取消不会产生消耗"+`[取消] [开始优化]`；只有点「开始优化」才 `started=true`，副作用里才发请求。取消/`Esc`/外点直接关闭，**零 token**。`enhance()` 与状态机其余部分不变，`regenerate`/`retryModel` 直接进入生成态。
- **提示词加固**（`index.js`）：把 system 从"你是提示词编辑器 + 六条要求"改为"改写 <draft> + 输出契约 + 一个示例"（见 §6.2）。旧写法容易被模型理解成"介绍改写方法"，返回"请把……改写为……"的元指令；示例给出输入→输出对照后，模型倾向于直接产出可用提示词。
- **降级判定修正**：`probe()` 不再用 `location.protocol` 预判——只要环境有 `fetch` 就尝试同源路由，失败再降级；`auto` 模式从"探测到模型才调用"改为"总是先发模型请求，失败才标 `degraded`"。这修掉了一个"探测误判 → 只出规则且没有任何提示"的坑。
- **诊断行默认隐藏**：预览面板底部有一行 `debug: ch=… protocol=… fetch=… remote=… host=… trace=…`，只在页面地址带 `#pe-debug`（或 `?pe-debug`、或先把 `window.__PE_DEBUG__` 置为 `true`）时才渲染；平时不占视觉空间，排查通道问题时再打开。
- 实测记录：状态行显示 `模型增强 · 1477 ms`，`trace=enter:auto>model:start>model:ok`，`protocol=dsh-app`、`fetch=function`、`remote=false`、`host=false` —— 说明桌面端页面协议不是 `http:`（旧探测因此在真机上误判为"无模型通道"），同源 `fetch` 依然可用。
- 回归：`test/smoke.mjs` 98 项、`test/host.mjs` 42 项全部通过（含"确认态不发请求"与 system 提示词断言）。

### 14.4 第四轮实测：视觉对齐原生界面

用户反馈"请修改该外观，使其与 dsh 原生风格更贴合"。首版把芯片做成 999px 描边胶囊、浮层用不透明 `bg-overlay` + 硬阴影 `0 8px 24px rgba(0,0,0,.18)`，和原生 composer 控件并列时明显两套语言。改动（`client.js`，BUILD `2026-12-05.8`）：

- 芯片对齐 `InputBar` 的 `.select`：去掉边框、`--dsw-radius-sm`(8px)、`13px/20px` 500、悬停/展开用 `--dsw-alias-interactive-bg-hover`（原来是 `bg-layer-2`）。
- 浮层对齐 `TodoPanel` / `stat-dialog`：`--dsw-specific-menu` 半透明底 + `blur(40px) saturate(150%)`、`--dsw-elevation-stroke-color` + `--dsw-elevation-panel`、`--dsw-radius-lg`(16px)、`gap/padding` 与原生一致、内含 l2 滚动条令牌。
- 按钮对齐 `settings-models`：次按钮 `0.5px border-l3` + 透明底，主按钮 `--dsw-alias-button-primary-fill` → hover `--dsw-alias-button-primary-hover`、文字 `label-primary-foreground`；全部显式 `box-sizing: border-box`（原生无全局重置）。
- 文本块对齐 `action-cards` 的卡片：`0.5px solid var(--dsw-alias-border-l2)` + `--dsw-radius-md` + `bg-layer-1`。
- 去掉 `✨` emoji，改为 14px 单色内联 SVG（`currentColor`），和原生图标同尺寸、同着色方式；焦点环交给 `ui-theme/styles/focus.css` 的全局 `:focus-visible`，组件不再自绘 outline。
- 断言：98 → **103**（新增"图标为 SVG""文案无 emoji""浮层用菜单底色/elevation/radius-lg""未使用品牌色自绘"）。

### 14.5 第五轮实测：面板右上角模型选择器（v1.3）

用户要求「在展开栏右上角添加一个选择模型按钮」（m02322）。落地方式是 Host 半新增一条只读清单路由，Client 半在状态行右侧渲染一个原生风格的下拉选择器。

**接口实测**（端口 6581，禁用→启用插件热重载后）：

```bash
$ curl -s http://127.0.0.1:6581/api/prompt-enhance/models
{"default":{"provider":"deepseek-account","model":"deepseek-flash","reasoningEffort":"high"},
 "models":[{"provider":"deepseek-account","model":"deepseek-flash","name":"DeepSeek-V4.1-Flash"},
           {"provider":"deepseek-account","model":"deepseek-v4-pro","name":"DeepSeek-V4-Pro"}]}

# 选择真正作用到改写调用：
$ curl -s -X POST http://127.0.0.1:6581/api/prompt-enhance/enhance -H 'content-type: application/json' \
    -d '{"text":"帮我改一下这段代码，快一点","locale":"zh","provider":"deepseek-account","model":"deepseek-v4-pro"}'
{"text":"请修改以下代码：指出需要变更的具体位置，给出修改后的完整代码，并说明改动原因。"}

# 不存在的组合不再静默回落：
$ curl -s -X POST http://127.0.0.1:6581/api/prompt-enhance/enhance \
    -d '{"text":"hi","provider":"deepseek","model":"deepseek-v4.1-flash"}'
{"code":"bad_model","message":"unknown model deepseek/deepseek-v4.1-flash"}   # HTTP 400
```

**行为约定**：

- 目录只在**第一次点开选择器**时拉取（不随面板打开就发请求）；拉取失败显示"模型列表不可用"，改写仍按默认模型走。
- 选择只影响下一次请求；**切换模型本身不发起请求、不消耗 token**，并把面板退回确认态（避免"点开始优化后才换模型"的歧义）。
- 选择存 `localStorage`（`prompt-enhance:model`），下次打开沿用；若该模型已从目录消失则自动清除并回落「跟随默认」。
- 请求体不带 `provider/model` 时 Host 半用 `agentDefaultModel.currentSelection()`；带了但校验不过一律 400，绝不静默改模型。
- 回归：`test/host.mjs` **56 项**、`test/smoke.mjs` **119 项**断言通过。

### 14.6 第六轮实测：模型列表卡死 + 外观跟随（v1.4）

用户报「模型加载不出来」，并要求「跟随 dsh 外观设置」。前者是纯 Client 半的状态机缺陷，后者是按原生主题下发通道补一套订阅。

**Bug：选择器永久停在"加载模型列表…"**。真机现象：点开下拉只看到一行加载文案，几秒后仍是同一行，既不报错也不重试。

- 根因（自激依赖）：拉目录的 effect 依赖 `[picker, catalog.kind]`，effect 内部又 `setCatalog({ kind: 'loading' })` → 依赖变化 → React 先执行上一轮清理 `ctrl.abort()` → `fetchModels` 把 AbortError 包成 `EnhanceError('aborted')` → `.catch` 里 `if (err.code === 'aborted') return` 认为是"我们主动取消"，既不置 error 也不置 ready。于是 `catalog.kind` 永远停在 `'loading'`。
- 关键教训：**"取消"要区分来源**——用户关闭面板、切换选择是"有意的取消"；effect 自激导致的重复请求是"意外的取消"，必须让新请求赢，而不是让旧请求的清理把状态卡死。
- 修法：
  1. 依赖改为 `[picker, catalogAttempt]`（`catalogAttempt` 只由显式重试递增），进度状态不再参与依赖；
  2. `catalogLoadedRef` 记录"已成功过一次"，重复打开直接复用，不再发请求；
  3. `.catch` 判 `ctrl.signal.aborted || err.code === 'aborted'`，只有信号真的被我们置为 aborted 才忽略；
  4. 错误态给出「重试」按钮（`reloadCatalog()`），空目录给出 `panel.model.empty` 文案而不是空白列表。
- 验证：`test/smoke.mjs` 119 项（选择器用例覆盖"打开瞬间显示加载中"）、`test/host.mjs` 56 项断言通过；真机打开下拉约 200~400 ms 出列表。

**外观跟随**：见 §5.6.2 的表格与实现要点。落地后：切亮/暗时面板底色、描边、按钮主色随之变化（都是 `--dsw-alias-*`），portal 内滚动条随 `color-scheme` 变化；调「字体大小」时原文/增强块字号跟着正文变化（`var(--dsh-content-font-size)`），面板容器与按钮保持 13px/12px 的控件尺度不变。

**回归结论**：两个问题都属于"状态机/订阅边界"而非 API 能力，因此没有引入新的 Host 接口；`GET /api/prompt-enhance/models` 在修复前后都返回 200，可在排查时先用 §15.1 的 curl 区分"接口坏"还是"界面坏"。

### 14.7 第七轮实测：不遮挡输入框 + 齿轮设置页 + 字号跟随（v1.5）

用户反馈（本轮）：面板浮在输入框上方往下展开会**压住输入框**，且"配色、尺寸、位置"不像原生；同时要求「展开栏左下角加一个小齿轮 → 插件设置页（可挂载到设置栏、含基本外观与详细设置）」「展开栏字号跟随 DSH 设置」。

**位置**：旧实现以芯片为锚、`bottom: 100%` 向上生长，面板一高就覆盖输入卡片。改为以**输入卡片**为锚（`el.closest('[data-composer-card]')`，原生 `InputBar.tsx:458-462` 就在卡片根节点打了这个属性），只在卡片外侧出现：下方空间 ≥ 200px 时放卡片下方 8px，否则翻到上方（`maxHeight = min(480, spaceAbove)`）。这样草稿区在任何时候都完整可见，面板与卡片永不重叠。

**配色**：`--dsw-specific-menu` 是"浮在内容上"的半透明菜单底（深色 `rgba(48,49,54,.64)` + `blur(40px)`），贴 composer 时透出灰底、显得发白。改用原生贴近 composer 的实色 `--dsw-specific-sidebar-fill`（浅 `#f6f7f9` / 深 `#1e1f23`），去 `backdrop-filter`，保留 `--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)` 的 0.5px 发丝描边 + `radius-lg` + `--dsw-elevation-panel` 阴影。

**尺寸**：宽度改为跟随输入卡片（`clamp(280px, 卡片宽, 640px)`）并左对齐；内边距 `10px 12px`；齿轮与动作按钮同一行 `pe-footer`。

**字号跟随**：`--pe-scale = calc(var(--dsh-content-font-size, 15px) / 15)`，所有字号 `calc(Npx * var(--pe-scale))`；设置页可切"跟随界面 / 紧凑(0.88) / 标准(1.0)"。DSH 调字体大小时，面板文字即时跟随（不需要事件订阅，CSS 变量天然联动）。

**齿轮与设置页**：面板底部左侧 26px 齿轮按钮 → 面板内切到 `SettingsView`；同一组件同时注册进 `settings.section`（`id: 'prompt-enhance'`、`order: 30`、`label: () => t('settings.nav')`），设置弹窗左侧多出「提示词增强」一节。设置分两组：基本外观（字号）、详细设置（增强方式 / 请求超时 / 显示调试信息 / 恢复默认）。

**验证**：`test/smoke.mjs` **146 项**断言通过（新增设置存储/归一、设置栏注册、齿轮渲染、`--pe-scale` 样式、9 个分段项等），`test/host.mjs` **56 项**；`vm.Script` 语法检查 `client.js` 通过。

**教训**：测试夹具里 `createElement` 把 children 放在节点 `children` 字段而非 `props.children`，用 `props.children` 传子节点的组件在夹具里会渲染成空——`SettingRow` 因此改为 `control` prop 显式传节点，既符合夹具也更好测。

### 14.8 第八轮实测：语言跟随 + CN/EN 选项卡（v1.6）

用户要求「实现跟随用户语言设置，并新增一个选项卡供用户选择语言，选项仅包含 CN 和 EN」。

**改动**：`settings.language` 三值 `auto|zh|en`（默认 `auto`）；`activeLanguage()`/`detectedLanguage()`/`promptLocale()`；`t()` 改为每次调用读设置（锁定语言即用本地字典，否则问 locale 服务、再按 DSH 语言兜底）；`apply()` 内新增 `ctx.on('locale/change')` 与 `<html lang>` 的 `MutationObserver` 双通道触发重渲染；设置页「基本外观」新增 CN/EN 分段控件，锁定后出现「恢复跟随 DSH 语言」链接；请求体 `locale` 改为 `promptLocale()`，锁定 EN 时 Host 用英文 system prompt。

**验证**：`test/smoke.mjs` **164 项**（新增语言归一、`activeLanguage`/`promptLocale`、锁定 EN 后 `t()` 输出英文、CN/EN 两项、EN 高亮、"恢复跟随"链接与点击后回 `auto`）、`test/host.mjs` **56 项**；`client.js` 语法检查通过。

**实机注意**：DSH 语言设置变化后，`locale/change` 是否派发取决于客户端版本；因此同时观察 `documentElement` 的 `lang`/`data-ds-locale` 属性——即便事件缺失，切语言也会在下一帧刷新文案。

### 14.9 第九轮实测：前缀（命令 / 引用芯片）导致"优化不可用"（v1.7）

用户报「当带有前缀/命令的时候，提示词优化似乎不可用」。

**复现**：输入 `/goal 帮我改一下这段代码` → 芯片变灰不可点；只有 `/goal` 时同样不可点。

**根因**：命令被认领后 `phase` 变成 `'claimed'`（`machine.ts:99-102` 的 `followCommand()`），旧逻辑把"非 `plain`"一律视为忙。实际 `claimed` 是**冻结以外的稳定态**：`frozen(phase)` 只覆盖 `adjudicating/submitting/sending`（`facade.ts` 的 `guardOf`），`insertText` 只做 `draftRev` CAS 校验。也就是说，问题不在编辑器，而在我们自己的门禁写错了。

**修法**（`client.js`，BUILD `2026-12-05.14`）：

1. 新增 `prefixChipEnd(draft, occurrences, claimToken)`：只认"从开头起、彼此仅隔空白"的芯片前缀（命令 `/goal`、引用 `@a.md`，可多个），返回前缀结束位置；正文中间夹芯片返回 0。
2. 新增 `analyzeDraft({ draft, phase, claimToken, occurrences })`，把草稿分成 `plain` / `command` / `blocked(empty|busy|chips)`；`command` 只覆盖"前缀 + 正文"，`blocked('chips')` 覆盖"芯片夹在正文中间"。
3. 新增 `planWrite(snap, body, draftRev)`：前缀形态发 `insertText(body, { start, end, draftRev })`，普通形态发 `setDraft(body)`。
4. 面板快照与写回、撤销、冲突判定全部改为按 `snap.view` 分派；生成时送模型的 `text` 由 `view.body` 提供（不含前缀）。
5. 确认态/生成态渲染 `panel.command.note`，明示"前缀原样保留"。

**验证**：`test/smoke.mjs` **201 项**（较上一轮 +24：`analyzeDraft` 的 plain/command/blocked 三态、单前缀与多前缀芯片、正文中间夹芯片、`planWrite` 的 span 与 `draftRev`、只有前缀 `blocked/empty`、`claimed` 无 `claim` 但可定位芯片时仍可用、确认态提示与原文块含命令）、`test/host.mjs` **56 项**；`client.js` 语法检查通过。

**教训**：

- 判断"能不能写回"要看 `InputActions` 的真实约束（`frozen(phase)` + `draftRev` CAS），不要用 `phase === 'plain'` 这种过窄的条件代替。
- 装饰节点（命令/引用）只能靠区间替换保留，整段 `setDraft` 一定会清掉它们。
- 改动 `EnhancePanel` 内部变量名时注意与设置页的 `view` 冲突（本轮第一次改完直接 `SyntaxError: Identifier 'view' has already been declared`）。

### 14.10 第十/十一轮实测：未改草稿却报"被修改过"、应用不上去（v1.8）

用户报「添加 `/` 前缀后使用优化提示词，即使未修改草稿仍会触发提示，且无法应用修改」。截图里 BUILD 已是 `2026-12-05.15`，说明 v1.8 的第一修没打中要害——真正的主因是**坐标系用错了**。

**根因（两层）**：

1. **写回区间用了 clipboard 坐标**（主因，必然失败）。DSH 的编辑器有三个投影：`detectText` 里每个芯片只占 **1 个字符**（`ATOMIC_CHAR = '\uFFFC'`），`clipboardText`（即 `InputState.draft`）里芯片展开成 `/目标`、`@a.md` 这样的完整文本。我们按 `InputState.draft` 算出 `[start, end)` 就去调 `insertText`，但 `insertText` 的 `TokenSpan` 是 **detect 坐标**：区间不仅整体偏大，`end` 还超过了 `detectLength`，`selectSpan()` 判定越界直接返回 `null` → `$replaceDetectSpanWithText` 返回 `false` → 写回失败。
2. **把 `draftRev` 当"文本变了"的判据**（次因，导致误报）。命令芯片落定、编辑器失焦、IME 提交都会推进 revision 却不改文本；旧代码据此弹"草稿在你确认前被修改过"，并且还拿旧 revision 去发 `insertText` 的 CAS，于是"报冲突"与"写不进去"同时出现。

**影响范围**：只要草稿里有芯片前缀就会中招（`/目标 …`、`/goal …`、开头的 `@文件`），因为芯片展开长度 > 1；纯文本草稿走 `setDraft` 不受影响。表现是面板显示冲突、三个按钮里"仍然应用"也无效（它同样用错坐标系）。

**修法**（`client.js`，BUILD `2026-12-05.16`）：

1. `analyzeDraft()` 在 `command` 形态里同时给出两套坐标：`start/end`（clipboard，用于面板展示与正文比较）与 `detectStart/detectEnd`（detect，用于写回）。
2. 新增 `chipExcess(draft, occurrences, claimToken, prefixEnd)`：按"每个前缀芯片在 detect 里只占 1 个字符"折算出差值（引用芯片用 `occurrences` 的 `length`，命令芯片用 `claimToken.trimEnd().length`），与 DSH 自己的 `detectOffsetOfClipboardOffset()` 等价。
3. `planWrite()` 的 `span` 改用 `detectStart/detectEnd`；撤销时按**当前**草稿重建 view（改写后正文长度变了，不能复用旧区间）。
4. 冲突判定只看正文（`bodyOf` 比较），文本没变时用当前 `draftRev` 重算 span。
5. 文本没变却仍写不进去时，不再谎报"草稿被改过"，而是进入错误态并显示诊断：`panel.error.write`（"写回草稿失败，请重试或重新生成"）+ `write-back rejected: rev=… phase=… kind=…`。

**验证**：`test/smoke.mjs` **201 项**、`test/host.mjs` **56 项**通过。新增断言覆盖：命令前缀 `detectStart=2/detectEnd=11`、引用前缀 `@a.md` 的 detect 区间、多行正文的折算、写回 span 用 detect 坐标且只覆盖正文。

**教训**：

- DSH 的 `TokenSpan` 一律是 **detect 坐标**；任何从 `InputState.draft`/`occurrences` 推出来的偏移都要先折算（芯片 → 1 个字符）。
- `draftRev` 是写回许可的令牌，不是内容版本号；冲突看内容，写回才用 revision。
- 写回失败不要一律归因为"草稿被改过"——把失败原因（revision/phase/形态）显示出来，一次就能定位。

## 15 尚未完成 / 下一步

| 项 | 状态 |
| --- | --- |
| 安装到 `desktop` profile（`link:D:/prompt_enhance`） | ✅ 已完成（`fiberPhase: active`） |
| 模型通道（H：插件 Host 半 + `prepareCall` + 最低思考档 + 翻倍重试） | ✅ 代码完成，`test/host.mjs` 56 项断言通过；**已实测生效**（禁用→启用重载后主/备路由均 200） |
| 重启后实测 `curl -X POST /api/prompt-enhance/enhance` 与界面「默认走模型」 | ✅ `200` 返回模型改写文本；跨源 403、空文本 400 均符合预期 |
| 刷新后目视核对芯片位置、浮层位置、中文文案、模型结果与撤销 | ⏳ 需在 GUI 里确认 |
| 默认两步交互（确认后才调用模型） | ✅ 已实现（BUILD `2026-12-05.7`）；点芯片零请求，点「开始优化」才走模型 |
| 面板右上角模型选择器（v1.3） | ✅ 已实现并实测（BUILD `2026-12-05.9`）：`GET /models` 200、指定 `deepseek-v4-pro` 返回改写、未知组合 400 `bad_model`、切换不发请求 |
| 模型列表"加载不出来"（v1.4） | ✅ 已修（BUILD `2026-12-05.10`）：effect 自激依赖导致请求被自己的清理中止；改为 `catalogAttempt` + `catalogLoadedRef` + 错误态重试，见 §14.6 |
| 跟随 DSH 外观设置（v1.4） | ✅ 已实现：读主题快照 + `theme/change` + `MutationObserver` 兜底；`data-pe-scheme`/`color-scheme` 下发到 portal，正文字号跟 `--dsh-content-font-size`，见 §5.6.2 |
| 刷新后目视核对模型下拉与亮/暗切换 | ⏳ 需在 GUI 里确认（BUILD `2026-12-05.10`） |
| 浮层不遮挡输入框（v1.5） | ✅ 已实现（BUILD `2026-12-05.12`）：改锚输入卡片 `[data-composer-card]`，只在卡片外侧出现（下方优先，空间不足翻上方），见 §14.7 |
| 齿轮 → 插件设置页 + 设置栏挂载（v1.5） | ✅ 已实现：面板内 `SettingsView` + `settings.section`（`id:'prompt-enhance'`、`order:30`），见 §5.7 |
| 展开栏字号跟随 DSH（v1.5） | ✅ 已实现：`--pe-scale = calc(var(--dsh-content-font-size,15px)/15)`，三档 `data-pe-font`，见 §5.6.3 |
| 刷新后目视核对：不遮挡 / 齿轮 / 设置栏 / 字号（v1.5） | ⏳ 需在 GUI 里确认（BUILD `2026-12-05.12`） |
| 语言跟随 DSH + CN/EN 选项卡（v1.6） | ✅ 已实现（BUILD `2026-12-05.13`）：默认 `auto` 跟随 DSH，锁定 CN/EN 后固定，可一键恢复跟随；见 §5.6.4 |
| 刷新后目视核对：切 DSH 语言 / 锁定 EN / 恢复跟随（v1.6） | ⏳ 需在 GUI 里确认（BUILD `2026-12-05.13`） |
| 前缀芯片下可用（`/goal …`、`@a.md …`：只优化正文、前缀保留，v1.7） | ✅ 已实现（BUILD `2026-12-05.14`）：`prefixChipEnd`/`analyzeDraft`/`planWrite` + `insertText` 区间替换，smoke 201 / host 56，见 §5.8、§14.9 |
| 刷新后目视核对：`/goal …` 与 `@文件 …` 芯片可用、应用后前缀仍在（v1.7） | ⏳ 需在 GUI 里确认 |
| 未改草稿却报"被修改过"、无法应用（v1.8） | ✅ 已修（BUILD `2026-12-05.16`）：写回区间改用 detect 坐标（芯片按 1 字符折算）+ 冲突只比正文；smoke 201 / host 56，见 §14.10 |
| 刷新后目视核对：`/目标 …` 草稿打开面板后直接点「应用修改」应成功、命令芯片保留（v1.9） | ⏳ 需在 GUI 里确认 |
| 通道 A（Typert Remote）与通道 B（动态 Cordis） | ⚠️ 只保留设计与骨架，本环境未验证；通道 H 已覆盖"免构建走模型"的需求 |
| 真实浏览器下的窄卡片 `@container` 降级与贴边翻面 | ⚠️ 仅按源码推断，未目视核对 |

入口芯片与面板都已在真机跑通（`模型增强` 状态、`trace=…model:ok`）。端口以当前 GUI 地址为准（实例重启会换端口），§15.1 的命令把 `8460` 换成实际端口即可。

### 15.1 自检清单

```bash
# 端口以当前 GUI 地址为准（本例 6581）
# 1) 主路由（应 200 + {"text":"..."}；文本 401 unauthorized 说明仍被网关接管 → 试备用路由）
curl -s -i -X POST http://127.0.0.1:6581/api/prompt-enhance/enhance \
  -H 'content-type: application/json' -d '{"text":"帮我写个函数，快一点"}'
# 2) 备用路由（应 200）
curl -s -i -X POST http://127.0.0.1:6581/x-prompt-enhance/enhance \
  -H 'content-type: application/json' -d '{"text":"帮我写个函数，快一点"}'
# 3) 模型清单（应 200 + {"default":…,"models":[…]}）
curl -s http://127.0.0.1:6581/api/prompt-enhance/models
# 4) 指定模型改写（应 200；换成本机目录里真实存在的 provider/model）
curl -s -X POST http://127.0.0.1:6581/api/prompt-enhance/enhance \
  -H 'content-type: application/json' -d '{"text":"帮我写个函数","provider":"deepseek-account","model":"deepseek-v4-pro"}'
# 5) 跨源应被拒（应 403）
curl -s -i -X POST http://127.0.0.1:6581/api/prompt-enhance/enhance \
  -H 'origin: https://evil.example' -H 'content-type: application/json' -d '{"text":"hi"}'
```

