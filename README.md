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

> 文档导航：**README** › [出口 IP 功能与实现](docs/exit-ip-picker.md) › [原型实测数据](docs/exit-ip-research.md)

## 简介

本仓库是 [Clash Party](https://github.com/mihomo-party-org/clash-party)（`mihomo-party-org/clash-party`，基线 `smart_core` / v2.0.6，GPL-3.0）的个人分支。上游功能（订阅、策略组、规则、TUN、覆写、WebDAV、Sub-Store、MCP、Smart Core 等）保持不变；本分支新增「出口 IP 选择」：枚举节点 `server` 域名的出口 IP 池，按探测目标并行分类并校验出口，把选中的出口 IP 固定进运行时配置的 `hosts`，并支持自定义预设、快捷生成、全节点自动固定与定时巡检自动切换。

实现原理、数据格式、代码结构与验证摘要见 [docs/exit-ip-picker.md](docs/exit-ip-picker.md)，原型实测数据见 [docs/exit-ip-research.md](docs/exit-ip-research.md)，上游用法见 [clashparty.org](https://clashparty.org)。

## 本分支改动

### 出口 IP

- **页面**：侧边栏「出口 IP」（路由 `/exit-ip`）。节点下拉列出当前运行时配置里的节点（`server` 为域名的排在前面，IP 节点会提示没有出口池），默认选中主策略组当前选中的节点。
- **探测目标与预设**：
  - 内置预设：**E-Hentai**（默认；限流/封禁页与正常页关键词 `e-hentai`）、**hanime1.me**（正常页关键词 `hanime1`，Cloudflare 挑战页判为拦截）、**通用**（只看可接受状态码 + Cloudflare 拦截 + 可选关键词，默认 `https://api.ipify.org?format=json`，可改为任意 URL）。
  - **Cloudflare 挑战/拦截检测**默认对所有目标开启：识别 `cf-mitigated: challenge`、403/429、503+Cloudflare，以及 `Just a moment`、`Attention Required`、`Checking your browser`、`Verify you are human`、`cf-chl`、`challenge-platform`、`__cf_chl` 等挑战页特征；不会因 `cf-ray` / `server: cloudflare` 误判正常站点。判定顺序为 `banned`（限流/封禁）→ `blocked`（拦截）→ `ok` → `failed` / `timeout`。
  - **自定义预设**：URL、名称、正常/封禁/拦截关键词、可接受状态码、是否跟随重定向、Cloudflare 检测开关；支持保存、编辑、删除多个预设，保存在应用数据目录 `exit-ip-presets.json`（最多 50 条）。
  - **快捷生成预设**：输入 URL 抓取一次（优先走主内核本地端口，即当前选中节点；端口不可用时直连），自动识别状态码、标题、Cloudflare 标记与候选关键词并预填可编辑表单；失败时给出明确提示。
- **扫描与手动固定**：单节点扫描先枚举节点域名出口池，再用临时 mihomo 内核为每个候选 IP 克隆节点并开本地 mixed 监听端口，并行探测所选目标与 `api.ipify.org` 出口校验；结果展示出口 IP、出口校验、延迟与判定（可用 / 被限流 / 被拦截 / 超时 / 不通）。点「固定」把 `hosts` 合并进运行时配置生成阶段并热重载主内核（恢复各 Selector 组原选中节点，失败回滚）；订阅更新、切换订阅、重载、重启后固定自动重建。超时 3–30 秒（默认 8）、并发 1–16（默认 8），扫描可取消。
- **自动模式**：
  - 「扫描全部节点并自动固定」：按域名去重分组所有 `server` 为域名的节点，逐个探测出口池，展示每个域名的候选与判定，并自动固定**延迟最低且可用（`ok` + 出口校验一致）** 的 IP；手动固定的域名会跳过。
  - 定时巡检：总开关默认关闭、持久化；间隔 1–60 分钟（默认 5）。每轮用该固定项当初的探测目标检查自动固定的 IP，不可用时先复测确认一次，再依次验证缓存候选、重新枚举出口池；仍无可用则保留原 pin 并标记「无可用 IP」，下一轮再试；找到可用 IP 后切换并热重载（失败回滚）。关闭自动模式后停止巡检，已固定保持。
  - 手动固定（来源 `manual`）优先于自动：自动扫描不覆盖、巡检不切换；手动与自动固定都可单独或全部取消。
- **固定状态**：逐项展示生效状态（经主内核 mixed 端口请求 `api.ipify.org` 与固定 IP 比对，10 秒缓存；未选中对应节点时显示「未校验」）、来源（自动/手动）、探测目标、延迟、最近检查时间/结果、最近切换时间/来源 IP/原因与错误。
- **数据兼容**：`exit-ip-pins.json` 扩展为 v2（`auto` 设置 + `pins` + `items` 元数据），旧格式 `{ "pins": { "域名": "IP" } }` 仍可读取并迁移为手动固定；扫描、巡检、固定/取消共用同一把互斥锁串行执行，关键日志写入 `appLogger`（`[exitIp]` 前缀）。

### Fork 身份、更新与安装器

- **身份与数据隔离**：`productName: MihomoExit`、`appId: org.mihomoexit.app`；安装包 / 便携包为 `mihomoexit-windows-<version>-<arch>-setup.exe` / `-portable.7z`。打包版数据目录为 `%APPDATA%\MihomoExit`（便携版为解压目录下的 `data`），未打包开发运行用 `%APPDATA%\mihomoexit-dev`，不读写原版 Clash Party 的 `%APPDATA%\mihomo-party`。
- **自动更新**：只读取本仓库的 `releases/latest/download/latest.yml`，安装包从本仓库 `releases/download/v<version>/` 下载，优先用 GitHub API 的资产 SHA-256 校验（取不到时回退到发布里的 `<文件名>.sha256`），不会把上游版本装回来。
- **Windows 安装器（NSIS）**：安装、卸载、自动更新只按安装目录前缀（`$INSTDIR`）识别并关闭 MihomoExit 自己的进程（主程序、`resources\sidecar` 下的 mihomo 内核、`resources\files\TrafficMonitor`），不再按映像名匹配 `mihomo.exe` / `TrafficMonitor.exe`；支持交互安装、`/S` 静默安装、`/D=<目录>` 指定目录，自动更新使用 `/S --updated --force-run`。
- **与上游共存**：本应用单独使用正常；原版 Clash Party 以管理员身份运行时，其高权限内核检查与上游的 Windows 管道清理可能影响非管理员的 MihomoExit（详见「已知限制」）。

## 使用要点

1. 启动 MihomoExit，导入订阅（或把现有 profile YAML 复制到自己的数据目录）；数据目录与 Clash Party 相互隔离，需要单独导入。
2. 打开侧边栏「出口 IP」，选择探测目标（E-Hentai / hanime1.me / 通用），或输入 URL 点「抓取并识别」后保存为自定义预设；已保存的预设可在下拉中选择、编辑或删除。
3. **手动**：在「单节点扫描」选择节点并点「扫描出口 IP」，在结果里选「可用 + 出口校验 ✓」的 IP 点「固定」；固定状态显示「生效中」即生效，点「取消固定」恢复轮询。
4. **自动**：点「扫描全部节点并自动固定」，再打开「自动模式」并设置巡检间隔（1–60 分钟，默认 5），也可点「立即巡检」。重启后自动模式设置与固定项保持。
5. 固定按节点域名生效：同一域名的节点都会解析到固定 IP；订阅自带同名 `hosts` 条目时固定期间以 pin 为准，取消后恢复。每次固定、切换或取消都会热重载一次主内核（短暂断连），只恢复 `Selector` 组，`url-test` 等自动组可能重新测速。
6. 真实站点请控制频率：每个候选 IP 会请求目标站点 1 次 + `api.ipify.org` 1 次；大范围扫描建议选「通用」并使用 `https://api.ipify.org?format=json` 等无害目标。

## 运行 / 构建

需要 Node.js（CI 使用 Node 22）与 pnpm 11.8.0（`packageManager` 已固定）。`pnpm install` 会运行 `prepare`（安装 git 钩子并调用 `scripts/prepare.mjs` 从 GitHub 下载 mihomo / smart 内核、geo 数据等 sidecar）；需重新准备可执行 `pnpm prepare --x64`。

```powershell
pnpm install          # 安装依赖（含 Electron 与 sidecar 下载）
pnpm dev              # 开发运行：数据目录 %APPDATA%\mihomoexit-dev
pnpm run format:check
pnpm run lint:check
pnpm run typecheck
pnpm test
pnpm build:win --x64  # 打包：dist/mihomoexit-windows-<version>-x64-setup.exe 与 -portable.7z
```

- `extra/sidecar` 与 `extra/files` 是 `scripts/prepare.mjs` 的生成物，不要手改。
- 国内网络下载 Electron 可设 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。
- 本机开发运行建议先退出原版 Clash Party（原因见「已知限制」）。

## 测试

```powershell
pnpm test                                                                                       # 全量（1254 个用例）
pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts src/shared/exitIpAuto.test.ts   # 出口 IP（7 个文件 72 个用例）
```

- 出口 IP 测试：`src/shared/exitIp.test.ts`、`src/shared/exitIpAuto.test.ts` 与 `src/main/exitIp/{config,dns,probe,pins,presets}.test.ts`，覆盖目标/预设归一化、E-Hentai / hanime1 / 通用规则与 Cloudflare 挑战判定、快捷生成识别、预设存储与损坏兜底、pins 旧格式兼容/迁移、自动选优、巡检决策与间隔钳制。
- 相关测试更新：`src/main/core/factory.test.ts`、`src/main/resolve/autoUpdater.test.ts`、`src/main/utils/dirs.test.ts`。
- 本机全量测试有 2 个与本分支无关的 Windows 符号链接权限用例失败（`src/main/mcp/agents.test.ts`、`src/main/utils/app-info/linux.test.ts`，`EPERM: operation not permitted, symlink`）；并行负载下的个别时序用例重跑即过（CI 使用 `--retry=2`）。

### 验证与发布

2026-12-28 在 Windows 本机用 dev 数据目录 + 真实 mihomo 内核完成真实 E2E（预设/快捷生成、hanime1 拦截分类、36 个域名自动固定 12 个、定时巡检与自动切换、重启持久化、手动固定/取消、UI 渲染）；出口 IP 相关单测 94/94，`format:check` / `lint:check` / `typecheck` 通过。当前最新 Release 为 `v2.0.6-build.3`（commit `c34c837`），资产包括 `mihomoexit-windows-2.0.6-build.3-x64-setup.exe`、`-portable.7z`、对应 `.sha256`、`latest.yml` 与 `SHA256SUMS.txt`。细节与校验和见 [docs/exit-ip-picker.md](docs/exit-ip-picker.md#验证摘要)。

## 构建 CI（GitHub Actions）

`.github/workflows/build.yml`（workflow 名称 `windows-build`）替代上游的多平台 / AUR / WinGet / Telegram 发布流程：

- **触发**：推送到 `feat/exit-ip-picker`、`smart_core` 或 `v*` 标签（推送标签总是触发；只改 `README.md`、`docs/**` 等文档时不触发），也支持 `workflow_dispatch`。
- **build job（windows-latest）**：`pnpm install` → `format:check` / `lint:check` / `typecheck` / `vitest run --retry=2` → 写入构建版本号 → `pnpm build:win --x64` → 给便携包补 `PORTABLE` 标记 → 生成每文件 `.sha256`、`latest.yml`、`SHA256SUMS.txt` → `actions/attest` 来源证明 → 上传 artifact。
- **release job（ubuntu-latest）**：用 `gh release` 创建或更新对应 Release，附加 `-setup.exe`、`-portable.7z`、`*.sha256`、`latest.yml`、`SHA256SUMS.txt`，并附 commit、workflow run 链接与 SHA-256。
- **版本号**：分支/手动构建为 `<package.json 基准版本>-build.<run_number>`（如 `2.0.6-build.12`），Release 标签为 `v<version>`；推 `v*` 标签时直接使用标签版本。应用内更新读取最新 Release 的 `latest.yml` 与上述资产。

## 已知限制

- 固定按节点域名生效，同域名的节点共享一个固定；自动扫描按域名去重。
- 固定、切换、取消固定都会热重载主内核；只快照恢复 `Selector` 组，`url-test` 等自动组在重载后可能重新测速并改变当前节点。
- 扫描会对每个候选 IP 请求目标站点 1 次 + `api.ipify.org` 1 次；全节点自动扫描会启动多次临时内核并发出大量请求，真实站点仅建议小规模验证。
- 出口池发现只查 IPv4 A 记录（alidns 权威 NS + DoH 补充）；没有 A 记录或使用其他权威 DNS 的域名会返回空池，池内也可能没有可用出口。后续可按需扩展 AAAA 或通用 DoH。
- 自动模式仅在应用运行时生效；关闭后停止巡检但保留已有固定。手动固定优先于自动（自动扫描跳过、巡检不切换），取消手动固定后需重新扫描才会恢复自动固定。
- 切换后热重载失败会回滚整份 pin 记录（含元数据），原 pin 不丢；日志写入 `appLogger`。
- 本仓库只包含 Windows 版（仅在 Windows x64 实测与打包，CI 也只构建 Windows x64）；macOS / Linux 未验证；Android 端在独立仓库按同规格移植。
- 自动更新只认本 fork 的 Releases（标签必须为 `v<version>`，且与 `latest.yml` 里的版本一致）。
- 与原版 Clash Party 同时运行时：原版以管理员身份运行时，其高权限内核会让非管理员启动的 MihomoExit 弹出「检测到高权限内核」，上游的 Windows 管道清理也可能把路径读不到的高权限 mihomo 当作旧内核结束；建议先退出原版（或同样以管理员运行，但会触发上述清理逻辑）。

## 与上游同步

```powershell
git fetch upstream
git rebase upstream/smart_core
```

本分支改动集中在 `src/main/exitIp/`、`src/shared/exitIp*.ts`、`src/renderer/src/pages/exit-ip.tsx` 与侧栏注册、`src/main/core/factory.ts` 的一处合并调用、`src/main/index.ts` 的调度初始化，以及 fork 身份（`electron-builder.yml`、`package.json`、`src/main/utils/dirs.ts`、`src/main/resolve/autoUpdater.ts`）和 `.github/workflows/build.yml`，冲突面较小。

## 许可证与说明

代码沿用上游 [GPL-3.0](./LICENSE)，保留原 `LICENSE` 与版权声明；本分支改动同样以 GPL-3.0 发布。提交或分发时不要包含订阅 URL、token、`%APPDATA%` 里的配置、`exit-ip-pins.json` 或 `exit-ip-presets.json`。本工具仅供合法的个人或研究用途，请遵守所在地法律与网站条款。

上游项目：[mihomo-party-org/clash-party](https://github.com/mihomo-party-org/clash-party) · 上游文档：[clashparty.org](https://clashparty.org) · 本分支版本与下载见 [Releases](https://github.com/fdvecbtwdh/MihomoExit/releases)。
