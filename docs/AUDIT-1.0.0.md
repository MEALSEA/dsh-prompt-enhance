# 发布前检查报告（1.0.0 / staged npm）

- 检查时间：2026-12-05 23:5x（Asia/Shanghai）；**24:0x 复核更新**
- 检查人：DSH agent（只读检查；未执行任何不可逆操作）
- 当前结论：**npm `1.0.0` 已发布并通过 integrity 校验；本地制品可发布；catalog PR 仅剩"仓库年龄"门禁（约 22h 自动转绿）。**

> 复核更正：本文初稿判定"staging 记录消失、发布未完成"有误。实际上 `1.0.0` 于 **15:51:18** 被 approve 并发布，stage 记录随即被消费（`npm stage list` 变空、`stage view` 404 都属正常）。`npm view` 当时返回 404 是因为查询发生在发布前；现在 registry 返回 200、`dist-tags.latest=1.0.0`。

---

## 一、检查对象

| # | 对象 | 为什么查 |
| --- | --- | --- |
| A | 本地仓库与源码 | 版本、提交、tag 与 HEAD 是否一致；运行时文件是否被后续提交改动 |
| B | 构建制品（`.pkg/` + `dist/*.tgz`） | 真正会被上传的字节：清单、patch 名、文件清单、密钥 |
| C | npm 侧状态（staging / registry） | 暂存记录是否存在、能否 approve、registry 上是否可见 |
| D | GitHub Release 资产 | 文档与 catalog 指向的 tarball 是否可下载 |
| E | Catalog 提交（PR #21280） | 条目字段、CI 结论、失败原因归属 |
| F | 文档一致性 | README / README.en / docs/RELEASE.md / CHANGELOG 是否与当前事实相符 |

## 二、检查标准（通过条件）

- **A**：`git status` 干净；`HEAD == origin/main`；tag `v1.0.0` 可解析；`v1.0.0..HEAD` 不含 `client.js`/`index.js`/`cordis.patch.yml`/`locale/**`/`package.json`（运行时无变化）；`test/host.mjs` 56 项、`test/smoke.mjs` 201 项通过。
- **B**：`node scripts/publish.mjs check` 退出码 0；staged `name=@mealsea/dsh-prompt-enhance`、`version=1.0.0`、无 `private`、`publishConfig.access=public`；`cordis.patch.yml` 的 `name` 为公共包名；必需文件齐全；密钥/本机路径扫描零命中。
- **C**：`npm stage list` 至少 1 条；`npm stage view <id>` 可读且状态可推进；`npm view @mealsea/dsh-prompt-enhance version` 返回 1.0.0（发布后）。
- **D**：`curl -I -L` 对 release tarball 返回 2xx。
- **E**：PR diff 仅新增 `data/plugins/MEALSEA__prompt-enhance.yml`；`check` 作业 pass；`Submission gate` 的失败若与条目本身无关则允许等待。
- **F**：文档描述与 A–E 的实测事实一致（机制、版本、端口/路径、是否已发布）。

## 三、检查结果

| # | 对象 | 结果 | 证据 |
| --- | --- | --- | --- |
| A1 | 工作区干净 | ✅ | `git status --porcelain` 无输出 |
| A2 | HEAD 与远端一致 | ✅ | `HEAD=e268f62 origin/main=e268f62` |
| A3 | tag 存在 | ✅（但落后） | `v1.0.0 -> 172d37c`，HEAD 为 `e268f62`；`v1.0.0..HEAD` 仅改动 `.gitignore/README*/docs/RELEASE.md/scripts/publish.mjs`，**运行时文件无改动** |
| A4 | 测试 | ✅ | host 56 项、smoke 201 项通过 |
| B1 | 预检脚本 | ✅ | `check passed: manifest, patch name, files, exports and secret scan` |
| B2 | 制品规模 | ⚠️ 已变化 | 首次（staged 那次）`15 files / 114807 B / sha256 95b9a635…`；加入 `docs/RELEASE.md` 后 `16 files / 117113 B / sha256 770c5fe9…`；再加入本报告后 `17 files / 120129 B / sha256 740df07f…`——**每改一次 `docs/`，制品 hash 就变，staged 的内容随即过期** |
| C1 | staging 记录 | ✅ 已消费 | 15:46:37 stage（id `396ef527-…`）→ 15:51:18 approve 发布；之后 `npm stage list` 为空、`stage view` 404 均属正常 |
| C2 | registry 可见性 | ✅ 已发布 | 直接查 registry：`http=200`，`name=@mealsea/dsh-prompt-enhance`，`dist-tags={"latest":"1.0.0"}`，`versions=0.0.0-stage,1.0.0`，`modified=15:51:19`；`publish.mjs verify` 通过（下载 tarball、sha512 与 `dist.integrity` 一致、解包后 `cordis.patch.yml` 名为公共包名） |
| D1 | Release 资产可下载 | ✅ | `curl -I -L` → `http=200`（重定向到 release-assets.githubusercontent.com） |
| E1 | PR 结构 | ✅ | diff 仅 7 行新增条目文件 |
| E2 | PR 可合并 | ✅ | `mergeable=MERGEABLE`，`check` 作业 `SUCCESS` |
| E3 | Submission gate | ⚠️ 非我方问题 | check-run summary：`repository is 0.1 days old (needs 1) — … should clear in about 22h`（该 run 的 headBranch 为 `main`，仓库级门禁，其他 PR 同时段同样失败） |
| F1 | README 发布说明 | ✅ 已修正 | 两份 README 安装段新增 `dsh plugin add @mealsea/dsh-prompt-enhance@1.0.0`，并删除"未发布/需 bypass token"的旧描述 |
| F2 | RELEASE.md 阶段 1 | ✅ 已修正 | 顶部补"已发布"状态与制品 hash；阶段 1 改为 `npm stage publish` + `npm stage approve` + `verify` 流程与"尽快 approve"注意 |
| F3 | CHANGELOG | ✅ 已补 | `1.0.0` 新增「发布」小节：npm 包名、staged 发布、GitHub Release 资产 |

## 四、发现的问题（按优先级）

1. **P0 — 已解决：staging → approve 已闭环。** 15:46:37 暂存成功（id `396ef527-93b6-4b6d-99c2-6782961943af`，status `validating`），15:51:18 由 approve 发布为 `1.0.0`；npm 在 staged publishing 期间会创建一个 `0.0.0-stage` 占位版本（描述为 "Temporary package placeholder for staged publishing"），不要对外引用。**教训**：stage 与 approve 之间不要改 `docs/`，否则制品 hash 变化导致暂存内容过期（见 B2）。
2. **P1 — 文档与事实不符。** 已确定可行的路径是「staged publish（无需 2FA 绕过）+ approve（需要 2FA）」，README/RELEASE 仍按"直发需要 bypass token"叙述。**处理**：发布成功后一次性改 README.md、README.en.md、docs/RELEASE.md、CHANGELOG。
3. **P2 — tag 落后 HEAD。** 不影响 npm 制品内容（运行时零差异），但 Release 资产与 HEAD 文档不同源。**处理**：不移动已发布 tag；在 Release 说明里注明制品基于 `172d37c`。
4. **P2 — `docs/` 进入 npm 包导致制品漂移。** 每次改文档 hash 都变（本轮已发生两次），staged 版本随之失效。**处理**：发布窗口内冻结 `docs/`；或从 `publish.mjs` 的拷贝清单中去掉 `docs/`（包内仍保留 `docs/DETAIL.md` 供插件详情页，见 `meta.detail`），发布后再补文档。
5. **P3 — catalog 门禁。** 仅"仓库年龄 0.1 天"，约 22 小时后自动转绿，无需重开 PR。

## 五、交付物

- 本报告：`docs/AUDIT-1.0.0.md`（对象 / 标准 / 结果 / 问题 / 建议）。
- 可复跑证据命令：

```bash
git status --porcelain && git rev-parse --short HEAD origin/main
git diff --name-only v1.0.0..HEAD -- client.js index.js cordis.patch.yml locale package.json
node test/host.mjs && node test/smoke.mjs
node scripts/publish.mjs check
npm stage list && npm stage view <stage-id>
npm view @mealsea/dsh-prompt-enhance version dist.tarball dist.integrity
curl -sI -L -o /dev/null -w '%{http_code}\n' https://github.com/MEALSEA/dsh-prompt-enhance/releases/download/v1.0.0/prompt-enhance-1.0.0.tgz
gh pr view 21280 --repo awesome-dsh-plugin/awesome-dsh-plugin --json state,mergeable,statusCheckRollup
```

- 已完成的修复：①npm `1.0.0` 已发布并校验通过；②README / README.en / CHANGELOG / RELEASE.md 已按"staged publishing + 已发布"同步；③`docs/RELEASE.md` 顶部已固化制品 sha256/shasum 与 stage id。
- 仍待处理：①catalog `Submission gate` 等仓库满 1 天（约 22h，自动转绿）；②若希望 npm 制品包含最新 `docs/`，需发 `1.0.1`（本次未发）。
