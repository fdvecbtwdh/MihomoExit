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

> 文档导航：**README** › [出口 IP 选择（功能/原理/验证）](docs/exit-ip-picker.md) › [前期验证与实测数据](docs/exit-ip-research.md)

## 简介

本仓库是 [Clash Party](https://github.com/mihomo-party-org/clash-party)（`mihomo-party-org/clash-party`，基线 `smart_core` / v2.0.6，GPL-3.0）的个人分支，在保留上游功能的前提下新增「出口 IP 选择」：枚举节点 `server` 域名的出口 IP 池、按多站点预设/通用规则（含 Cloudflare 挑战拦截识别）并行探测每个出口 IP 的状态，并把选中的出口 IP 固定下来（写进运行时配置的 `hosts`）；支持自定义预设与快捷生成、一键扫描全部节点自动固定最低延迟可用 IP，以及定时巡检、不可用时自动切换。

上游的主要功能：

- 基于 [Mihomo](https://github.com/MetaCubeX/mihomo)（Clash Meta）内核的桌面客户端：订阅、策略组、规则、TUN（无需服务模式）、覆写、WebDAV 备份恢复、Sub-Store 集成、MCP 服务等。
- 一键 Smart Core 规则覆写，基于 AI 模型自动选择最优节点；内置 Smart 内核与 Mihomo 内核。
- 多种配色主题可选，支持大部分常用配置修改。

本页只说明本分支的改动；实现原理、代码改动清单与完整验证记录见 [docs/exit-ip-picker.md](docs/exit-ip-picker.md) 和 [docs/exit-ip-research.md](docs/exit-ip-research.md)，上游用法见 [官方文档](https://clashparty.org)。

## 本分支的改动

- **出口 IP 页面**：侧边栏新增「出口 IP」（路由 `/exit-ip`）。节点下拉列出当前运行时配置里的所有节点（`server` 是域名的排在前面，`server` 直接是 IP 的节点会提示没有出口池），默认选中主策略组当前选中的节点。
- **多站点预设与探测规则**：
  - 内置预设：**E-Hentai**（默认，保持原有行为）、**hanime1.me**（实测其 Cloudflare 挑战页为 403 + `cf-mitigated: challenge` + `Just a moment...` / `Attention Required`）、**通用**（只看可接受状态码 + Cloudflare 拦截 + 可选关键词，适合任意 URL，默认 `https://api.ipify.org?format=json`）。
  - **通用 Cloudflare 挑战/拦截检测**默认对所有目标开启：识别 `cf-mitigated: challenge`、403/429、503+Cloudflare、以及 `Just a moment` / `Attention Required` / `Checking your browser` / `Verify you are human` / `cf-chl` / `challenge-platform` / `__cf_chl` 等挑战页特征；**不会**因 `cf-ray` / `server: cloudflare` 误判正常 CF 站点。判定顺序：`banned`（限流/封禁）→ `blocked`（拦截）→ `ok` → `failed`/`timeout`。
  - **自定义预设**：URL、名称、正常关键词（留空只看可接受状态码）、限流/封禁关键词、拦截关键词、可接受状态码、是否跟随重定向、Cloudflare 检测开关；支持保存 / 编辑 / 删除多个预设，持久化在应用数据目录 `exit-ip-presets.json`（缺失/损坏兜底，最多 50 条）。
  - **快捷生成预设**：输入 URL → 通过主内核本地端口（当前选中节点；不可用时直连）抓取一次 → 自动识别状态码、标题、Cloudflare 拦截标记、候选关键词 → 预填可编辑表单；失败有清晰提示。
- **扫描出口 IP**：先枚举所选节点域名的出口 IP 池（DoH 查权威 NS 的地址 → UDP 直查 NS 收集 A 记录 → 不足时再用 DoH 递归补充），再用当前运行时配置的副本起一个临时 mihomo 内核，为每个候选 IP 克隆一个节点并各开一个本地 mixed 监听端口，并行探测：
  - 每个 IP 显示出口 IP、出口校验（经该 IP 请求 `api.ipify.org`，看实际出口是否等于候选 IP）、延迟、探测结果（可用 · 被限流 · 被拦截 · 超时 · 不通）。
  - 超时 3–30 秒（默认 8）、并发 1–16（默认 8）可调；扫描可取消，结束或异常时自动清理临时内核与临时目录，不切换主内核的节点。
- **扫描全部节点并自动固定**：按当前运行时配置把所有 `server` 为域名的节点按域名去重 → 逐个枚举并探测出口池 → 展示每个域名/节点的候选与判定 → 对每个域名自动固定**延迟最低且可用（`ok` + 出口校验一致）** 的 IP；手动固定过的域名会跳过；无可用 IP/无 A 记录时记录原因。
- **定时巡检与自动切换**：自动模式总开关默认关闭、持久化；巡检间隔 1–60 分钟（默认 5，可关闭）。每轮用该固定项当初的探测目标检查已自动固定的 IP → 不可用时先**复测确认一次** → 再按延迟从低到高验证缓存候选 → 仍无可用则重新枚举出口池并探测 → 仍无可用则标记「无可用 IP」并保留下轮再试（不丢 pin、不卡内核）；切换后热重载主内核并恢复 Selector（失败回滚）。关闭自动模式后停止巡检、已固定保持。
- **手动固定 / 取消固定**：结果表点「固定」即手动固定（来源 `manual`），自动模式不会覆盖手动固定的域名；手动与自动固定都可以单独或全部取消。固定的写入仍通过运行时配置生成阶段合并 `hosts`（`generateProfile`），**订阅更新、切换订阅、热重载、内核重启后自动重建**。
- **固定状态**：逐项显示生效状态（经主内核 mixed 端口请求 `api.ipify.org` 与固定 IP 比对，10 秒缓存；未选中对应节点则「未校验」）、来源（自动/手动）、探测目标、延迟、最近检查时间/结果、最近切换时间/来源 IP/原因与错误。
- **数据兼容**：`exit-ip-pins.json` 扩展为 v2（`auto` 设置 + `pins` + `items` 元数据），旧格式 `{ "pins": { "域名": "IP" } }` 仍可正常读取并迁移为手动固定；固定/巡检/扫描/取消共用一把互斥锁串行执行，关键日志写入 `appLogger`（`[exitIp]` 前缀）。
- **Fork 身份与数据隔离**：`productName: MihomoExit`、`appId: org.mihomoexit.app`，安装包 / 便携包文件名为 `mihomoexit-windows-<version>-<arch>-setup.exe` / `-portable.7z`；打包版数据目录为 `%APPDATA%\MihomoExit`（便携版为解压目录下的 `data`），未打包的开发运行用 `%APPDATA%\mihomoexit-dev`，不会读写原版 Clash Party 的 `%APPDATA%\mihomo-party`。
- **自动更新源指向本 fork**：检查更新读取本仓库 `releases/latest/download/latest.yml`，安装包从本仓库 `releases/download/v<version>/` 下载，优先用 GitHub API 返回的资产 SHA-256 校验（取不到时回退到发布里的 `<文件名>.sha256`），不会把上游 Clash Party 装回来。
- **Windows 安装器（NSIS）不误伤原版 Clash Party**：安装 / 卸载 / 自动更新时只按安装目录路径前缀（`$INSTDIR`）识别并关闭 MihomoExit 自己的进程（主程序 `MihomoExit.exe`、`resources\sidecar` 下的 `mihomo*.exe` 内核、`resources\files\TrafficMonitor`），不再按映像名全局匹配 `mihomo.exe` / `TrafficMonitor.exe`。因此本机同时运行原版 Clash Party 时，安装器不会再误报「MihomoExit 正在运行」而中止（旧版会卡在退出码 2，甚至把 Clash Party 内核一起杀掉）。安装器为按机器安装（`C:\Program Files\MihomoExit`，需要管理员权限），支持交互安装、`/S` 静默安装、`/D=<目录>` 指定安装目录；自动更新用 `/S --updated --force-run` 静默升级并在结束后重启应用。
- **不要和原版 Clash Party 同时开**：原版以管理员身份运行时，它的高权限内核检查会让非管理员启动的 MihomoExit 报错退出，上游的管道清理也可能误杀原版内核；单独使用 MihomoExit 没有这个问题。
- **上游原有功能未改**：订阅、策略组、规则、TUN、覆写、Sub-Store、MCP 等均沿用上游。

## 使用：固定出口 IP

1. 启动 MihomoExit，导入订阅（或把现有 profile YAML 复制到自己的数据目录）。数据目录与订阅和 Clash Party 是分开的，需要单独导入一份。
2. 打开侧边栏「出口 IP」，在「探测目标与预设」选择内置预设（E-Hentai / hanime1.me / 通用），或输入 URL 点「抓取并识别」快捷生成自定义预设后保存；也可在下拉里编辑/删除已保存的自定义预设。
3. **手动**：在「单节点扫描」选择节点（`server` 为域名的节点才有出口池），调整超时与并发，点「扫描出口 IP」，在结果里挑「可用 + 出口校验 ✓」的 IP 点「固定」；固定状态面板显示「生效中 · 实际出口 x.x.x.x」即已生效，点「取消固定」恢复轮询。
4. **自动**：点「扫描全部节点并自动固定」，等待每个域名的候选与结果，自动固定最低延迟可用 IP；打开「自动模式」并设置巡检间隔（1–60 分钟，默认 5）即开始定时巡检，也可点「立即巡检」。刷新/重启后自动模式设置与固定项保持。
5. 固定按节点域名生效：同一域名下的节点都会解析到该 IP；如果订阅本身写了同名 `hosts` 条目，固定期间以固定为准，取消后恢复原条目。
6. 自动模式只管理来源为「自动」的固定项；手动固定的域名不会被自动覆盖或巡检切换。固定、切换或取消固定后主内核会热重载一次（现有连接会短暂断开），重载后会自动恢复各 Selector 组的选中节点；`url-test` 等自动组在重载后可能重新测速。
7. 真实站点扫描请控制频率：日常大范围扫描建议用「通用」+ `https://api.ipify.org?format=json` 等无害目标；每个候选 IP 会对目标站点请求 1 次 + ipify 1 次。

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
pnpm test                                                            # 全量（1254 个用例，本机 2 个已知 symlink 用例失败）
pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts src/shared/exitIpAuto.test.ts   # 出口 IP 单测（7 个文件 72 个用例）
```

- 出口 IP 测试：`src/shared/exitIp.test.ts`、`src/shared/exitIpAuto.test.ts` 与 `src/main/exitIp/{config,dns,probe,pins,presets}.test.ts`，覆盖预设/自定义目标归一化、E-Hentai / hanime1 / 通用规则与 Cloudflare 挑战判定（含不误判 `cf-ray`、`followRedirects`、可接受状态码）、快捷生成结果识别、预设存储解析与损坏兜底、pins 旧格式兼容/迁移/元数据、自动选优（按延迟排序、跳过不可用/出口校验失败）、巡检决策（复测确认→切下一个→重扫→无可用）、巡检间隔钳制等。
- 更新的测试：`src/main/core/factory.test.ts`、`src/main/resolve/autoUpdater.test.ts`、`src/main/utils/dirs.test.ts` 等。
- 本机全量测试里有 2 个 Windows 符号链接权限用例（`src/main/mcp/agents.test.ts`、`src/main/utils/app-info/linux.test.ts`，`EPERM: operation not permitted, symlink`）在未开启管理员或开发者模式时会失败，与本分支改动无关；并行负载下个别时序 flaky 用例重跑即过（CI 使用 `--retry=2`）。

## 验证记录（2026-12-28，Windows 本机）

- `format:check`、`lint:check`、`typecheck` 全部通过；出口 IP 相关 11 个测试文件 94 个用例全部通过（`vitest run --retry=2` 全量 1251 通过 / 仅 2 个已知 symlink 用例失败）。
- 真机端到端（dev 数据目录 `%APPDATA%\mihomoexit-dev` 的现成测试 profile，真实 mihomo 内核，端口 17890–17892；已安装版 MihomoExit 与 `%APPDATA%\MihomoExit` 未改动）：
  - 快捷生成（ipify）：`status=200`、`server=cloudflare`、`blocked=false`、`via=proxy`、JSON 接口不猜关键词；自定义预设保存/更新/删除正常。
  - hanime1 单节点扫描（默认节点，池 2 个 IP，真实请求 1 次扫描 = 2 个 hanime1 请求）：两个候选均 `blocked`（HTTP 403、`Cloudflare challenge`、`Attention Required`、`egressOk=true`）；E-Hentai 0 次请求；另 1 次手工 `curl` 确认原始响应 403 + `cf-mitigated: challenge` + `Just a moment...`。
  - 扫描全部节点并自动固定（通用目标 `https://api.ipify.org?format=json`）：36 个唯一域名 → 12 个自动固定最低延迟可用 IP，12 个池内无可用，12 个无 A 记录；hosts 写入 12 条、选中节点出口与固定 IP 一致。
  - 自动模式：间隔 999 被钳制为 60，设为 1 后定时巡检自动触发（keep 12）；把固定 IP 改成不可用 `192.0.2.123` 后，定时/立即巡检先复测确认再切换（缓存候选/重扫）到可用 IP 并热重载（`lastSwitchFrom` / `lastSwitchReason` 正确）；重启后 `auto.enabled/intervalMinutes`、12 条固定与切换元数据保持。
  - 手动固定/取消固定：来源 `manual`，巡检跳过手动项（checked 11 auto pin）；取消后 hosts 移除、自动固定保持；关闭自动模式后 65 秒内不再巡检且固定保持。
  - UI：`#/exit-ip` 页面新控件/文案正常渲染，控制台 0 错误。
  - 测试结束已清空 dev pin、删除测试预设文件并把 `exit-ip-pins.json` 还原为 `{ "pins": {} }`。
- 完整命令、数据与限制见 [docs/exit-ip-picker.md](docs/exit-ip-picker.md)。

## 已知限制

- 固定按节点域名生效（同域名的节点一起生效）；固定、切换与取消固定都会热重载一次主内核，只快照恢复 `Selector` 组。
- 扫描会对每个候选 IP 各请求一次探测目标与 `api.ipify.org`，不要频繁扫描；全节点自动扫描（36 个域名）约 3 分钟、数百次 ipify 请求；真实站点仅建议小规模验证。
- 出口池发现只查 IPv4 A 记录，没有 A 记录或使用其他权威 DNS 的域名会返回空池（E2E 中 36 个域名有 12 个无 A 记录、12 个 CDN 域名池内无可用出口）。
- 自动模式仅在应用运行时生效；关闭后停止巡检但保留已有固定；手动固定优先于自动（自动扫描跳过、巡检不切换）。
- 切换后热重载失败会回滚整份 pin 记录（含元数据），原 pin 不丢；日志写入 `appLogger`（`[exitIp]` 前缀）。
- 目前只在 Windows x64 上实测与打包（CI 也只构建 Windows x64）；macOS / Linux 未验证。
- 自动更新只认本 fork 的 Releases（标签必须为 `v<version>`，且与 `latest.yml` 里的版本一致）。
- Android 端（fork CMFA，把 dns / probe / 自动巡检算法移植到 Kotlin / Go）留到下一轮按同规格移植；本轮只做 Windows 版。
- 与原版 Clash Party 同时运行的问题见上文。

## 与上游同步

```powershell
git fetch upstream
git rebase upstream/smart_core
```

本分支的改动集中在 `src/main/exitIp/`、`src/shared/exitIp*.ts`、`src/renderer/src/pages/exit-ip.tsx` 与侧栏注册、`src/main/core/factory.ts` 里的一处合并调用、`src/main/index.ts` 里的自动巡检调度初始化，以及 fork 身份（`electron-builder.yml`、`package.json`、`src/main/utils/dirs.ts`、`src/main/resolve/autoUpdater.ts`）和 `.github/workflows/build.yml`，冲突面较小。

## 许可证与说明

代码沿用上游 [GPL-3.0](./LICENSE)，保留原 `LICENSE` 与版权声明；本分支的改动同样以 GPL-3.0 发布。提交或分发时不要包含任何订阅 URL、token、`%APPDATA%` 里的配置或 `exit-ip-pins.json`。本工具仅供合法的个人或研究用途，请遵守所在地法律与网站条款。

上游项目：[mihomo-party-org/clash-party](https://github.com/mihomo-party-org/clash-party) · 上游文档：[clashparty.org](https://clashparty.org) · 本分支版本与下载见 [Releases](https://github.com/fdvecbtwdh/MihomoExit/releases)。
