# 提示词增强 · dsh-prompt-enhance

**中文** · [English](./README.en.md)

[![CI](https://github.com/MEALSEA/dsh-prompt-enhance/actions/workflows/ci.yml/badge.svg)](https://github.com/MEALSEA/dsh-prompt-enhance/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@mealsea/dsh-prompt-enhance)](https://www.npmjs.com/package/@mealsea/dsh-prompt-enhance)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![release](https://img.shields.io/github/v/release/MEALSEA/dsh-prompt-enhance)](https://github.com/MEALSEA/dsh-prompt-enhance/releases)

> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的输入框加一枚「优化提示词」芯片：点一下把草稿改得更清楚、更可执行，**先预览、确认后才写回**，可撤销。

纯 JavaScript、单文件客户端、无构建步骤、无第三方运行时依赖。

```
输入框工具行：  [+] [权限] [✨ 优化提示词]                    [模型 ▾] [↑]
                                  │ 点击（不调用模型）
                                  ▼
        ┌────────────────────────────────────────────┐
        │ ✨ 提示词增强   尚未调用模型                 │
        │ 原文                                        │
        │ 帮我看看这段报错                             │
        │ 点"开始优化"才会调用模型改写；取消不会产生消耗。│
        │                            [取消] [开始优化] │
        └────────────────────────────────────────────┘
```

## 效果

输入框工具行的入口，点开后先确认、再调用模型：

![输入框入口](docs/images/chip.png)

优化面板：语义 diff 标出增删，下方是只读工作区上下文的清单（读了哪个文件、多少行、多少 token、为什么跳过）。

![优化提示词面板](docs/images/enhance-panel.png)

插件设置页：展开栏左下角齿轮进入，同时挂载在 DSH 设置栏。

![插件设置页](docs/images/settings.png)

## 特性

| | |
| --- | --- |
| **两步确认，不白烧 token** | 点芯片只展开「确认态」（原文 + `[取消] [开始优化]`）；点「开始优化」才真正请求模型。取消 / `Esc` / 点面板外都零消耗。 |
| **默认走 LLM** | Host 半注册同源路由，用当前默认模型（`agentDefaultModel`）改写；模型不可用时自动降级为本地规则结果，并在面板标明原因。 |
| **可选模型** | 面板右上角列出可用模型，首项「跟随默认」；切换只影响下一次请求，不触发请求。选择记在 `localStorage`，模型消失时自动回落。 |
| **工作区感知（只读，可关闭）** | 设置里打开「读取工作区上下文」后，Host 半按草稿里的路径/关键词，在**当前会话工作区**内搜索并读取相关文本片段，只用于这一次改写；默认关闭，关闭时对文件系统零调用。 |
| **审计清单** | 结果下方列出实际读取的文件、每个文件的行数与 tokens、总量、工作区根、截断与跳过原因；读取了什么、跳过了什么都能核对。 |
| **/ 命令语义** | 草稿以 `/goal`、`/plan` 等命令开头时，Host 半读取命令注册表里的描述并注入 system 提示词；取不到注册表时 `command.source='fallback'`，描述用通用文案，本地兜底表只用于向 system 注入命令语义；命令前缀仍原样保留。 |
| **语义级 diff** | 「增强后」按 token 级 LCS 标出新增/删除（输出时压缩空白、中文按字切分、超长文本自动降级为行级），并配「新增 / 删除 / 未变」图例。 |
| **悬浮位置提示** | 增强结果里出现的、来自工作区文件的函数/类/变量名会加下划线；鼠标悬浮显示 `≈ 文件:行（附近 ±3 行）`，方便回到源码核对。 |
| **前缀也能用** | 草稿以 `/goal …`、`/plan …` 或开头的 `@文件` 引用芯片开头时，只把前缀后的正文送去改写，写回也只替换正文，命令与引用原样保留。 |
| **不遮挡输入** | 面板浮在输入卡片**外侧**（下方优先，空间不足翻到上方），不会压住正在输入的草稿。 |
| **跟随外观** | 亮/暗、正文字号、控件尺寸跟随 DSH 外观设置；浮层 portal 到 `body` 时同步 `color-scheme`。 |
| **语言跟随 / CN·EN** | 默认跟随 DSH 语言；设置页可锁定 CN 或 EN，锁定后模型也用对应语言的 system prompt。 |
| **设置页** | 面板左下角齿轮进入插件设置页；同一页也挂载在 DSH「设置」栏（`settings.section`）。 |
| **写回安全** | 冲突判定只比较正文；写回用 detect 坐标（芯片按 1 个字符折算）+ 当前 revision 做 CAS；失败时显示原因而不是谎报冲突。写入后 5 秒内可撤销。 |

## 环境要求

- DeepSeek Harness ≥ 0.2.2-rc.5（Desktop 或 Web），插件系统可用；Host 半依赖 `webServer` 与 `connection` 服务（能力矩阵见 [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)）。
- 运行测试需要 Node.js 18+（使用 ESM 与内置测试脚本，不依赖第三方包）。

## 安装

1. **npm（推荐）**：`dsh plugin add @mealsea/dsh-prompt-enhance@1.1.0`（包页：<https://www.npmjs.com/package/@mealsea/dsh-prompt-enhance>）。
   - 同一制品也发布在 [GitHub Packages](https://github.com/MEALSEA/dsh-prompt-enhance/pkgs/npm/dsh-prompt-enhance)（需 GitHub token 才能安装，日常用 npmjs 即可）。
2. 预构建包：从 [Release](https://github.com/MEALSEA/dsh-prompt-enhance/releases/latest) 下载 `prompt-enhance-*.tgz`，`dsh plugin add ./prompt-enhance-*.tgz` 安装；或解压后用 `install_bundle` 指向解压目录。
3. 或把本仓库放到本机任意目录（下文记作 `<repo>`）走本地 bundle 安装。
4. 在 DSH 的 Plugin Manager 里安装这个 bundle：`install_bundle`，target 传 **`<repo>` 的绝对路径**（需要审批，影响整个 profile）。
   - 也可以从 [Releases](https://github.com/MEALSEA/dsh-prompt-enhance/releases) 下载发布包（`prompt-enhance-*.tgz` / 源码压缩包），解压后把解压目录的绝对路径传给 `install_bundle`。
   - 也可以手动在 profile 的 bundle 依赖里指向该目录，但官方推荐用 Plugin Manager，避免手改 profile。
5. 装好后刷新页面即可看到工具行里的「优化提示词」芯片。
6. 之后若只改了 `index.js`（Host 半），在 Plugin Manager 里把 `include:prompt-enhance` 禁用再启用即可重新装载，无需重启 DSH。

> 说明：仓库 `package.json` 是 `@local/prompt-enhance`（供本地路径安装）；npm 制品由 `node scripts/publish.mjs` 构建，发布时会把 `cordis.patch.yml` 里的包名改写为 `@mealsea/dsh-prompt-enhance`。npm 上最新版本为 `1.1.0`（2026-12-06 发布，`sha512` 见 `docs/RELEASE.md`）。

## 使用

1. 在输入框里写草稿（可以带 `/goal` 前缀或 `@文件` 引用）。
2. 点工具行的「✨ 优化提示词」→ 面板显示原文，**此时还没有调用模型**。
3. 点「开始优化」→ 面板显示「原文 / 增强后」与改动说明；可切换右上角模型后重试。
4. 点「应用修改」写回草稿；5 秒内可撤销。

## 设置

面板左下角齿轮 → 插件设置页（同一页也在 DSH「设置」→「提示词增强」）：

- **基本外观**：字号（跟随界面 / 紧凑 / 标准）、语言（CN / EN，可恢复跟随 DSH）。
- **详细设置**：增强方式（自动 / 仅模型 / 仅规则）、请求超时（10 / 20 / 30 秒）、显示调试信息、恢复默认。
- **工作区上下文**（默认关闭）：打开后才会读取当前会话工作区的文件。三个参数只在开启时显示：最多文件数 **3 / 5 / 8**（默认 **5**）、每文件行数 **40 / 80 / 160**（默认 **80**）、总 token 上限 **400 / 800 / 1200**（默认 **800**）。Host 侧另有硬上限（文件 8、行 160、tokens 1200），超出会被夹取。该能力**只读**：不写入、不改动工作区里的任何文件。整页超出总预算时按完整行前缀裁剪到预算内（至少 8 行），裁到 8 行仍放不下才跳过该文件并继续下一个候选，结果以 `truncated` 标注。

设置存储于 `localStorage` 的 `prompt-enhance:settings`，模型选择存于 `prompt-enhance:model`。

## 工作原理

```
Client（client.js）                      Host（index.js）
  conversation.input.left 槽位
  芯片 / 浮层 / 设置页        ── POST /api/prompt-enhance/enhance ──▶  校验、超时、取消
                                                                    ctx.llm.stream(...)
  规则引擎（降级通道）        ◀── { text } ────────────────────────  清洗输出
```

- **Client 半**只依赖 slot 服务与 `InputActions`（`insertText` / `setDraft`），拿不到模型能力；
- **Host 半**用 `ctx.webServer.register` 暴露同源路由（主 `/api/prompt-enhance/enhance`，备用 `/x-prompt-enhance/enhance` 以绕开网关前缀路由）；请求先经 `connection.requestRejection` 做宿主准入（Host/Origin 围栏 + 浏览器登录态，未通过返回 401/403），再在内部调 `ctx.llm.stream`；
- Client 端探测顺序：Remote → `host.call` → 同源 HTTP → 本地规则；任一失败自动降级并标注。
- 打开工作区感知后，Host 半在调用模型前用 `workspaceFiles` / `fs` **只读**采集上下文（工作区双重围栏、独立 2.5 秒超时、三层预算）；整页超预算时按完整行前缀裁剪（最小 8 行），裁不下才跳过并继续下一个候选。任何读取失败只写入审计字段，不影响本次改写的结果与 HTTP 状态。
- 感知关闭时，Host 响应里**不出现** `context` 字段（而不是 `context.enabled=false`）；客户端以 `context === undefined` 判定「未启用感知」。开启开关但没匹配到文件时，才返回 `context.enabled=false` 的审计对象。

更细的设计、逐轮实测记录与代码片段见 [开发文档](docs/prompt-enhance-plugin-dev.md)；安装细节与边界见 [docs/DETAIL.md](docs/DETAIL.md)。

## 目录结构

```
package.json            # bundle 元数据（dsh.bundle.patch / dsh.client）
cordis.patch.yml        # 插件插入补丁
index.js                # Host 半：同源路由 + ctx.llm.stream
client.js               # Client 半：芯片 + 浮层 + 引擎（模型/HTTP/规则）
locale/{zh,en}.json     # 插件列表展示信息
icon.svg                # 图标
docs/                   # 开发文档与详情
test/host.mjs           # Host 半单测（伪造 ctx/req/res）
test/smoke.mjs          # 无浏览器冒烟测试
```

## 开发与测试

```bash
# 全部通过才提交
node test/host.mjs      # Host 半：路由、鉴权、限长、超时、取消、模型目录/选择
node test/smoke.mjs     # Client 半：包元数据、槽位注册、渲染、定位、引擎、设置
```

当前断言数：`host` 140 项、`smoke` 271 项。测试不接触真实浏览器与网络。CI 在 Node 20 / 22 / 24 上跑同样两条命令（[工作流](.github/workflows/ci.yml)）。

## 已知边界

- 面板浮层用 `portal` 渲染到 `body`，因此不会随输入卡片一起被裁剪；代价是定位需自己计算（见开发文档 §5.2）。
- 引用芯片夹在正文中间时不支持改写（只支持开头的连续前缀），按钮会说明原因。
- 工作区感知只覆盖当前会话工作区内的文本文件：按草稿里的路径与关键词匹配（最多 6 条提示），越界、二进制、超大或被排除目录（`node_modules`、`dist` 等）的文件会被跳过并计入审计清单；感知读取失败只降级为「无上下文」，不会中断改写。
- 命令描述以命令注册表为准；注册表不可用时 `command.source='fallback'` 且描述为通用文案「命令说明不可用」，本地兜底表只用于向 system 注入命令语义，不在面板展示。
- 模型通道要求 DSH 已配置默认模型；没有可用模型时只出规则结果并标注「本地规则增强」。
- 插件设置页无法代替 DSH 自带的设置弹窗（官方没有公开的打开接口），只能通过齿轮或设置栏进入。

## 隐私

- 插件本身不收集、不上报任何数据，没有遥测。
- 改写请求只发往 DSH Host 的同源路由，由 DSH 用你配置的模型服务完成；草稿内容不会离开 DSH 的既有链路。
- 两条路由都先过 `connection.requestRejection`：跨源页面与未登录调用被拒（401/403），DNS rebinding 与跨站调用由宿主围栏统一拦截；需要 DSH ≥ 0.2.2-rc.5（`engines.dsh`，该版本起提供 `connection.requestRejection`）。
- **会随请求发送给模型的内容**：草稿正文；工作区感知开启且匹配到文件时，追加**匹配到的文件片段与其相对路径**（例如 `src/app.js` 的第 12–91 行），以及命令名（如 `goal`）和命令语义描述。不会发送整个工作区，也不会发送未匹配的文件。
- **工作区感知默认关闭**：关闭时不读取任何文件，对文件系统零调用。打开后也只做只读访问（`fs.resolve` / `fs.contains` + `workspaceFiles.read/search`），不写入、不修改、不删除工作区里的任何文件。
- 设置与模型选择只存在本机 `localStorage`。

## 发布新版本（维护者）

1. 修改 `package.json` 的 `version`，在 `CHANGELOG.md` 顶部加一节。
2. 本地跑 `node test/host.mjs` 与 `node test/smoke.mjs`，并确认 CI 绿。
3. 提交后打标签：`git tag -a v<version> -m "v<version>"` → `git push origin v<version>`。
4. 打发布包（与 Release 资产一致）：

   ```bash
   rm -rf .stage dist && mkdir -p .stage/package dist
   # 把 package.json 的 files 里声明的文件复制进 .stage/package
   tar -czf dist/prompt-enhance-<version>.tgz -C .stage package
   git archive --format=zip --prefix=prompt-enhance-<version>/ -o dist/prompt-enhance-<version>.zip HEAD
   ```

5. 发布 GitHub Release：`gh release create v<version> dist/prompt-enhance-<version>.tgz dist/prompt-enhance-<version>.zip --notes-file <说明>`。
6. 发布 npm（staged publishing：上传不需要 2FA 绕过，approve 时需要 2FA）：

   ```bash
   node scripts/publish.mjs check          # 预检：清单、patch 包名、文件、密钥
   npm stage publish .pkg --access public --tag latest
   npm stage approve <stage-id>            # 需要 OTP 或 npm 打印的浏览器链接
   node scripts/publish.mjs verify         # registry 元数据 + tarball integrity
   ```

   暂存版本有有效期，stage 之后要尽快 approve。

> 仓库清单保持 `@local/prompt-enhance` + `private: true`（供本地路径安装）；`node scripts/publish.mjs` 会生成 npm 包 `@mealsea/dsh-prompt-enhance` 并把 bundle patch 改名为该公共包名。npm 上最新版本为 `1.1.0`（2026-12-06，新增只读工作区感知、`/` 命令语义、语义 diff 与悬浮位置）。`.tgz` 用 `package/` 前缀打包，可直接 `npm i ./prompt-enhance-<version>.tgz` 或解压后交给 `install_bundle`。

## 版本记录

见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

[MIT License](LICENSE) © 2026 MEALSEA。第三方图标与商标说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本项目是非官方扩展，与 DeepSeek 无隶属关系。
