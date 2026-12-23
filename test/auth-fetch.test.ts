import { describe, it, expect, vi } from "vitest";
import { createAuthFetch } from "../src/auth-fetch.js";
import type { AuthFetchDeps } from "../src/auth-fetch.js";

function makeDeps(overrides: Partial<AuthFetchDeps> = {}): AuthFetchDeps {
  return {
    getAuth: async () => ({ type: "api", key: "k" }),
    server: { url: "https://x", domain: "d" },
    buildAuthHeaders: () => ({}),
    resolveIdentity: () => ({ tenantId: "", enterpriseId: "", userId: "" }),
    decodeJwtPayload: () => null,
    refreshAndPersist: async () => null,
    cfg: {} as any,
    chatCompletionsPath: "/v2/chat/completions",
    ...overrides,
  };
}

describe("auth-fetch (pi)", () => {
  it("非 chat/completions 透传", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok"));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    await af("https://x/other", { method: "GET" });
    expect(spy).toHaveBeenCalled();
  });
  it("!body 400", async () => {
    const af = createAuthFetch(makeDeps());
    const res = await af("https://x/v2/chat/completions", { method: "POST" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Missing request body" });
  });
  it("未认证返回 401 + /login 指引", async () => {
    const af = createAuthFetch(makeDeps({ getAuth: async () => null }));
    const res = await af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.message).toMatch(/\/login/);
  });
  it("!ok 透传并保留 Content-Type: application/json", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("bad", { status: 500, headers: { "Content-Type": "text/plain" } }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    const res = await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify({ stream: true }) });
    expect(res.status).toBe(500);
    expect(res.headers.get("Content-Type")).toBe("application/json");
  });
  it("signal 透传至 doRequest", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    const ac = new AbortController();
    await af("https://x/v2/chat/completions", { method: "POST", body: "{}", signal: ac.signal });
    expect(spy.mock.calls[0][1].signal).toBe(ac.signal);
  });
  it("stream:true 缺 stream_options 注入 {include_usage:true}", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify({ stream: true, messages: [] }) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.stream_options).toEqual({ include_usage: true });
  });
  it("已含 stream_options 不覆写", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify({ stream: true, stream_options: { include_usage: false } }) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.stream_options).toEqual({ include_usage: false });
  });
  it("非流式不注入 stream_options", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify({ stream: false, messages: [] }) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.stream).toBe(false);
    expect(sent.stream_options).toBeUndefined();
  });
  it("请求体对齐 CLI：store/max_completion_tokens/cache_retention/推理字段/extra_vars", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    const body = {
      model: "m", stream: true, store: false, max_completion_tokens: 1024,
      prompt_cache_key: "k", prompt_cache_retention: "24h", reasoning_effort: "max",
      messages: [{ role: "system", content: "s" }],
    };
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify(body) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.store).toBeUndefined();
    expect(sent.max_completion_tokens).toBeUndefined();
    expect(sent.max_tokens).toBe(1024);
    expect(sent.prompt_cache_key).toBeUndefined();
    expect(sent.prompt_cache_retention).toBeUndefined();
    expect(sent.cache_retention).toBe("long");
    expect(sent.reasoning_summary).toBe("auto");
    expect(sent.verbosity).toBe("high");
    expect(sent.extra_vars.initiator).toBe("user");
    expect(sent.extra_vars.interactionType).toBe("prompt");
    const meta = JSON.parse(sent.extra_vars.harnessMetadata);
    expect(meta).toMatchObject({ schemaVersion: 1, harnessVersion: "2.191.3", stepIndex: 0, agent: { depth: 0 } });
    expect(typeof meta.contextWindowId).toBe("string");
  });
  it("非推理请求不注入 reasoning_summary/verbosity", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", stream: true, messages: [{ role: "system", content: "s" }] }) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.reasoning_summary).toBeUndefined();
    expect(sent.verbosity).toBeUndefined();
  });
  it("cfg.model 覆盖请求体 model", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any, cfg: { model: "forced" } as any }));
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", messages: [] }) });
    expect(JSON.parse(spy.mock.calls[0][1].body).model).toBe("forced");
  });
  it("剥离非 CLI 头（SDK/omp 注入的 x-session-id 等）", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    const init = {
      method: "POST", body: "{}",
      headers: {
        "x-session-id": "s", "x-stainless-timeout": "900", "x-env-id": "production",
        "x-product-version": "2.191.3", "x-model-id": "m", "x-request-trace-id": "t",
      },
    };
    await af("https://x/v2/chat/completions", init);
    const headers = spy.mock.calls[0][1].headers as Headers;
    for (const k of ["x-session-id", "x-stainless-timeout", "x-env-id", "x-product-version", "x-model-id", "x-request-trace-id"]) {
      expect(headers.get(k)).toBeNull();
    }
  });
  it("首条消息非 system（单条 user 的一次性压缩请求）→ 补空 system 头", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    // vi.fn mock 与全局 fetch 签名不完全一致：测试仅读取调用参数
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as unknown as typeof fetch }));
    const body = { stream: true, messages: [{ role: "user", content: "Write one routing hint" }] };
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify(body) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.messages).toEqual([
      { role: "system", content: "" },
      { role: "user", content: "Write one routing hint" },
    ]);
    expect(sent.stream_options).toEqual({ include_usage: true });
  });
  it("首条已是 system → messages 原样不变", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as unknown as typeof fetch }));
    const messages = [{ role: "system", content: "sys" }, { role: "user", content: "hi" }];
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify({ stream: false, messages }) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.messages).toEqual(messages);
  });
  it("developer 角色归一为 system，且不重复补 system 头", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as unknown as typeof fetch }));
    const body = { stream: false, messages: [{ role: "developer", content: "dev" }, { role: "user", content: "hi" }] };
    await af("https://x/v2/chat/completions", { method: "POST", body: JSON.stringify(body) });
    const sent = JSON.parse(spy.mock.calls[0][1].body);
    expect(sent.messages).toEqual([{ role: "system", content: "dev" }, { role: "user", content: "hi" }]);
  });
  it("请求路径用 chatCompletionsPath 而非硬拼", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any, chatCompletionsPath: "/custom/path" }));
    await af("https://x/custom/path", { method: "POST", body: "{}" });
    expect(spy.mock.calls[0][0]).toBe("https://x/custom/path");
  });
  it("oauth 401 → refreshAndPersist 成功 → 重试一次", async () => {
    const responses = [
      new Response("unauth", { status: 401 }),
      new Response("ok", { status: 200 }),
    ];
    const spy = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()!));
    const refreshAndPersist = vi.fn().mockResolvedValue({ type: "oauth", access: "new", refresh: "r", expires: Date.now() + 60000 });
    const af = createAuthFetch(makeDeps({
      getAuth: async () => ({ type: "oauth", access: "old", refresh: "r", expires: 0 }),
      refreshAndPersist,
      fetchImpl: spy as any,
    }));
    const res = await af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    expect(res.status).toBe(200);
    expect(refreshAndPersist).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });
  it("oauth 401 → refresh 失败 → 原样返回 401", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("unauth", { status: 401 }));
    const refreshAndPersist = vi.fn().mockResolvedValue(null);
    const af = createAuthFetch(makeDeps({
      getAuth: async () => ({ type: "oauth", access: "old", refresh: "r", expires: 0 }),
      refreshAndPersist,
      fetchImpl: spy as any,
    }));
    const res = await af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it("api 模式 401 不触发刷新", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("unauth", { status: 401 }));
    const refreshAndPersist = vi.fn();
    const af = createAuthFetch(makeDeps({ getAuth: async () => ({ type: "api", key: "k" }), refreshAndPersist, fetchImpl: spy as any }));
    const res = await af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(refreshAndPersist).not.toHaveBeenCalled();
  });
  it("11133 瞬时 400 → 退避重试成功（缩短退避验证逻辑）", async () => {
    const responses = [
      new Response(JSON.stringify({ code: 11133 }), { status: 400 }),
      new Response("ok", { status: 200 }),
    ];
    const spy = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()!));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    // 用 fake timers 加速退避
    vi.useFakeTimers();
    const p = af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    await vi.runAllTimersAsync();
    const res = await p;
    vi.useRealTimers();
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });
  it("非 11133 的 400 不重试，原样透传", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 11101, msg: "invalid" }), { status: 400 }));
    const af = createAuthFetch(makeDeps({ fetchImpl: spy as any }));
    const res = await af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    expect(res.status).toBe(400);
    expect(spy).toHaveBeenCalledTimes(1);
    const body = await res.json();
    expect(body.code).toBe(11101);
  });
  it("认证头注入（api 双头）", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({
      getAuth: async () => ({ type: "api", key: "ck_test" }),
      buildAuthHeaders: (auth) => ({ Authorization: `Bearer ${(auth as any).key}`, "X-API-Key": (auth as any).key }),
      fetchImpl: spy as any,
    }));
    await af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    const headers = spy.mock.calls[0][1].headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer ck_test");
    expect(headers.get("X-API-Key")).toBe("ck_test");
  });
  it("oauth 认证头注入（身份头来自 JWT）", async () => {
    const spy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    const af = createAuthFetch(makeDeps({
      getAuth: async () => ({ type: "oauth", access: "tok", refresh: "r", expires: 0 }),
      resolveIdentity: () => ({ tenantId: "t1", enterpriseId: "e1", userId: "u1" }),
      buildAuthHeaders: (auth, identity) => ({
        Authorization: `Bearer ${(auth as any).access}`,
        ...(identity.tenantId ? { "X-Tenant-Id": identity.tenantId } : {}),
        ...(identity.enterpriseId ? { "X-Enterprise-Id": identity.enterpriseId } : {}),
        ...(identity.userId ? { "X-User-Id": identity.userId } : {}),
      }),
      fetchImpl: spy as any,
    }));
    await af("https://x/v2/chat/completions", { method: "POST", body: "{}" });
    const headers = spy.mock.calls[0][1].headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer tok");
    expect(headers.get("X-Tenant-Id")).toBe("t1");
    expect(headers.get("X-Enterprise-Id")).toBe("e1");
    expect(headers.get("X-User-Id")).toBe("u1");
  });
});
