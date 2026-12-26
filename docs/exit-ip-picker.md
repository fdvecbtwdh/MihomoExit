# 出口 IP 选择（Exit IP Picker）

MihomoExit 在 [Clash Party](https://github.com/mihomo-party-org/clash-party)（mihomo-party-org/clash-party，v2.0.6，GPL-3.0）
基础上新增的功能：当节点 `server` 是域名、且该域名会轮询到多个出口 IP 时，枚举这个出口 IP 池，
并行探测每个出口 IP 的状态，并把挑中的出口 IP 固定下来（写入运行时配置的 `hosts`）。

## 功能

侧边栏新增「出口 IP」页面（路由 `/exit-ip`）：

- 选择节点：列出当前运行时配置里的所有节点（`server` 是域名的排在前面；`server` 直接是 IP 的节点没有出口池，会给出提示）。
  默认选中主策略组当前选中的节点。
- 扫描出口 IP：枚举所选节点域名的出口 IP 池 → 临时启动一个 mihomo 内核 → 为每个候选 IP 克隆节点并开一个
  本地 mixed 监听端口 → 并行探测每个候选 IP：
  - `https://e-hentai.org/`（默认预设）或自定义 URL
  - `https://api.ipify.org?format=json` 校验实际出口 IP 是否等于候选 IP
- 结果表：出口 IP / 出口校验（✓ 出口 IP 一致 / ✗ 实际 IP / ✗ 校验失败）/ 延迟 / 探测结果（可用 · 被限流 · 被拦截 · 超时 · 不通）/ 操作（固定）。
- 固定：把 `hosts: { <节点域名>: <出口 IP> }` 写进**运行时配置生成阶段**，再热重载主内核并恢复各 Selector 组原先选中的节点。
  固定记录保存在应用数据目录的 `exit-ip-pins.json`，订阅更新、配置重载、内核重启后会自动重建。
- 固定状态：列出所有固定记录，展示生效状态（通过本地 mixed 端口实际请求 `api.ipify.org` 对比固定 IP；当前没有选中
  使用该域名的节点时显示「未校验」），可单独「取消固定」或「取消全部固定」。
- 探测目标：
  - `E-Hentai（默认）`：封禁/限流关键词 `temporarily banned` / `excessive request rate` / `excessive pageloads`，
    正常页面关键词 `e-hentai`，拦截关键词 `just a moment` / `attention required` / `cf-chl` / `challenge-platform`。
  - `自定义 URL`：可填 URL、限流/封禁关键词、正常页面关键词（逗号分隔）。拦截规则复用通用判定
    （403/429、`cf-mitigated: challenge`、503 + Cloudflare、挑战页关键词）。
- 超时（3–30 秒，默认 8）与并发数（1–16，默认 8）可调。

上游原有功能（订阅、策略组、规则、TUN、覆写、Sub-Store 等）没有改动。

## 原理

与原型 `Ehentai-Node-Checker`（`egress.py` / `parallel_runner.py` / `ehentai_probe.py`，见 `docs/exit-ip-research.md`）一致：

1. **出口池发现**（`src/main/exitIp/dns.ts`）
   - DoH `https://dns.alidns.com/resolve?name=vip7.alidns.com&type=A`、`vip8` 拿权威 NS 的 IP；
   - 用 `dgram` 直接向 NS 的 53 端口连续发 DNS A 查询（最多 80 次 / 约 10 秒，单个 NS 连续失败 3 次跳过）收集 A 记录；
   - 结果不足 2 个时再用 DoH 递归查询补充（最多 3 次）。
2. **临时核心并行探测**（`src/main/exitIp/runner.ts` + `config.ts` + `probe.ts`）
   - 复制当前运行时配置，删掉主内核字段（端口、外部控制器、listeners、secret、tun 等），
     为每个候选 IP 克隆节点（只改 `name` 和 `server`，名字用 `__exit_ip_<i>` 避免冲突），
     每个克隆节点配一条 `listeners`（`type: mixed`、`listen: 127.0.0.1`、随机空闲端口、`proxy: 克隆名`）；
   - 在临时目录（链接 `work` 目录里的 geo 数据）起 `mihomo`（`extra/sidecar`，与主内核同一份可执行文件），
     等所有监听端口就绪后并发探测（`undici` 的 `ProxyAgent` 经 `127.0.0.1:<port>` 请求目标站点与 ipify）；
   - 结束/取消/异常时终止临时内核并删除临时目录；不切换主内核的节点选择。
3. **判定**（`src/main/exitIp/probe.ts`，纯函数 `classifyExitIpResponse` / `classifyExitIpError`）
   - `banned` 最先判断（封禁页也是 HTTP 200）；然后 `blocked`（403/429、`cf-mitigated: challenge`、503+cloudflare、挑战页）；
     再判 `ok`（2xx/3xx 且正文含正常关键词）；其余 `failed`；超时类异常记 `timeout`。
4. **固定**（`src/main/exitIp/pins.ts` + `src/main/core/factory.ts`）
   - `exit-ip-pins.json`：`{ "pins": { "<域名>": "<IP>" } }`，位于应用数据目录（打包版 `%APPDATA%\MihomoExit\exit-ip-pins.json`，
     开发版 `%APPDATA%\mihomoexit-dev\exit-ip-pins.json`）；
   - `factory.ts` 的 `generateProfileUnlocked` 在写出运行时配置（`work/config.yaml`）前调用
     `applyExitIpPinsToProfile`，把 pin 合并进 `hosts`（保留订阅/受控配置里已有的 `hosts`，同名条目 pin 优先）；
   - 因为每次生成运行时配置都会合并，订阅更新、切换订阅、热重载、内核重启后固定都会自动重建——这是自研/自有客户端相对
     「外部重载一份 pinned 配置」的原型方案的主要优势；
   - 固定/取消固定后调用 `mihomoHotReloadConfig()` 热重载主内核；重载前快照所有 `Selector` 组的 `now`，重载后只恢复发生变化的组；
     重载失败会回滚 pin 记录并返回错误。
5. **生效状态**（`src/main/exitIp/service.ts`）
   - 与原型结论一致：控制器 `/dns/query` 不受 `hosts` 影响，不能用它判断固定是否生效；
     这里改为：只有当某个 Selector 组当前选中的节点 `server` 正好是该固定域名时，才经主内核的 mixed 端口请求
     `api.ipify.org`（10 秒缓存）与固定 IP 比对：一致 → 生效中；不一致/请求失败 → 未生效；没有选中使用该域名的节点 → 未校验。

## 代码改动

新增：

- `src/shared/exitIp.ts`：主进程与渲染进程共用的类型、默认 E-Hentai 探测目标、纯函数（目标归一化、超时/并发钳制）。
- `src/main/exitIp/config.ts`：域名/IP 校验、从运行时配置提取节点和策略组、生成临时探测配置、合并 `hosts`。
- `src/main/exitIp/dns.ts`：DNS 报文构造/解析、DoH、UDP 轮询发现出口池。
- `src/main/exitIp/probe.ts`：经本地 mixed 端口探测目标站点并分类、ipify 出口校验。
- `src/main/exitIp/runner.ts`：空闲端口分配、临时 mihomo 内核启动/就绪等待/清理、并发探测。
- `src/main/exitIp/pins.ts`：`exit-ip-pins.json` 读写与合并进运行时配置。
- `src/main/exitIp/service.ts`：快照、扫描任务、取消、固定/取消固定（含 Selector 快照恢复与回滚）、生效状态。
- `src/renderer/src/pages/exit-ip.tsx`：出口 IP 页面。
- `src/renderer/src/components/sider/exit-ip-card.tsx`：侧边栏卡片。
- 单测：`src/shared/exitIp.test.ts`、`src/main/exitIp/{config,dns,probe,pins}.test.ts`。

修改：

- `src/main/core/factory.ts`：生成运行时配置时合并出口 IP 固定的 `hosts`。
- `src/main/utils/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/utils/ipc.ts`：新增 IPC
  `exitIpSnapshot` / `exitIpScan` / `exitIpCancelScan` / `exitIpPin` / `exitIpUnpin`。
- `src/main/utils/dirs.ts`：`exitIpPinsPath()`；未打包运行的数据目录改为 `%APPDATA%\mihomoexit-dev`，与 Clash Party 正式版隔离。
- 侧边栏接入：`src/shared/types.d.ts`、`src/shared/appConfig.ts`、`src/renderer/src/utils/sider.ts`、
  `src/renderer/src/components/sider/sider-cards.tsx`、`src/renderer/src/components/settings/sider-config.tsx`、
  `src/renderer/src/routes/{index,route-pages}.tsx`。
- 语言包：`zh-CN` / `en-US` / `zh-TW` 增加 `exitIp.*` 与 `sider.cards.exitIp`。
- fork 身份：`electron-builder.yml`（`appId: org.mihomoexit.app`、`productName: MihomoExit`、安装包文件名 `mihomoexit-*`）、
  `package.json`（`productName: MihomoExit`）、`src/main/resolve/autoUpdater.ts`（更新源改为 fork 仓库，避免把上游 Clash Party 装回来）。
- 测试更新：`src/main/core/factory.test.ts`（mock pins 模块）、`src/main/utils/dirs.test.ts`、`src/main/resolve/autoUpdater.test.ts`。

## 构建与运行（Windows）

```powershell
# 依赖（Node 24 + pnpm 11.8.0；prepare 会从 GitHub 下载 mihomo sidecar、geo 数据等）
pnpm install

# 开发运行（数据目录 %APPDATA%\mihomoexit-dev，与正式版 Clash Party 隔离）
pnpm dev

# 检查（与上游 git 钩子一致）
pnpm run format:check
pnpm run lint:check
pnpm run typecheck
pnpm test

# 打包安装包 / 免安装版
pnpm build:win
```

> 注意：未打包开发运行时 `configureAppPaths()` 会强制把数据目录设为 `%APPDATA%\mihomoexit-dev`；
> 打包后的 MihomoExit 使用 `%APPDATA%\MihomoExit`。两者都不会读写 `%APPDATA%\mihomo-party`（Clash Party 正式版）。

使用：把订阅导入 MihomoExit（或把现有 profile YAML 复制到自己的数据目录），打开侧边栏「出口 IP」→ 选节点 →
「扫描出口 IP」→ 在结果里挑「可用 + ✓ 出口 IP 一致」的 IP 点「固定」→ 面板里显示「生效中」即已生效；「取消固定」恢复轮询。

## 已知限制 / 注意事项

- `hosts` 按节点域名生效：固定了某域名后，所有使用该域名的节点都会解析到固定 IP；若订阅里多个节点共用同一域名，固定对它们同时生效。
- 固定后主内核会热重载一次（短暂断开现有连接），重载后自动恢复各 Selector 组的选中节点。
- 如果订阅/受控配置本身写了同名 `hosts` 条目，固定期间以 pin 为准；取消固定后恢复原条目。
- 扫描时临时核心与主内核共用同一份 mihomo 可执行文件；每次扫描会对每个候选 IP 请求目标站点 1 次 + ipify 1 次，不要频繁扫描。
- 自动更新源已指向 fork 仓库（`fdvecbtwdh/MihomoExit`），由 `.github/workflows/build.yml` 的自动构建发布 `v<version>` Release；还没发过 Release 时「检查更新」会失败（不会把上游版本装回来）。
- 上游更新同步：`git fetch upstream && git rebase upstream/smart_core`（fork 的改动集中在 `src/main/exitIp/`、`src/shared/exitIp.ts`、
  页面与侧边栏注册，以及 `factory.ts` 的一处合并调用，冲突面较小）。
- 许可证：上游 Clash Party 为 GPL-3.0，本 fork 同样以 GPL-3.0 发布，保留原 `LICENSE` 与版权声明。
- 分发/提交时不要包含任何订阅 URL、token、`%APPDATA%` 里的配置或 `exit-ip-pins.json`。
- Android（第二阶段计划）：fork `MetaCubeX/ClashMetaForAndroid`（Kotlin + Go/mihomo 内核），把 `dns.ts` / `probe.ts` 的算法移植到
  Kotlin/Go，通过覆写/生成配置写入 `hosts` 实现固定，UI 在 Android 客户端新增同样页面。本机缺 Go/CMake/NDK/JDK17，未在本轮进行。
- 与原版 Clash Party 共存：原版以管理员身份运行时，其 `mihomo.exe` 是高权限进程；上游的启动前检查（`ensureNoHighPrivilegeCore`）
  会让非管理员启动的 MihomoExit 弹出「检测到高权限内核」并退出/要求以管理员重启，上游的 Windows 管道清理（`cleanupWindowsNamedPipes`）
  也会把路径读不到的高权限 mihomo 当作自己的旧内核去结束。作为替代客户端单独安装使用时没有这个问题；同时运行两个客户端时
  建议先退出原版（或同样以管理员运行，但会触发上面的清理逻辑）。二期可把这两处改为只认本应用安装路径下的内核。

## 验证记录（2026-12-26，Windows 本机）

工具链：Node v24.18.0、pnpm 11.8.0（`npm i -g pnpm@11.8.0`）、Electron 43.10.1（`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 下载）、
JDK 25；`extra/sidecar` 与 `extra/files` 由 `scripts/prepare.mjs` 下载（本机 GitHub 下载较慢时也可从已安装的 Clash Party
`resources/` 复制同一批 mihomo sidecar / geo 数据）。

| 检查               | 命令                                                                                                                                                                                      | 结果                                                                                                                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新模块单测         | `pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts`                                                                                                                          | 5 个文件 31 个用例全过                                                                                                                                                                                                                         |
| 相关单测           | `pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts src/main/core/factory.test.ts src/main/utils/dirs.test.ts src/main/resolve/autoUpdater.test.ts src/preload/index.test.ts` | 9 个文件 53 个用例全过                                                                                                                                                                                                                         |
| 格式 / lint / 类型 | `pnpm run format:check`、`pnpm run lint:check`、`pnpm run typecheck`                                                                                                                      | 全部通过（退出码 0）                                                                                                                                                                                                                           |
| 渲染层与主进程构建 | `pnpm exec electron-vite build`                                                                                                                                                           | 通过（`out/main`、`out/preload`、`out/renderer` 生成）                                                                                                                                                                                         |
| 全量单测           | `pnpm exec vitest run`                                                                                                                                                                    | 只有 2 个与本改动无关的 Windows 符号链接权限用例失败（`src/main/mcp/agents.test.ts` 的 symlink 用例、`src/main/utils/app-info/linux.test.ts` 的 symlink 用例，`EPERM: operation not permitted, symlink`，本机未开管理员/开发者模式）；其余通过 |

端到端实测（本机真实 mihomo 内核 + 从现有 Clash Party 只读复制到隔离数据目录 `%APPDATA%\mihomoexit-dev` 的 profile，未写回原目录、未入库）：

- 测试构建：`pnpm exec electron-vite build` 后运行 `node_modules/electron/dist/electron.exe . --remote-debugging-port=9333`。
  因为本机原版 Clash Party 以管理员运行，本地测试时仅在生成物 `out/main/index.js` 里临时跳过 `checkHighPrivilegeCore`
  并停用 `cleanupWindowsNamedPipes`（**仅本地测试构建**，源码未改），避免干扰原版；核心端口 `17890/17891/17892`，数据目录 `%APPDATA%\mihomoexit-dev`。
- 通过 CDP 驱动界面与 IPC（脚本在临时目录，不在仓库内）：
  1. 打开 `/exit-ip` 页面：标题「出口 IP 选择」、节点下拉（71 个节点）、探测目标、超时/并发、扫描按钮、固定状态面板均渲染；
  2. 主策略组 `🚀 节点选择` 切到 `🇲🇾马来-A(通用)`（server 域名 `hkv6c.…demo-chat-airport.com`），快照 `defaultNode` 解析为该节点；
  3. 点击「扫描出口 IP」：页面显示 `扫描中 …`，约 4–5 秒完成，结果 `完成：可用 1 · 被限流 7 · 被拦截 0 · 超时 0 · 不通 0`，池 8 个 IP：
     `172.197.201.219` / `172.197.203.152` / `85.211.196.0` / `48.198.72.225` / `85.211.240.74` / `35.73.194.226` / `35.73.65.230` / `48.198.74.45`，
     8 个 IP 的 ipify 出口校验全部一致（`egressOk=true`）；被限流的 7 个带 ban expires 详情；
  4. 在结果表点可用 IP `85.211.240.74` 的「固定」：`exit-ip-pins.json` 写入 `{ "<域名>": "85.211.240.74" }`，
     `work/config.yaml` 的 `hosts` 出现 `hkv6c.…: 85.211.240.74`，热重载后 `🚀 节点选择` 仍为 `🇲🇾马来-A(通用)`（Selector 快照恢复成功），
     固定状态显示「生效中 · 实际出口 85.211.240.74」；不经快照缓存、直接经 `127.0.0.1:17890` 请求 `https://api.ipify.org?format=json`
     得到 `85.211.240.74`，与固定 IP 一致（固定前同一端口出口为 `48.198.74.45`）；
  5. 在固定列表点「取消固定」：`exit-ip-pins.json` 变为 `{"pins":{}}`，`work/config.yaml` 中的 pin hosts 条目消失，
     实际出口回到 `48.198.74.45`，Selector 仍为 `🇲🇾马来-A(通用)`；页面显示「未固定任何出口 IP」；
  6. 自定义探测目标（`https://api.ipify.org?format=json`，`okKeywords: ["ip"]`）扫描同样完成：8/8 可用、出口校验一致，验证通用探针路径。
