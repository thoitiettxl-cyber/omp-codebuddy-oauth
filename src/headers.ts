// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ming Lo — 源自 https://github.com/minglo/opencode-codebuddy-oauth (MIT)
// src/headers.ts
import type { CodeBuddyConfig } from "./config.js";
import type { LRUMap } from "./lru.js";

// CodeBuddy CLI 2.191.3 的 chat/completions 请求头样本（抓包得到）。
// 版本号固定为 CLI 样本值：插件目标是模拟 CLI 客户端身份，而不是跟随本机 SDK 版本。
export const STAINLESS_PACKAGE_VERSION = "7.39.0";
export const STAINLESS_RUNTIME_VERSION = "v26.3.0";

function generateTraceId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, "");
  if (c?.getRandomValues) {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  // crypto 整体缺失（Node <19 无 flag 的 npm 安装路径）：Math.random 兜底，保证不崩
  let s = "";
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

function getOrCreateId(lru: LRUMap<string, string>, sessionId: string | undefined, stable: boolean): string {
  if (!stable || !sessionId) return generateTraceId();
  const hit = lru.get(sessionId);
  if (hit) return hit;
  const id = generateTraceId();
  lru.set(sessionId, id);
  return id;
}

export function stainlessOs(platform: string): string {
  switch (platform) {
    case "darwin": return "MacOS";
    case "win32": return "Windows";
    case "linux": return "Linux";
    case "freebsd": return "FreeBSD";
    case "openbsd": return "OpenBSD";
    case "aix": return "AIX";
    default: return platform;
  }
}

export function stainlessArch(arch: string): string {
  switch (arch) {
    case "x64": return "x64";
    case "arm64": return "arm64";
    case "ia32": return "x32";
    case "arm": return "arm";
    default: return arch;
  }
}

export function baseHeaders(cfg: CodeBuddyConfig, domain: string): Record<string, string> {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    "X-Agent-Core": "agent-cli",
    "X-Agent-Intent": cfg.agentIntent,
    "X-Agent-Purpose": "conversation",
    "X-Agent-Runtime": "other",
    "X-Agent-Type": "main",
    "X-CodeBuddy-Request": "1",
    "X-Feature-Module": "cli_local",
    "X-IDE-Type": cfg.ideType,
    "X-IDE-Name": cfg.ideName,
    "X-IDE-Version": cfg.ideVersion,
    "X-Private-Data": "false",
    "X-Domain": domain,
    "X-Product": cfg.product,
    "User-Agent": `${cfg.ideName}/${cfg.ideVersion} CodeBuddy/${cfg.appVersion}`,
    "X-Stainless-Arch": stainlessArch(process.arch),
    "X-Stainless-Lang": "js",
    "X-Stainless-OS": stainlessOs(process.platform),
    "X-Stainless-Package-Version": STAINLESS_PACKAGE_VERSION,
    "X-Stainless-Retry-Count": "0",
    "X-Stainless-Runtime": "node",
    "X-Stainless-Runtime-Version": STAINLESS_RUNTIME_VERSION,
  };
}

export function buildRequestHeaders(
  sessionId: string | undefined,
  deps: {
    cfg: CodeBuddyConfig;
    server: { url: string; domain: string };
    lru: LRUMap<string, string>;
    turnLru?: LRUMap<string, string>;
  },
): Record<string, string> {
  const { cfg, server, lru, turnLru } = deps;
  const conversationId = getOrCreateId(lru, sessionId, cfg.stableConversationId);
  // CLI：x-conversation-request-id == x-root-request-id（同一用户 turn 内复用），
  // 与每条模型请求的 x-request-id / x-conversation-message-id 不同。
  const conversationRequestId = turnLru
    ? getOrCreateId(turnLru, sessionId, cfg.stableConversationId)
    : generateTraceId();
  const messageId = generateTraceId();
  const traceId = generateTraceId();
  const spanId = generateTraceId().slice(0, 16);
  const parentSpanId = generateTraceId().slice(0, 16);
  const headers: Record<string, string> = {
    ...baseHeaders(cfg, server.domain),
    "X-Request-ID": messageId,
    "X-Conversation-ID": conversationId,
    "X-Conversation-Request-ID": conversationRequestId,
    "X-Conversation-Message-ID": messageId,
    "X-Root-Request-ID": conversationRequestId,
    "X-Trace-ID": traceId,
    b3: `${traceId}-${spanId}-1-${parentSpanId}`,
    Traceparent: `00-${traceId}-${spanId}-01`,
    Baggage: `codebuddy.session_id=${conversationId},workbuddy.client_platform=pc,codebuddy.conversation_request_id=${conversationRequestId}`,
    "X-B3-TraceId": traceId,
    "X-B3-ParentSpanId": parentSpanId,
    "X-B3-SpanId": spanId,
    "X-B3-Sampled": "1",
  };
  return headers;
}

export function buildAuthHeaders(
  auth: { type: "api"; key: string } | { type: "oauth"; access: string; refresh: string; expires: number },
  identity: { tenantId: string; enterpriseId: string; userId: string },
): Record<string, string> {
  if (auth.type === "api") {
    // D9: 双头保留，服务端校验头未知，生产双头在用，盲删 401
    return { Authorization: `Bearer ${auth.key}`, "X-API-Key": auth.key };
  }
  const h: Record<string, string> = { Authorization: `Bearer ${auth.access}` };
  if (identity.tenantId) h["X-Tenant-Id"] = identity.tenantId;
  if (identity.enterpriseId) h["X-Enterprise-Id"] = identity.enterpriseId;
  if (identity.userId) h["X-User-Id"] = identity.userId;
  return h;
}
