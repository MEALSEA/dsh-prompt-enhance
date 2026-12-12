# 分阶段发布手册（npm + GitHub + Catalog）

**当前状态（2026-12-12 更新）：`1.1.2` 已批准发布（staged id `aab464c7-5453-4fc0-9881-cdf35846a648`），`dist-tags.latest=1.1.2`；GitHub Release `v1.1.2` 已创建；Catalog 跟进 PR `#22596` 的 `tarball` 指向 v1.1.2，等维护者合并。**

- npm：`@mealsea/dsh-prompt-enhance`。
  - `1.1.2`：兼容范围修正——`engines.dsh` 由 `>=0.2.3` 放宽为 `>=0.2.2-rc.5`（该版本已提供 `connection.requestRejection`，实测未带凭据 401、跨源 403）；新增 `docs/COMPATIBILITY.md`（版本范围 / 服务依赖 / 降级行为 / 实测记录）。25 files / 386,436 B / `sha256=2804249f7a4d0909e6a24489dbed4bdd6c9c5d5f8823f121788dba4a1c55c9a7`（commit `4958db2`）；GitHub Release `v1.1.2` 已创建（资产同源）；已于 2026-12-12 审批发布（unpacked 788,072 B）：`shasum=e8f88babdb390941d6e63305083d2fd06270828c`、`integrity=sha512-VEJueyvpfn7zkii2+v96HeBQe/2MopM7lkEi7W+5EQ43/SH6CMalXZV5Vz6I/nd9RHq+Wtl1YjsEWClFKnL98w==`，`node scripts/publish.mjs verify 1.1.2` 通过。
  - `1.1.1`：安全修复——两条 HTTP 路由改为先走宿主准入 `connection.requestRejection`（Host/Origin 围栏 + 浏览器登录态，未通过 401/403；无该服务时回退本地 Origin 检查），`engines.dsh` 限定 `>=0.2.3`（1.1.2 起改为 `>=0.2.2-rc.5`）：24 files / 383,411 B / `sha256=f6f1a3bb5f3d05b0964739af92b5d9c4ba2a8bfa3a20512c0279b21050e58652`（commit `e16535f`）；已于 2026-12-12 审批发布（unpacked 782,479 B）：`shasum=a3804e1ab84d9e834042e579477df86dc8d4e23f`、`integrity=sha512-zU+5wPgoelAjwznRPIkIRlgmNNQpxq7Vs61WbFHe0TttBZgLYqXT2ZQPT9jzuHCOc2EPNy53A9XIA2U9WhUOxg==`，`node scripts/publish.mjs verify 1.1.1` 通过；GitHub Release `v1.1.1` 资产同源。Catalog 跟进 PR：`awesome-dsh-plugin/awesome-dsh-plugin#22596`（移除「HTTP 路由未做权限校验」提示、`tarball` 指向最新版）。
  - `1.1.0`：staged id `d34447a5-7e88-4a0d-a01d-58e53e2886a6`（2026-12-06 15:49 创建）、2026-12-06 16:02 前后审批发布；23 files / 382,346 B（unpacked 773,574 B）/ `shasum=a966d1a6dd2736388aff2467b51c0863d500f7a0`、`integrity=sha512-syXsCVvJsZLFWVTkSJk4Tpfatd3xKBTE0KK7s32tqQpUaQd9yqD7WYus+FJhx/0P11dJAuBLS03McxCDpLcHKw==`；`node scripts/publish.mjs verify 1.1.0` 通过（382346 B，解包后 patch name 正确）。GitHub Release `v1.1.0` 资产为稍后构建的 `dist/mealsea-dsh-prompt-enhance-1.1.0.tgz`（382,669 B / `sha256=6b1008122ab795384e34df7bf571a4dc41a6fe8c47f63beef822af0897b9f54e`），与 npm 制品只差新增的 `docs/report-2026-12-06-awareness.md` 与 `docs/RELEASE.md` 文本。内容：只读工作区感知、`/` 命令语义、语义 diff、悬浮位置、设置项 `awareness/contextTokens/contextLines/contextFiles`、`docs/dev/` 两份设计文档。
  - `1.0.0`：staged id `396ef527-93b6-4b6d-99c2-6782961943af` 于 15:46:37 创建、15:51:18 审批发布；15 files / 114807 B / `sha256=95b9a63520f07be17af5792e1215fad8d20b22466a8aaf343062f0b94a7107c2`、`shasum=27c303ed…`。
  - `1.0.1`：staged id `34f37190-7e82-4f5a-a224-9f1724f843a2` 于 16:01:05 创建、16:05 前后审批发布；17 files / 121730 B / `sha256=780f6b8cda63fb596acabd799cc137046d68f78a586e6d020a52cc8e2a243170`、`shasum=9e436e63…`。与 `1.0.0` 相比运行时文件不变，仅补 `docs/RELEASE.md`、`docs/AUDIT-1.0.0.md` 与版本号。
- 三次发布均用 `node scripts/publish.mjs verify <version>` 复核：tarball 与 `dist.integrity` 一致。
- npm 会为 staged publishing 保留一个 `0.0.0-stage` 占位版本（说明为 "Temporary package placeholder for staged publishing"），不要对外引用。
- 注意：发布出去的制品是**暂存时刻**的文件集合；此后仓库 `docs/` 若有新增，需再发一版才会进 npm 包。
- `1.1.0` 走阶段 1（npm）+ 阶段 2（校验），并新建 GitHub Release `v1.1.0`（携带 `dist/mealsea-dsh-prompt-enhance-1.1.0.tgz`）；`1.0.1` 只走阶段 1+2、无 Release；`v1.0.0` 的 Release 说明已补「从 npm 安装」与 integrity。

本文件把「发布」拆成可单独审批、可单独回滚的阶段。阶段 1 是唯一会写入 registry 的一步。

- 仓库：<https://github.com/MEALSEA/dsh-prompt-enhance>
- 发布名：`@mealsea/dsh-prompt-enhance`
- 版本：`1.1.0`（npm 版本号一旦发布不可复用）
- Catalog：`awesome-dsh-plugin/awesome-dsh-plugin` PR #21280（已开，无需因 npm 发布而改动，见阶段 4）

---

## 0. 预检（已通过，本地，无副作用）

```bash
node scripts/publish.mjs check
```

它做四件事并逐条断言：

1. 生成 `.pkg/`（仓库清单仍是 `@local/prompt-enhance` + `private`，供本地路径安装）；
2. `npm pack` 出 `dist/mealsea-dsh-prompt-enhance-<version>.tgz`；
3. 校验：包名/版本/`private` 已移除/`publishConfig.access=public`/`dsh.bundle.patch`/`exports` 完整；
4. **把 `cordis.patch.yml` 里的 `@local/prompt-enhance` 改写为 `@mealsea/dsh-prompt-enhance`**——
   否则从 registry 安装后插件树无法解析到该模块（这是本地路径安装与 npm 安装最容易踩的差异）。

同时做密钥/本机路径扫描（`npm_`、`ghp_`、`sk-`、私钥块、`C:\Users\`、`D:\<目录>\`）。

本次结果：`15 files`、`114807 bytes`、`sha256=95b9a63520f07be17af5792e1215fad8d20b22466a8aaf343062f0b94a7107c2`。

**审批点 A**：确认包名、版本、README（英文版作为 npm 首页）、LICENSE 与上述文件清单。

---

## 1. 发布到 npm（唯一不可逆步骤）

推荐 **staged publishing**：上传不要求 token 具备 2FA 绕过，把 proof-of-presence 推迟到 approve。

```bash
node scripts/publish.mjs check                 # 预检（见阶段 0）
npm stage publish .pkg --access public --tag latest
npm stage list                                 # 取 stage id，确认 status
npm stage approve <stage-id>                   # 需要 OTP，或打开 npm 打印的浏览器链接
node scripts/publish.mjs verify                # 阶段 2
```

要点：

- `approve` 必须由账号持有人完成 2FA（CLI 会打印 `https://www.npmjs.com/auth/cli/...`；也可用 `--otp=<6位>`）。
- **stage 之后尽快 approve**：本仓库第一次尝试时，stage 记录在 approve 后才被消费；期间任何 `docs/` 改动都会让制品 hash 变化（见 `docs/AUDIT-1.0.0.md` B2）。
- 备选：token 若具备 `bypass_2fa: true`，可直接 `node scripts/publish.mjs publish`。

**审批点 B**：由账号持有人完成 approve（本次已执行：15:46:37 stage → 15:51:18 published）。

---

## 2. 校验 registry 制品（只读）

```bash
node scripts/publish.mjs verify <version>
```

断言链：

1. `npm view @mealsea/dsh-prompt-enhance version` = 最新已发布版本（当前 `1.0.1`）；
2. 下载 `dist.tarball`，重算 `sha512` 与 `dist.integrity` 一致（防止镜像/传输损坏）；
3. 解包到 `dist/verify/`，确认 `package.json` 的 name/version；
4. 确认发布出去的 `cordis.patch.yml` 命名的是 `@mealsea/dsh-prompt-enhance`。

任一条失败 → 走阶段 6 的「72 小时内 unpublish」。

---

## 3. 文档与仓库同步（有副作用，仅本仓库）

- `README.md` / `README.en.md` 的安装段新增一行：
  `dsh plugin add @mealsea/dsh-prompt-enhance@1.0.0`（或 `npm i -g` 后本地路径安装）；
- `CHANGELOG.md` 的 `1.0.0` 条目追加「Published to npm」；
- `docs/DETAIL.md` 安装章节补 npm 方式；
- `package.json` 的 `repository`/`homepage` 保持不变（仓库清单不指向 npm 名）。

命令：

```bash
git add -A && git commit -m "docs: install from npm" && git push
```

**审批点 C**：确认文案后再推送（推送会触发 CI）。

---

## 4. Catalog 联动（预期零改动）

catalog 规则明确写着「**不要**在条目里写 `npm:`，npm 映射由 registry 采集」，
因此 PR #21280 保持原样；其 `probe-npm.mjs` 在下一轮探测时自动把
`https://github.com/MEALSEA/dsh-prompt-enhance` 映射到 `@mealsea/dsh-prompt-enhance`，
市场卡片会从「Release tarball 安装」升级为「npm 安装」。

需要人工确认的只有一件事：PR 的 `check` 作业转绿（仓库需创建满 1 天，该检查会自行重跑）。

---

## 5. GitHub Release 说明（可选）

```bash
gh release edit v1.0.0 --notes-file dist/RELEASE_NOTES.md
```

在说明里追加 npm 安装行与 `dist.integrity` 里的 hash，便于用户校验。

---

## 6. 回滚矩阵

| 阶段 | 失败/需要撤回时 |
| --- | --- |
| 阶段 1 发布失败 | 无副作用；`.pkg/` 与 `dist/*.tgz` 保留，可直接重试 |
| 阶段 2 制品校验失败 | `npm unpublish @mealsea/dsh-prompt-enhance@1.0.0 --force`（**72 小时内**）；超时则 `npm deprecate` 并升 `1.0.1` |
| 阶段 3 文档有误 | `git revert` + push；npm 包已发布不受影响 |
| 阶段 4 catalog 条目错误 | 编辑 PR 的 `data/plugins/MEALSEA__prompt-enhance.yml` |
| 阶段 5 Release 说明错误 | `gh release edit` 覆盖 |

---

## 审批清单（请逐项确认）

1. 包名 `@mealsea/dsh-prompt-enhance`、版本 `1.0.0` 是否可以发布；
2. npm 首页使用 `README.en.md` 是否可以；
3. `cordis.patch.yml` 在 npm 制品中改写为公共包名——是否同意（本地安装仍用 `@local/prompt-enhance`）；
4. 阶段 1 的执行方式：先配 Bypass 2FA，还是本次用 OTP；
5. 阶段 3 的 README 安装文案是否先给我看；
6. 是否需要我把阶段 1→2 合并成「一次执行、失败即停」的脚本调用。

批准后我只执行阶段 1 与阶段 2，其余阶段等你逐段点头。
