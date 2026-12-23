import { describe, it, expect } from "vitest";
import { baseHeaders, buildRequestHeaders, buildAuthHeaders, stainlessArch, stainlessOs } from "../src/headers.js";
import { LRUMap } from "../src/lru.js";

function makeDeps(overrides: Record<string, unknown> = {}) {
  const cfg: any = {
    platform: "CLI", appVersion: "2.191.3", ideName: "CLI", ideType: "CLI",
    ideVersion: "2.191.3", product: "SaaS", agentIntent: "craft", envId: "production",
    model: "", stableConversationId: true, conversationMapMax: 100, ...overrides,
  };
  const server = { url: "https://www.codebuddy.ai", domain: "www.codebuddy.ai" };
  const lru = new LRUMap<string, string>(100);
  const turnLru = new LRUMap<string, string>(100);
  return { cfg, server, lru, turnLru };
}

describe("headers", () => {
  it("baseHeaders 对齐 CLI 静态头", () => {
    const h = baseHeaders(makeDeps().cfg, "www.codebuddy.ai");
    expect(h.Accept).toBe("application/json");
    expect(h["X-Agent-Core"]).toBe("agent-cli");
    expect(h["X-Agent-Intent"]).toBe("craft");
    expect(h["X-Agent-Purpose"]).toBe("conversation");
    expect(h["X-Agent-Runtime"]).toBe("other");
    expect(h["X-Agent-Type"]).toBe("main");
    expect(h["X-CodeBuddy-Request"]).toBe("1");
    expect(h["X-Feature-Module"]).toBe("cli_local");
    expect(h["X-Private-Data"]).toBe("false");
    expect(h["X-Domain"]).toBe("www.codebuddy.ai");
    expect(h["X-Product"]).toBe("SaaS");
    expect(h["User-Agent"]).toBe("CLI/2.191.3 CodeBuddy/2.191.3");
    expect(h["X-Stainless-Lang"]).toBe("js");
    expect(h["X-Stainless-Package-Version"]).toBe("7.39.0");
    expect(h["X-Stainless-Retry-Count"]).toBe("0");
    expect(h["X-Stainless-Runtime"]).toBe("node");
    expect(h["X-Stainless-Runtime-Version"]).toBe("v26.3.0");
  });
  it("stainless arch/os 映射", () => {
    expect(stainlessArch("arm64")).toBe("arm64");
    expect(stainlessOs("linux")).toBe("Linux");
    expect(stainlessOs("darwin")).toBe("MacOS");
  });
  it("X-Conversation-ID 用 conversationId 而非 messageId", () => {
    const deps = makeDeps();
    const h = buildRequestHeaders("sess-1", deps);
    expect(h["X-Conversation-ID"]).not.toBe(h["X-Request-ID"]);
    expect(h["X-Conversation-ID"]).toBe(deps.lru.get("sess-1"));
  });
  it("x-conversation-request-id 与 x-root-request-id 相等且同一 turn 复用", () => {
    const deps = makeDeps();
    const a = buildRequestHeaders("s", deps);
    const b = buildRequestHeaders("s", deps);
    expect(a["X-Conversation-Request-ID"]).toBe(a["X-Root-Request-ID"]);
    expect(a["X-Conversation-Request-ID"]).toBe(b["X-Conversation-Request-ID"]);
    expect(a["X-Conversation-Message-ID"]).not.toBe(a["X-Conversation-Request-ID"]);
    expect(a["X-Conversation-Message-ID"]).toBe(a["X-Request-ID"]);
    deps.turnLru.delete("s");
    expect(buildRequestHeaders("s", deps)["X-Conversation-Request-ID"]).not.toBe(a["X-Conversation-Request-ID"]);
  });
  it("b3 / traceparent / baggage 一致", () => {
    const deps = makeDeps();
    const h = buildRequestHeaders("s", deps);
    const [trace, span, sampled, parent] = h.b3.split("-");
    expect(trace).toMatch(/^[0-9a-f]{32}$/);
    expect(span).toMatch(/^[0-9a-f]{16}$/);
    expect(parent).toMatch(/^[0-9a-f]{16}$/);
    expect(sampled).toBe("1");
    expect(h.Traceparent).toBe(`00-${trace}-${span}-01`);
    expect(h["X-B3-TraceId"]).toBe(trace);
    expect(h["X-B3-SpanId"]).toBe(span);
    expect(h["X-B3-ParentSpanId"]).toBe(parent);
    expect(h["X-B3-Sampled"]).toBe("1");
    expect(h["X-Trace-ID"]).toBe(trace);
    expect(h.Baggage).toBe(`codebuddy.session_id=${h["X-Conversation-ID"]},workbuddy.client_platform=pc,codebuddy.conversation_request_id=${h["X-Conversation-Request-ID"]}`);
  });
  it("不再发 X-Model-ID / X-Env-ID / X-Product-Version / X-Request-Trace-Id", () => {
    const deps = makeDeps({ model: "m1" });
    const h = buildRequestHeaders("s", deps);
    for (const k of ["X-Model-ID", "X-Env-ID", "X-Product-Version", "X-Request-Trace-Id", "X-Session-Id", "X-Stainless-Timeout"]) {
      expect(h[k]).toBeUndefined();
    }
  });
  it("api 双头保留", () => {
    const h = buildAuthHeaders({ type:"api", key:"k" } as any, { tenantId:"", enterpriseId:"", userId:"" });
    expect(h.Authorization).toBe("Bearer k");
    expect(h["X-API-Key"]).toBe("k");
  });
  it("37 头全量快照（含 CLI 全部自定义头）", () => {
    const h = buildRequestHeaders("s", makeDeps());
    expect(Object.keys(h).sort()).toEqual([
      "Accept", "Baggage", "Content-Type", "Traceparent", "User-Agent",
      "X-Agent-Core", "X-Agent-Intent", "X-Agent-Purpose", "X-Agent-Runtime", "X-Agent-Type",
      "X-B3-ParentSpanId", "X-B3-Sampled", "X-B3-SpanId", "X-B3-TraceId",
      "X-CodeBuddy-Request", "X-Conversation-ID", "X-Conversation-Message-ID", "X-Conversation-Request-ID",
      "X-Domain", "X-Feature-Module", "X-IDE-Name", "X-IDE-Type", "X-IDE-Version",
      "X-Private-Data", "X-Product", "X-Request-ID", "X-Requested-With", "X-Root-Request-ID",
      "X-Stainless-Arch", "X-Stainless-Lang", "X-Stainless-OS", "X-Stainless-Package-Version",
      "X-Stainless-Retry-Count", "X-Stainless-Runtime", "X-Stainless-Runtime-Version", "X-Trace-ID",
      "b3",
    ]);
  });
  it("oauth 条件注入 X-Tenant-Id/X-Enterprise-Id/X-User-Id", () => {
    const h = buildAuthHeaders({ type:"oauth", access:"a", refresh:"r", expires:1 } as any, { tenantId:"t", enterpriseId:"e", userId:"u" });
    expect(h["X-Tenant-Id"]).toBe("t");
    expect(h["X-Enterprise-Id"]).toBe("e");
    expect(h["X-User-Id"]).toBe("u");
    const empty = buildAuthHeaders({ type:"oauth", access:"a", refresh:"r", expires:1 } as any, { tenantId:"", enterpriseId:"", userId:"" });
    expect(empty["X-Tenant-Id"]).toBeUndefined();
    expect(empty["X-Enterprise-Id"]).toBeUndefined();
    expect(empty["X-User-Id"]).toBeUndefined();
  });
});
