// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ming Lo — 源自 https://github.com/minglo/opencode-codebuddy-oauth (MIT)
// src/auth-fetch.ts — 平移自 opencode-codebuddy-oauth，改造为 Pi 版：
// 1. 删除 SSE 缓冲（pi-ai 原生解析 SSE，无 opencode UI 碎片化问题）
// 2. 删除预刷新（Pi resolveStoredOAuth 原生 5min skew 预刷新 + 双检锁）
// 3. 401/403 刷新经 refreshAndPersist 回调落地到 Pi CredentialStore（由 index.ts 接线）
// 4. 11133 瞬时 400 退避重发保留
import type { AuthState } from "./auth-state.js";
import { APP_VERSION, type CodeBuddyConfig } from "./config.js";
import type { Logger } from "./log.js";

export type AuthFetchDeps = {
  getAuth: () => Promise<AuthState | null>;
  server: { url: string; domain: string };
  buildAuthHeaders: (auth: AuthState, identity: { tenantId:string; enterpriseId:string; userId:string }) => Record<string,string>;
  resolveIdentity: (payload: unknown, cfg: unknown) => { tenantId:string; enterpriseId:string; userId:string };
  decodeJwtPayload: (token:string) => unknown;
  refreshAndPersist: (oauthAuth: AuthState & { type:"oauth" }) => Promise<AuthState | null>;
  cfg: CodeBuddyConfig;
  fetchImpl?: typeof fetch;
  logger?: Logger;
  chatCompletionsPath: string;
};

export function createAuthFetch(deps: AuthFetchDeps) {
  const { getAuth, server, buildAuthHeaders, resolveIdentity, decodeJwtPayload, refreshAndPersist, cfg, fetchImpl, chatCompletionsPath } = deps;
  const doFetch = () => fetchImpl ?? globalThis.fetch;
  let lastRefreshFailedAt = 0;
  const COOLDOWN_MS = 15_000;
  const inCooldown = () => Date.now() - lastRefreshFailedAt < COOLDOWN_MS;

  return async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = url.toString();
    if (!urlStr.includes(chatCompletionsPath)) return doFetch()(url, init);
    const auth = await getAuth();
    if (!auth) {
      // 不抛异常：OpenAI SDK 会把 fetch 抛错包装成 "Connection error" 丢失信息；
      // 返回 401 Response 走 SDK 标准错误路径，message 保留我们的指引
      return new Response(JSON.stringify({ error: { message: "codebuddy: not authenticated — run `/login codebuddy` (oauth) or set CODEBUDDY_API_KEY" } }), { status: 401, headers: { "Content-Type": "application/json" } });
    }
    if (!init?.body) return new Response(JSON.stringify({ error: "Missing request body" }), { status: 400, headers: { "Content-Type": "application/json" } });

    const doRequest = async (a: AuthState) => {
      const headers = new Headers(init.headers as HeadersInit);
      const identity = a.type === "oauth" ? resolveIdentity(decodeJwtPayload(a.access), cfg) : { tenantId:"", enterpriseId:"", userId:"" };
      for (const [k,v] of Object.entries(buildAuthHeaders(a, identity))) headers.set(k, v);
      // 去掉非 CLI 请求头（omp/OpenAI SDK 会注入的 x-session-id、x-stainless-timeout 等）
      for (const name of ["x-session-id", "x-stainless-timeout", "x-env-id", "x-product-version", "x-model-id", "x-request-trace-id"]) {
        headers.delete(name);
      }

      let body: BodyInit | null | undefined = init.body as BodyInit;
      // 仅处理字符串 JSON body；其他类型（Stream/FormData/Blob）跳过解析直接透传
      if (typeof body === "string") {
        try {
          const parsed = JSON.parse(body);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (Array.isArray(parsed.messages) || typeof parsed.model === "string")) {
            let changed = false;
            if (cfg.model && parsed.model !== cfg.model) { parsed.model = cfg.model; changed = true; }
            if (parsed.stream === true && !parsed.stream_options) { parsed.stream_options = { include_usage: true }; changed = true; }
            // 对齐 CodeBuddy CLI 请求体：store 不发；max_tokens 而非 max_completion_tokens；
            // 提示缓存用 cache_retention:"long"（不发 prompt_cache_key/prompt_cache_retention）；
            // 推理请求附带 reasoning_summary:"auto" 与 verbosity:"high"；extra_vars 带 harnessMetadata。
            if ("store" in parsed) { delete parsed.store; changed = true; }
            if (parsed.max_completion_tokens !== undefined) {
              if (parsed.max_tokens === undefined) parsed.max_tokens = parsed.max_completion_tokens;
              delete parsed.max_completion_tokens;
              changed = true;
            }
            if ("prompt_cache_key" in parsed) { delete parsed.prompt_cache_key; changed = true; }
            if ("prompt_cache_retention" in parsed) { delete parsed.prompt_cache_retention; changed = true; }
            if (parsed.cache_retention === undefined) { parsed.cache_retention = "long"; changed = true; }
            if (parsed.reasoning_effort !== undefined) {
              if (parsed.reasoning_summary === undefined) { parsed.reasoning_summary = "auto"; changed = true; }
              if (parsed.verbosity === undefined) { parsed.verbosity = "high"; changed = true; }
            }
            const harnessMetadata = JSON.stringify({
              schemaVersion: 1,
              harnessVersion: cfg.appVersion || APP_VERSION,
              stepIndex: 0,
              contextWindowId: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}`,
              agent: { depth: 0 },
            });
            const extraVars = parsed.extra_vars && typeof parsed.extra_vars === "object" ? parsed.extra_vars : {};
            if (extraVars.harnessMetadata === undefined) { extraVars.harnessMetadata = harnessMetadata; changed = true; }
            if (extraVars.initiator === undefined) { extraVars.initiator = "user"; changed = true; }
            if (extraVars.interactionType === undefined) { extraVars.interactionType = "prompt"; changed = true; }
            if (parsed.extra_vars !== extraVars) { parsed.extra_vars = extraVars; changed = true; }
            // CodeBuddy 网关要求 messages[0].role === "system"（否则 400 code 11128
            // "first message is not system prompt"），且不接受 role:"developer"（同样 11128）。
            // omp 的一次性压缩请求（MCP routing hint、skill description 等）只发单条 user
            // 消息；在 provider 边界把 developer 归一为 system，并给非 system 开头补一条空 system。
            if (Array.isArray(parsed.messages)) {
              for (const m of parsed.messages) {
                if (m && m.role === "developer") { m.role = "system"; changed = true; }
              }
              if (parsed.messages.length > 0 && parsed.messages[0]?.role !== "system") {
                parsed.messages.unshift({ role: "system", content: "" });
                changed = true;
              }
            }
            if (changed) body = JSON.stringify(parsed);
          }
        } catch {}
      }
      return doFetch()(`${server.url}${chatCompletionsPath}`, { method: "POST", headers, body: body as BodyInit, signal: init.signal });
    };

    let activeAuth: AuthState = auth;
    let response = await doRequest(activeAuth);
    if (activeAuth.type === "oauth" && (response.status === 401 || response.status === 403) && activeAuth.refresh && !inCooldown()) {
      const next = await refreshAndPersist(activeAuth);
      if (next) {
        activeAuth = next;
        response = await doRequest(activeAuth);
      }
    }
    // 瞬时 400（code 11133）重试：CodeBuddy 网关偶发把上游厂商的瞬时校验失败包装成 11133 返回
    // （服务端侧故障窗口，同构请求稍后重发即成功）。body 为字符串 JSON 可幂等重发；400 到达即流未开始。
    const TRANSIENT_400_RETRIES = 4;
    const RETRY_DELAYS_MS = [1000, 4000, 10000, 25000];
    for (let attempt = 0; response.status === 400 && attempt < TRANSIENT_400_RETRIES; attempt++) {
      const text = await response.text();
      let code: unknown;
      try { code = (JSON.parse(text) as any)?.code; } catch {}
      if (code !== 11133) {
        const h = new Headers(response.headers);
        h.set("Content-Type", "application/json");
        return new Response(text, { status: 400, headers: h });
      }
      if (init.signal?.aborted) break;
      deps.logger?.warn(`upstream transient 400 (11133), retry ${attempt + 1}/${TRANSIENT_400_RETRIES}`);
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]));
      if (init.signal?.aborted) break;
      response = await doRequest(activeAuth);
    }
    if (!response.ok) {
      const text = await response.text();
      const h = new Headers(response.headers);
      h.set("Content-Type", "application/json");
      return new Response(text, { status: response.status, headers: h });
    }
    return response;
  };
}
