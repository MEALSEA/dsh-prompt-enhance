# 发布前检查报告（1.0.0 / staged npm）

- 检查时间：2026-12-05 23:5x（Asia/Shanghai）
- 检查人：DSH agent（只读检查；未执行任何不可逆操作）
- 当前结论：**本地制品可发布；npm 未发布成功（staging 记录已消失）；catalog PR 除"仓库年龄"外全部通过。**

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
| C1 | staging 记录 | ❌ 消失 | `npm stage list` → `No staged packages found.`；`npm stage view 396ef527-…` 与 `download` 均 `E404`（staged version not found） |
| C2 | registry 可见性 | ❌ 未发布 | `npm view @mealsea/dsh-prompt-enhance version` → `E404` |
| D1 | Release 资产可下载 | ✅ | `curl -I -L` → `http=200`（重定向到 release-assets.githubusercontent.com） |
| E1 | PR 结构 | ✅ | diff 仅 7 行新增条目文件 |
| E2 | PR 可合并 | ✅ | `mergeable=MERGEABLE`，`check` 作业 `SUCCESS` |
| E3 | Submission gate | ⚠️ 非我方问题 | check-run summary：`repository is 0.1 days old (needs 1) — … should clear in about 22h`（该 run 的 headBranch 为 `main`，仓库级门禁，其他 PR 同时段同样失败） |
| F1 | README 发布说明 | ❌ 过时 | `README.md:55/:142`、`README.en.md:138/:140` 仍写"发布需要带 2FA 绕过的 token / 当前未发布" |
| F2 | RELEASE.md 阶段 1 | ❌ 缺步骤 | 只写了 `publish`/`--otp`，未写 `npm stage publish` + `npm stage approve`，也未写"staged 记录会消失/需尽快 approve" |
| F3 | CHANGELOG | ⚠️ 缺一条 | 无 "Published to npm"（尚未发布，可等完成后补） |

## 四、发现的问题（按优先级）

1. **P0 — staging 记录消失且制品已过期。** 15:46:37 暂存成功（id `396ef527-93b6-4b6d-99c2-6782961943af`，status `validating`），约 5 分钟后 `list/view/download` 全部 404。期间我执行过一次 `npm stage approve`（返回 `EOTP` 并给出浏览器认证链接），无法确认是否与消失相关。**处理**：用当前 HEAD 重新 `stage publish`，随即完成 approve，不再留窗口；同时把制品 sha256 固化进 `docs/RELEASE.md`。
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
curl -sI -L -o /dev/null -w '%{http_code}\n' https://github.com/MEALSEA/prompt-enhance/releases/download/v1.0.0/prompt-enhance-1.0.0.tgz
gh pr view 21280 --repo awesome-dsh-plugin/awesome-dsh-plugin --json state,mergeable,statusCheckRollup
```

- 待你审批的修复（本次未执行）：①重新 staged publish 并 approve；②发布成功后同步 F1/F2/F3 的文档；③在 RELEASE.md 固化新制品 sha256。
