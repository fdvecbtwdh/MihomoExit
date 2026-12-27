<h3 align="center">
  <img height='48px' src='./images/icon-white.png#gh-dark-mode-only'>
  <img height='48px' src='./images/icon-black.png#gh-light-mode-only'>
</h3>

<h1 align="center">MihomoExit <sub>Clash Party 个人分支</sub></h1>

<p align="center">
  <a href="https://github.com/fdvecbtwdh/MihomoExit/releases/latest"><img alt="最新构建" src="https://img.shields.io/github/v/release/fdvecbtwdh/MihomoExit?style=flat-square&label=release&color=ff5263" /></a>
  <a href="https://github.com/fdvecbtwdh/MihomoExit/actions/workflows/build.yml"><img alt="windows-build" src="https://img.shields.io/github/actions/workflow/status/fdvecbtwdh/MihomoExit/build.yml?style=flat-square&label=windows-build" /></a>
  <a href="https://github.com/fdvecbtwdh/MihomoExit/releases"><img alt="总下载量" src="https://img.shields.io/github/downloads/fdvecbtwdh/MihomoExit/total?style=flat-square&label=downloads&color=2ea44f" /></a>
  <a href="https://github.com/fdvecbtwdh/MihomoExit"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/fdvecbtwdh/MihomoExit?style=flat-square&logo=github&color=f5b942" /></a>
  <a href="./LICENSE"><img alt="GPL-3.0 许可证" src="https://img.shields.io/github/license/fdvecbtwdh/MihomoExit?style=flat-square" /></a>
</p>

<p align="center">
  <strong><a href="https://github.com/fdvecbtwdh/MihomoExit/releases/latest">下载最新构建（安装版 / 便携版）</a></strong>
  ·
  <strong><a href="https://github.com/fdvecbtwdh/MihomoExit/actions/workflows/build.yml">查看构建记录</a></strong>
</p>

## 简介

本仓库是 [Clash Party](https://github.com/mihomo-party-org/clash-party)（`mihomo-party-org/clash-party`，基线 `smart_core` / v2.0.6，GPL-3.0）的个人分支，在保留上游功能的前提下新增「出口 IP 选择」：枚举节点 `server` 域名的出口 IP 池、并行探测每个出口 IP 的状态，并把选中的出口 IP 固定下来（写进运行时配置的 `hosts`）。

上游的主要功能：

- 基于 [Mihomo](https://github.com/MetaCubeX/mihomo)（Clash Meta）内核的桌面客户端：订阅、策略组、规则、TUN（无需服务模式）、覆写、WebDAV 备份恢复、Sub-Store 集成、MCP 服务等。
- 一键 Smart Core 规则覆写，基于 AI 模型自动选择最优节点；内置 Smart 内核与 Mihomo 内核。
- 多种配色主题可选，支持大部分常用配置修改。

本页只说明本分支的改动；实现原理、代码改动清单与完整验证记录见 [docs/exit-ip-picker.md](docs/exit-ip-picker.md) 和 [docs/exit-ip-research.md](docs/exit-ip-research.md)，上游用法见 [官方文档](https://clashparty.org)。

## 本分支的改动

- **出口 IP 页面**：侧边栏新增「出口 IP」（路由 `/exit-ip`）。节点下拉列出当前运行时配置里的所有节点（`server` 是域名的排在前面，`server` 直接是 IP 的节点会提示没有出口池），默认选中主策略组当前选中的节点。
- **扫描出口 IP**：先枚举所选节点域名的出口 IP 池（DoH 查权威 NS 的地址 → UDP 直查 NS 收集 A 记录 → 不足时再用 DoH 递归补充），再用当前运行时配置的副本起一个临时 mihomo 内核，为每个候选 IP 克隆一个节点并各开一个本地 mixed 监听端口，并行探测：
  - 每个 IP 显示出口 IP、出口校验（经该 IP 请求 `api.ipify.org`，看实际出口是否等于候选 IP）、延迟、探测结果（可用 · 被限流 · 被拦截 · 超时 · 不通）。
  - 探测目标可选内置 **E-Hentai 预设**（默认；区分临时封禁/限流页、Cloudflare 挑战拦截页与正常页面）或**自定义 URL**（可填 URL、正常页关键词、限流/封禁关键词、拦截关键词）。
  - 超时 3–30 秒（默认 8）、并发 1–16（默认 8）可调；扫描可取消，结束或异常时自动清理临时内核与临时目录，不切换主内核的节点。
- **固定出口 IP**：在结果表点「固定」，把 `hosts: { <节点域名>: <出口 IP> }` 并入**运行时配置生成阶段**（`generateProfile`），再热重载主内核并恢复各 Selector 组原先选中的节点（重载失败会回滚）。固定记录保存在应用数据目录的 `exit-ip-pins.json`；因为每次生成运行时配置都会合并，**订阅更新、切换订阅、热重载、内核重启后固定都会自动重建**。
- **固定状态与取消**：固定列表逐项显示生效状态——只有当某个 Selector 组当前选中的节点 `server` 正是该固定域名时，才经主内核的 mixed 端口实际请求 `api.ipify.org` 与固定 IP 比对（生效中 / 未生效 / 未校验，10 秒缓存）；可单个「取消固定」或「取消全部固定」。
- **Fork 身份与数据隔离**：`productName: MihomoExit`、`appId: org.mihomoexit.app`，安装包 / 便携包文件名为 `mihomoexit-windows-<version>-<arch>-setup.exe` / `-portable.7z`；打包版数据目录为 `%APPDATA%\MihomoExit`（便携版为解压目录下的 `data`），未打包的开发运行用 `%APPDATA%\mihomoexit-dev`，不会读写原版 Clash Party 的 `%APPDATA%\mihomo-party`。
- **自动更新源指向本 fork**：检查更新读取本仓库 `releases/latest/download/latest.yml`，安装包从本仓库 `releases/download/v<version>/` 下载，优先用 GitHub API 返回的资产 SHA-256 校验（取不到时回退到发布里的 `<文件名>.sha256`），不会把上游 Clash Party 装回来。
- **Windows 安装器（NSIS）不误伤原版 Clash Party**：安装 / 卸载 / 自动更新时只按安装目录路径前缀（`$INSTDIR`）识别并关闭 MihomoExit 自己的进程（主程序 `MihomoExit.exe`、`resources\sidecar` 下的 `mihomo*.exe` 内核、`resources\files\TrafficMonitor`），不再按映像名全局匹配 `mihomo.exe` / `TrafficMonitor.exe`。因此本机同时运行原版 Clash Party 时，安装器不会再误报「MihomoExit 正在运行」而中止（旧版会卡在退出码 2，甚至把 Clash Party 内核一起杀掉）。安装器为按机器安装（`C:\Program Files\MihomoExit`，需要管理员权限），支持交互安装、`/S` 静默安装、`/D=<目录>` 指定安装目录；自动更新用 `/S --updated --force-run` 静默升级并在结束后重启应用。
- **不要和原版 Clash Party 同时开**：原版以管理员身份运行时，它的高权限内核检查会让非管理员启动的 MihomoExit 报错退出，上游的管道清理也可能误杀原版内核；单独使用 MihomoExit 没有这个问题。
- **上游原有功能未改**：订阅、策略组、规则、TUN、覆写、Sub-Store、MCP 等均沿用上游。

## 使用：固定出口 IP

1. 启动 MihomoExit，导入订阅（或把现有 profile YAML 复制到自己的数据目录）。数据目录与订阅和 Clash Party 是分开的，需要单独导入一份。
2. 打开侧边栏「出口 IP」，选择节点（`server` 为域名的节点才有出口池），按需调整探测目标、超时与并发，点「扫描出口 IP」。
3. 在结果里挑「可用 + 出口校验 ✓」的 IP 点「固定」；固定状态面板显示「生效中 · 实际出口 x.x.x.x」即已生效，点「取消固定」恢复轮询。
4. 固定按节点域名生效：同一域名下的节点都会解析到该 IP；如果订阅本身写了同名 `hosts` 条目，固定期间以固定为准，取消后恢复原条目。
5. 固定或取消固定后主内核会热重载一次（现有连接会短暂断开），重载后会自动恢复各 Selector 组的选中节点。

## 运行 / 构建

需要 Node.js（CI 使用 Node 22）与 pnpm 11.8.0（`packageManager` 已固定）。`pnpm install` 会运行 `prepare`（安装 git 钩子并调用 `scripts/prepare.mjs` 从 GitHub 下载 mihomo / smart 内核、geo 数据等 sidecar）；如需显式重新准备可执行 `pnpm prepare --x64`。

```powershell
pnpm install          # 安装依赖（含 Electron 与 sidecar 下载）
pnpm dev              # 开发运行：数据目录 %APPDATA%\mihomoexit-dev
pnpm run format:check
pnpm run lint:check
pnpm run typecheck
pnpm test
pnpm build:win --x64  # 打包：dist/mihomoexit-windows-<version>-x64-setup.exe 与 dist/mihomoexit-windows-<version>-x64-portable.7z
```

- 打包版与开发版数据目录互不相同（`%APPDATA%\MihomoExit`（便携版为解压目录下的 `data`）/ `%APPDATA%\mihomoexit-dev`），也都与 Clash Party 正式版（`%APPDATA%\mihomo-party`）隔离。
- 本机开发运行时也建议先退出原版 Clash Party（原因见上）。
- `extra/sidecar` 与 `extra/files` 是 `scripts/prepare.mjs` 的生成物，不要手改。
- 国内网络下载 Electron 可设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。

## 构建 CI（GitHub Actions）

`.github/workflows/build.yml`（workflow 名称 `windows-build`）参考了同作者 Hanime1.me 仓库的 `windows-build` 流程，替代了上游原 `build.yml` 的多平台 / AUR / WinGet / Telegram 流程（那些依赖上游仓库的 secrets 与发布渠道）：

- **触发**：推送到 `feat/exit-ip-picker`、`smart_core` 分支（只改 `README.md`、`docs/**` 等文档时不触发）或 `v*` 标签（标签推送总是触发），也可以手动 `workflow_dispatch`。
- **build job（windows-latest）**：`pnpm install`（顺带运行 `prepare` 下载 sidecar 与 geo 数据）→ `format:check` / `lint:check` / `typecheck` / `pnpm exec vitest run --retry=2`（已知并行 flaky 用例自动重试）→ 写入构建版本号 → `pnpm build:win --x64` → 给便携包补 `PORTABLE` 标记 → 生成每文件 `.sha256`、`latest.yml` 与 `SHA256SUMS.txt` → `actions/attest` 生成构建产物来源证明 → 上传 artifact。仓库带 `.gitattributes`（`* text=auto eol=lf`），Windows runner 检出仍是 LF，`format:check` 不会因 CRLF 误报。
- **release job（ubuntu-latest）**：下载 artifact，用 `gh release` 创建或更新对应 Release，附加 `-setup.exe`、`-portable.7z`、`*.sha256`、`latest.yml`、`SHA256SUMS.txt`，并附上 commit、workflow run 链接与 SHA-256 校验和。
- **版本号**：推分支或手动触发的自动构建版本为 `<package.json 基准版本>-build.<run_number>`（例如 `2.0.6-build.12`），Release 标签为 `v<version>`；推 `v*` 标签时直接使用标签上的版本。应用内「检查更新」读取最新 Release 的 `latest.yml`，版本号比当前安装版本大时提示更新，并按 `mihomoexit-windows-<version>-<arch>-setup.exe`（便携版为 `-portable.7z`）下载安装包。
- 仓库需要在 Settings → Actions 中启用 Actions（并允许 `windows-build` 运行）；发布 Release 使用 `GITHUB_TOKEN`（workflow 已声明 `contents: write`）。

## 测试

```powershell
pnpm test                                                          # 全量（1213 个用例）
pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts      # 新模块 31 个用例
```

- 新增测试：`src/shared/exitIp.test.ts` 与 `src/main/exitIp/{config,dns,probe,pins}.test.ts`（目标归一化与参数钳制、临时探测配置生成与 `hosts` 合并、DNS 报文构造解析与出口池枚举、探测响应分类、固定读写等）。
- 更新的测试：`src/main/core/factory.test.ts`、`src/main/resolve/autoUpdater.test.ts`、`src/main/utils/dirs.test.ts` 等。
- 本机全量测试里有 2 个 Windows 符号链接权限用例（`src/main/mcp/agents.test.ts`、`src/main/utils/app-info/linux.test.ts`，`EPERM: operation not permitted, symlink`）在未开启管理员或开发者模式时会失败，与本分支改动无关；另有 1 个并行负载时序 flaky 用例重跑即过。

## 验证记录（2026-12-26，Windows 本机）

- `format:check`、`lint:check`、`typecheck` 全部通过；新模块 31 个单测、相关 53 个单测全部通过。
- 真机端到端（真实 mihomo 内核 + 从现有 Clash Party 只读复制到隔离数据目录 `%APPDATA%\mihomoexit-dev` 的 profile，未写回原目录）：扫描 8 个出口 IP（1 可用 / 7 被限流，出口校验 8/8 一致，约 4–5 秒）→ 固定 `85.211.240.74` → `work/config.yaml` 的 `hosts` 写入、实际出口变为该 IP、Selector 恢复原节点、页面显示「生效中」→ 取消固定后出口恢复、hosts 移除；自定义探测目标同样通过。
- 完整过程与数据见 [docs/exit-ip-picker.md](docs/exit-ip-picker.md)。

## 已知限制

- 固定按节点域名生效（同域名的节点一起生效）；固定与取消固定都会热重载一次主内核。
- 扫描会对每个候选 IP 各请求一次探测目标与 `api.ipify.org`，不要频繁扫描；临时内核与主内核共用同一份 mihomo 可执行文件。
- 目前只在 Windows x64 上实测与打包（CI 也只构建 Windows x64）；macOS / Linux 未验证。
- 自动更新只认本 fork 的 Releases（标签必须为 `v<version>`，且与 `latest.yml` 里的版本一致）。
- 二期还没做：定时巡检 + 被封自动换下一个可用 IP（接口/开关已预留）、Android 端（fork CMFA，把 dns / probe 算法移植到 Kotlin / Go）。
- 与原版 Clash Party 同时运行的问题见上文。

## 与上游同步

```powershell
git fetch upstream
git rebase upstream/smart_core
```

本分支的改动集中在 `src/main/exitIp/`、`src/shared/exitIp.ts`、`src/renderer/src/pages/exit-ip.tsx` 与侧栏注册、`src/main/core/factory.ts` 里的一处合并调用，以及 fork 身份（`electron-builder.yml`、`package.json`、`src/main/utils/dirs.ts`、`src/main/resolve/autoUpdater.ts`）和 `.github/workflows/build.yml`，冲突面较小。

## 许可证与说明

代码沿用上游 [GPL-3.0](./LICENSE)，保留原 `LICENSE` 与版权声明；本分支的改动同样以 GPL-3.0 发布。提交或分发时不要包含任何订阅 URL、token、`%APPDATA%` 里的配置或 `exit-ip-pins.json`。本工具仅供合法的个人或研究用途，请遵守所在地法律与网站条款。

上游项目：[mihomo-party-org/clash-party](https://github.com/mihomo-party-org/clash-party) · 上游文档：[clashparty.org](https://clashparty.org) · 本分支版本与下载见 [Releases](https://github.com/fdvecbtwdh/MihomoExit/releases)。
