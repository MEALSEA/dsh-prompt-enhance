# 兼容范围（Support matrix）

> 版本：1.1.2 起适用。所有结论都来自实测或宿主源码，不按"应该能行"推断。

## 一、支持的 DSH 版本

| 项 | 结论 |
| --- | --- |
| `engines.dsh` | **`>=0.2.2-rc.5`** |
| 实测基线 | DSH Desktop **0.2.2-rc.5**（`D:\dsh\resources\app.asar\package.json` 与内置 `dsh/package.json` 均为 `0.2.2-rc.5`） |
| 判定方式 | 宿主用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 校验 `engines.dsh`（`@deepseek-ai/dsh-app-boot`），不满足时安装与激活都会被拦下 |
| 已验证满足 | `0.2.2-rc.5`、`0.2.2`、`0.2.3`、`0.2.4`、`0.3.0` |
| 已验证不满足 | `0.2.2-rc.4` 及更早 |
| 为什么不写 `>=0.2.3` | 0.2.2-rc.5 **已经提供** `connection.requestRejection`（本机实时 Inspect 与 401/403 实测均确认），旧声明会把可用环境误挡在门外 |

低于基线的宿主：`engines.dsh` 会阻止安装；绕过版本检查强行加载时，Host 半会回退到"仅 Origin 检查"，属于**不受支持**的降级路径，安全性也弱于基线。

## 二、Host 侧服务依赖

| 服务 | 必需性 | 缺失时的行为 |
| --- | --- | --- |
| `webServer` | **硬依赖**（`inject: ['webServer']`） | 插件停在 pending，不注册任何路由；界面降级为纯规则结果 |
| `connection` | 准入依赖 | 有 `requestRejection` 时走宿主准入（401/403）；没有时回退本地 Origin 检查（基线版本保证存在） |
| `llm` + `agentDefaultModel` | 模型通道 | 任一缺失 → 自动降级为规则结果，面板底部标注原因，可重试 |
| `sessions` / `sessionPersistence` | 工作区感知（定位当前会话工作区） | 无法解析工作区 → `context.skipped = "no-session"`，仍完成改写 |
| `workspaceFiles` | 工作区感知（只读检索/读取） | 无匹配 → `files = []`，不报错 |
| `commands` | `/` 命令语义 | 取不到注册表时用内置兜底文案（`command.source = "fallback"`） |
| `agents` / `fs` / `sandboxPolicy` | 只读围栏与命令作用域 | 围栏拿不到时跳过感知，不做不受控读取 |

所有可选服务都用 `ctx.get(name)` 取，取不到就降级，不会让 `apply()` 抛错。

## 三、Client 侧依赖

| 项 | 结论 |
| --- | --- |
| 平台 | `dsh.client.platform = "web"` |
| React | 通过 `require('react')` 取得，无 JSX 构建步骤 |
| 槽位 | `conversation.input.left`（工具行入口）、`settings.section`（设置栏「提示词增强」） |
| 桌面端 | `dsh-app://` 文档由 Electron 主进程代理到 Host，代理会带上宿主签发的登录 cookie 并移除 `Origin` → 准入可通过（主进程 `forwardWebRequest` 实测源码） |
| 浏览器端 | 同源 `fetch` + `credentials: 'same-origin'`；跨源页面被 `requestRejection` 拒绝 |

## 四、运行环境

| 项 | 要求 |
| --- | --- |
| Node.js（仅测试） | ≥ 18（ESM + 内置测试脚本，无第三方依赖） |
| 包格式 | ESM，`private: true`，通过 `dsh.bundle.patch` 以本地/Release tarball 安装 |
| 安装方式 | `dsh plugin add <tarball>` 或 `dsh plugin add @mealsea/dsh-prompt-enhance@<version>`；Host 半改动需禁用→启用插件重载 |

## 五、实测记录（0.2.2-rc.5）

- 未带凭据 `POST /api/prompt-enhance/enhance` → `401 unauthorized`；跨源 `Origin: https://evil.example` → `403 untrusted origin`。
- 桌面端同源调用（带宿主 cookie）→ `200`，返回 `{ text, notes, ... }`。
- 工作区感知开启、`maxTokens=800` → 读取 `client.js` 第 1–71 行 / 789 token / 22 个符号，`truncated=true`。
- 设置栏条目在 `settings.section` 渲染，`id=prompt-enhance`、`order=30`。
