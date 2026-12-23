# pi-codebuddy-oauth

[![npm version](https://img.shields.io/npm/v/@tychenjiajun/pi-codebuddy-oauth.svg)](https://www.npmjs.com/package/@tychenjiajun/pi-codebuddy-oauth)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![pi-package](https://img.shields.io/badge/pi-package-purple.svg)](https://pi.dev/packages/@tychenjiajun/pi-codebuddy-oauth)

![pi-codebuddy-oauth preview](https://raw.githubusercontent.com/tychenjiajun/pi-codebuddy-oauth/main/assets/preview.png)

为 [CodeBuddy](https://www.codebuddy.cn)（腾讯 IOA 编程助手）提供 [Pi](https://github.com/earendil-works/pi) 扩展，把 CodeBuddy 作为 **OpenAI 兼容 HTTP provider** 接入 Pi。

**Pi extension** that registers CodeBuddy (Tencent IOA) as an OpenAI-compatible HTTP provider in pi — OAuth login or API-key auth, no CLI subprocess.

```bash
pi install npm:@tychenjiajun/pi-codebuddy-oauth
```

📦 画廊页面：[pi.dev/packages/@tychenjiajun/pi-codebuddy-oauth](https://pi.dev/packages/@tychenjiajun/pi-codebuddy-oauth) · 扩展文档：[pi.dev/docs/latest/packages](https://pi.dev/docs/latest/packages)

与 [pi-codebuddy-sdk](https://github.com/RealAlexandreAI/pi-codebuddy-sdk)（spawn `codebuddy` CLI 子进程 + MCP bridge）不同，本扩展走**轻量 HTTP 直连**（`/v2/chat/completions`）：协议栈复用 pi-ai 内置 `openai-completions`，扩展只负责鉴权、模型发现、动态头注入与瞬时故障重试。无 CLI 依赖、无子进程、无会话文件管理。

> **oh-my-pi (omp) fork** — this repository is a fork of [tychenjiajun/pi-codebuddy-oauth](https://github.com/tychenjiajun/pi-codebuddy-oauth) (tag `v0.1.16`, MIT) with patches for [oh-my-pi](https://github.com/can1357/oh-my-pi) (`omp`):
> - Registers a custom `codebuddy-completions` API and streams through pi-ai's `streamSimple` imported from `@earendil-works/pi-ai/compat` (omp aliases that subpath to its bundled extension view, which also exports `streamSimple`).
> - Uses CodeBuddy CLI client identity (`X-IDE-Type/Name: CLI`, version `2.191.3`) so `/v3/config` returns the full CLI roster (26 chat models) instead of the 2-model VSCode `craft` subset.
> - Defaults to the international endpoint `https://www.codebuddy.ai`; set `CODEBUDDY_NETWORK=internal` for the China endpoint (`copilot.tencent.com`).
> - Trusts `supportsReasoning` from the model catalog and filters out non-chat models.
>
> Install for omp:
> ```bash
> omp plugin install github:thoitiettxl-cyber/omp-codebuddy-oauth
> # or from a checkout: omp plugin link .
> ```
> Then run `omp login codebuddy` (or `/login` in omp) and pick a model with `--model codebuddy/<id>` or `/model`.

## 特性

- **OAuth 登录** — Pi 原生 `/login` 流程接入 IOA：`/v2/plugin/auth/state` → 浏览器 → 轮询 token。token 刷新由 Pi 双检锁托管（5 分钟 skew 预刷新）。
- **API Key 登录** — 设置 `CODEBUDDY_API_KEY`（`ck_xxx`）即可，无需浏览器。
- **自动模型发现** — 调用 `GET /v3/config` 提取 craft agent 模型列表（5 分钟 TTL 缓存 + 单飞；登录后自动触发）。
- **401/403 中途刷新重试** — 流式请求中 token 失效时自动刷新并重试一次（15 秒冷却防抖）。
- **瞬时 400（code 11133）自动重试** — CodeBuddy 网关偶发把上游瞬时校验失败包装成 HTTP 400 `{"code":11133}` 返回；拦截器按 **1s → 4s → 10s → 25s** 退避幂等重发（最多 4 次，总等待 ≤40s），其他 400 原样透传。
- **session 级 `X-Conversation-ID` 稳定化** — 同一 Pi session 复用同一 conversation id，提升上游 prompt cache 命中率（compaction 时淘汰）。
- **环境自动切换** — 默认国内端点（`copilot.tencent.com`），`CODEBUDDY_NETWORK=internet` 切国际（`www.codebuddy.ai`），`CODEBUDDY_ENDPOINT` 覆盖完整 URL。

## 安装

```bash
pi install npm:@tychenjiajun/pi-codebuddy-oauth
```

或本地路径开发调试：

```bash
pi install /path/to/pi-codebuddy-oauth
```

重启 `pi`，然后 `/model` → 选 `codebuddy/...`。

## 登录

**方式 1 — OAuth（推荐）**：

```
/login codebuddy
```

按提示在浏览器完成 IOA 登录，token 自动持久化。

**方式 2 — API Key**：

```bash
export CODEBUDDY_API_KEY=ck_xxx
```

![pi-codebuddy-oauth demo](https://raw.githubusercontent.com/tychenjiajun/pi-codebuddy-oauth/main/assets/demo.gif)

## 环境变量

| 变量 | 默认 | 作用 |
| ---- | ---- | ---- |
| `CODEBUDDY_ENDPOINT` | _(空)_ | 完整 base URL 覆盖，优先级最高 |
| `CODEBUDDY_NETWORK` | `internal` | `internal`/`ioa` → 国内端点；其他 → 国际端点 |
| `CODEBUDDY_AUTH` | `auto` | `auto` / `oauth` / `api` |
| `CODEBUDDY_API_KEY` | _(空)_ | API Key（`ck_xxx`），`auto` 模式下隐含启用 API Key 模式 |
| `CODEBUDDY_MODEL` | _(空)_ | 强制覆盖请求体 `model` |
| `CODEBUDDY_STABLE_CONVERSATION` | `1` | `0` 关闭 session 级 conversation-id 稳定化 |
| `CODEBUDDY_CONVERSATION_MAP_MAX` | `1000` | session → conversationId LRU 容量 |
| `CODEBUDDY_TENANT_ID` / `CODEBUDDY_ENTERPRISE_ID` / `CODEBUDDY_USER_ID` | _(从 JWT 提)_ | 覆盖自动提取的身份头（仅 OAuth 模式） |

## 架构

```
Pi agent
  │ modelRuntime.streamSimple（auth 解析 / 凭据刷新）
  ▼
streamSimple wrapper（src/stream.ts）
  │ 注入 CLI 对齐请求头（X-Conversation-ID 稳定化 / B3 / traceparent / baggage …）
  │ 注入自定义 fetch
  ▼
auth-fetch 拦截器（src/auth-fetch.ts）
  │ 认证头注入（oauth: Bearer + 租户身份头 / api: Bearer + X-API-Key）
  │ 401/403 → 刷新 token 重试一次
  │ 400+11133 → 1s/4s/10s/25s 幂等重发
  ▼
${server}/v2/chat/completions   （协议栈：pi-ai openai-completions）
```

token 的过期预检与刷新由 Pi 原生托管（`oauth.refreshToken`，5 分钟 skew + 双检锁，自动持久化到 Pi 凭据存储）；扩展维护一份独立快照（`~/.pi/agent/codebuddy-auth.json`）供请求期读取，流中途 401 时快照兜底刷新。

| 模块 | 来源 |
| ---- | ---- |
| `auth-flow.ts` / `auth-state.ts` / `jwt.ts` / `headers.ts` / `lru.ts` / `fetch-json.ts` | 平移自 [opencode-codebuddy-oauth](https://github.com/minglo/opencode-codebuddy-oauth) |
| `models.ts` | 平移 + 转换为 Pi `ProviderModelConfig` |
| `auth-fetch.ts` | 平移改造：删 SSE 缓冲与预刷新（Pi 原生托管） |
| `index.ts` / `stream.ts` | 新写：Pi extension 接线 |
| `model-cache.ts` | 新写：持久化模型列表，消除启动期发现竞态（见下） |

### 模型列表缓存

模型发现（`GET /v3/config`）是异步的，而会话恢复走同步路径。若会话在发现返回前恢复，
`codebuddy/<具体模型>` 尚未注册，pi 会报
`Warning: Could not restore model codebuddy/xxx (model no longer exists)` 并回落到 `auto`。

为此，扩展把上次成功发现的模型落盘到 `~/.pi/agent/codebuddy-models-cache.json`，
启动时先同步以缓存为种子注册，再等网络发现刷新缓存。缓存只影响「首个可见模型集合」的时机，
不替代网络发现：发现失败时仍回落到已缓存列表或 `auto`。

刻意不写入 `models.json`：codebuddy 是扩展注册的 provider，鉴权由 `auth-fetch` 拦截器注入
（自定义 `streamSimple`）。在 `models.json` 声明同 id 的原生 provider 会产生 baseUrl/api
双重定义并绕过拦截器，也会与 pi-model-manager 的跨进程锁相互干扰。

## 常见问题（FAQ）

### 需要先安装 codebuddy CLI 吗？

不需要。本扩展走轻量 HTTP 直连（`/v2/chat/completions`），无 CLI 依赖、无子进程、无会话文件管理，装完 `pi` 重启即可用。

### pi-codebuddy-oauth 和 pi-codebuddy-sdk 有什么区别？

pi-codebuddy-sdk 通过 spawn `codebuddy` CLI 子进程 + MCP bridge 接入；本扩展是纯 HTTP 直连，鉴权由 `auth-fetch` 拦截器注入，协议栈复用 pi-ai 内置 `openai-completions`。

### 如何登录 CodeBuddy？OAuth 失败怎么办？

推荐 `/login codebuddy` 走浏览器 OAuth；不想开浏览器就设置 `CODEBUDDY_API_KEY=ck_xxx`。OAuth 拿不到 token 时可切 API Key 模式，或用 `CODEBUDDY_NETWORK` 切换国内/国际端点。

### 这个包在哪里查看/下载？

pi.dev 画廊：[pi.dev/packages/@tychenjiajun/pi-codebuddy-oauth](https://pi.dev/packages/@tychenjiajun/pi-codebuddy-oauth)；npm：[@tychenjiajun/pi-codebuddy-oauth](https://www.npmjs.com/package/@tychenjiajun/pi-codebuddy-oauth)。打包方式见 [pi 扩展文档](https://pi.dev/docs/latest/packages)。

## 开发

```bash
npm install
npm test        # vitest
npm run typecheck
```

## 许可证

[MIT](./LICENSE) — © 2026 SoulChildTc；部分代码源自 [opencode-codebuddy-oauth](https://github.com/minglo/opencode-codebuddy-oauth) © 2026 Ming Lo (MIT)
