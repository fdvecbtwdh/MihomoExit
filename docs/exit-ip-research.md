# 出口 IP 选择：原型实测与设计依据

> 文档导航：[MihomoExit README](../README.md) › `docs/` › [出口 IP 选择](exit-ip-picker.md) › **原型实测**

来源：原型工具 `Ehentai-Node-Checker`（已实测通过，规格见其 `SPEC.md`、`README.md`）。本文记录原型阶段的实测结论，
当前实现（MihomoExit 出口 IP 功能）与原型的对应关系见文末。

## 1. 现象

- 订阅里部分节点（如 tuic）的 uuid / password / port / sni 完全相同，只有 `server` 域名不同。
- 节点 `server` 域名由权威 DNS（alidns：`vip7.alidns.com` / `vip8.alidns.com`）轮询返回出口 IP 池中的一个 IP。
- 实测池大小（每个域名直接查权威 DNS 60–80 次，或 500 次验证饱和）：

  | 节点                                                   | 出口池                             |
  | ------------------------------------------------------ | ---------------------------------- |
  | `🇺🇸美国-A(通用)`、`🇺🇸美国-C(通用)`                     | 同一组 7 个 IP                     |
  | `🇯🇵日本-A(通用)`                                       | 7 个                               |
  | `🇯🇵日本-S(通用)`、`🇭🇰香港-A(通用)`、`🇸🇬新加坡-A(通用)` | 各 8 个                            |
  | `❇️射手座-A(通用)`                                     | 9 个                               |
  | `🇺🇸美国-V(通用)`、`🇺🇸美国-X(通用)`                     | `server` 直接是 IP，固定出口，无池 |

- 池里每个 IP 是独立出口服务器，出口 IP 就是它自己（经 `api.ipify.org` 校验一致）。
- E-Hentai 按出口 IP 封禁：HTTP 200，正文约 240 字节：
  `This IP address has been temporarily banned due to an excessive request rate. ... The ban expires in X hours and Y minutes`
- 同一节点名在不同内核进程/会话可能落到池里不同 IP（DNS 轮询 + 会话粘性）；主 Clash 的节点会话是持久的（切走再切回同一出口 IP）。

## 2. 固定到指定出口 IP 的方案

### 2.1 `hosts` 映射 + 重载配置（当前采用）

在配置顶层 `hosts` 加 `<节点 server 域名>: <固定 IP>`，再 `PUT /configs?force=true`（body `{"path": "<配置绝对路径>"}`）重载主内核。

- `hosts` 对节点域名解析生效（mihomo 实测）；控制器 `GET /dns/query?...&type=A` 不受 `hosts` 影响
  （mihomo v1.19.35 实测），不能用它判断固定是否生效，需经代理端口请求 `https://api.ipify.org?format=json` 校验实际出口。
- 重载后代理组选择会重置，需要重载前快照所有 `Selector` 组的 `now`（`GET /proxies`），重载后在需要时用
  `PUT /proxies/{group} {"name": now}` 恢复。
- 外部客户端自己重载配置/更新订阅/重启后会丢失 `hosts`；因此 fork 客户端在**生成运行时配置时**写入 `hosts`，
  订阅更新/重载/重启后都会自动重建。

### 2.2 节点变体（备选，未作为运行时方案）

克隆节点（只改 `name` + `server=IP`）作为独立节点直接选中，可多 IP 并存。当前实现只在**临时探测内核**里使用这种克隆，
不向主配置添加变体节点。

## 3. 出口池枚举（原型实测 1 秒级）

1. DoH `https://dns.alidns.com/resolve?name=vip7.alidns.com&type=A`（及 `vip8`）获取权威 NS 地址；
2. 用 Python 标准库构造 DNS A 查询报文，UDP 直发 NS 的 53 端口，连续发 60–80 次（约 1 秒）收集全部 A 记录，即出口池；
3. 不足时用 DoH 递归查询补充。

参考实现：`egress.py`（`build_dns_query` / `parse_dns_response` / `discover_pool` / `_udp_collect`）。

## 4. 并行出口探测（原型实测）

- 起一个**临时 mihomo 核心**（当前配置副本，去掉端口/TUN/外部控制器等，加 `listeners`）；每个候选 IP 克隆一个节点
  （`ehn-ip-<i>`，`server=IP`）并配一条 listener（`type: mixed`、`listen: 127.0.0.1`、`port: <空闲端口>`、`proxy: 克隆名`）。
- 线程池经各自端口并行探测：`https://e-hentai.org/` + `https://api.ipify.org?format=json`（校验实际出口 == 候选 IP）。
- 实测 7 个 IP 并行 5.2 秒出结果；mihomo `listeners.proxy` 支持节点名/组名。

### 原型判定分类（e-hentai 探针）

- `banned`：HTTP 200 且正文含 `temporarily banned` / `excessive request rate` / `excessive pageloads`（在 ok 之前判断），
  可提取 `The ban expires in …`。
- `blocked`：403/429、`cf-mitigated: challenge`、503 + cloudflare，或正文含 `just a moment` / `attention required` /
  `cf-chl` / `challenge-platform`。
- `ok`：HTTP 200–399 且正文含 `e-hentai`。
- `timeout` / `failed`：网络异常分类。

参考：`ehentai_probe.py`。

## 5. 主核心流水线探测（原型可选方案，当前未采用）

mihomo 在客户端发起 `CONNECT` 时按当前分组选中的节点选路，连接建立后切换选中节点不影响在途连接。因此可：

`PUT /proxies/{group}` 切节点（约 16ms）→ 等约 0.08 秒 → 后台线程发起探测 → 立即切下一个（并发上限 8）；
全部发起后恢复原节点。原型实测 33–34 个节点约 13 秒，33 节点中 11 ok / 22 banned。

参考：`service.py`（`_serial_flow`）。当前实现未用这个方案：单节点/全节点扫描与巡检都在临时内核里按候选 IP 克隆探测，
不改主内核选中的节点（只在热重载后恢复 Selector）。

## 6. 原型用到的 Clash Party 接口（当前实现不使用）

- MCP：`http://127.0.0.1:28765/mcp`（Bearer token 在 Clash Party 的 `config.yaml` 里），工具如 `get_state`、
  `list_proxy_groups`、`list_group_members`、`list_rules`、`select_proxy` 等。
- 控制器：Windows 命名管道 `\\.\pipe\MihomoParty\mihomo-admin-<user>-<pid>` 或 HTTP 控制器；支持 `/version`、`/configs`、
  `/proxies`、`/rules`、`/dns/query`、`PUT /configs?force=true`、`PUT /proxies/{group}`。

参考：`clash_controller.py`、`clash_mcp.py`。MihomoExit 通过自身 IPC（渲染进程 → 主进程）和自身内核的控制器接口调用，
不调用原版 Clash Party 的 MCP，也不连接原版的 `mihomo-admin-*` 命名管道。

## 与当前实现的对应

| 原型（`Ehentai-Node-Checker`）                    | 当前实现（MihomoExit）                                                                                                                                                |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `egress.py` 的 DNS 构造/解析、`discover_pool`     | `src/main/exitIp/dns.ts`（DoH 查 NS + UDP 收集，最多 80 次/约 10 秒，DoH 补充 3 次；仅 IPv4）                                                                         |
| `build_egress_config`、`parallel_runner.py`       | `src/main/exitIp/config.ts` + `runner.ts`（临时内核、克隆节点、mixed listener、并发探测、清理）                                                                       |
| `ehentai_probe.py` 分类                           | `src/main/exitIp/probe.ts` + `src/shared/exitIp.ts`：顺序不变（banned → blocked → ok），新增 Cloudflare 通用检测、`okStatuses`、`followRedirects`、hanime1 与通用预设 |
| `service.py` 主核心流水线                         | 未采用；`src/main/exitIp/service.ts` 用临时内核探测，单节点扫描/全节点自动扫描/定时巡检都走同一套候选探测                                                             |
| `hosts` + `PUT /configs` 重载（原型脚本手动执行） | `src/main/exitIp/pins.ts` + `src/main/core/factory.ts` 在生成配置时合并 `hosts`，`service.ts` 热重载并恢复 Selector、失败回滚                                         |
| `clash_controller.py` / `clash_mcp.py`            | 不用 MCP；`service.ts` 经 IPC 与自身内核的 `mihomoApi` 控制器（进程内命名管道 / HTTP）工作，不连接原版 Clash Party 的 `mihomo-admin-*` 管道                           |
| 无（原型只有 e-hentai 探针与手动流程）            | 新增自定义预设 `presets.ts`、快捷生成 `inspectExitIpTargetUrl`、自动选优/巡检决策 `shared/exitIpAuto.ts`、自动定时调度                                                |
