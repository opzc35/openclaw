import { listAgentIds, resolveAgentDir } from "../../agents/agent-scope.js";
import {
  ensureAuthProfileStoreAsync,
  resolveAuthProfileOrder,
} from "../../agents/auth-profiles.js";
import { resolveSessionAuthProfilePreference } from "../../agents/auth-profiles/selection-preference.js";
import { resolveSessionAuthProfileOverrideSource } from "../../config/sessions/auth-profile-override-provenance.js";
import { loadProviderUsageSummary } from "../../infra/provider-usage.load.js";
import type { ProviderUsageSnapshot, UsageWindow } from "../../infra/provider-usage.types.js";
import { loadCostUsageSummaryFromCache } from "../../infra/session-cost-usage.js";
import type { HandleCommandsParams } from "./commands-types.js";

const hour = 3600000;
const day = 24 * hour;
type Context = Pick<
  HandleCommandsParams,
  "cfg" | "agentId" | "agentDir" | "workspaceDir" | "sessionEntry" | "provider" | "model"
>;

function beijing(ms: number) {
  return new Date(ms + 8 * hour).toISOString().slice(0, 16).replace("T", " ");
}

export function parseReset(args: string, now: number) {
  if (!args) {
    return undefined;
  }
  const ms = Date.parse(`${args.replace(" ", "T")}:00+08:00`);
  return Number.isFinite(ms) && ms <= now && now - ms <= 31 * day && beijing(ms) === args
    ? ms
    : null;
}

export function windowStart(window: UsageWindow, now: number) {
  const label = window.label.toLowerCase();
  const match = /^(\d+)(h|d)$/u.exec(label);
  const duration =
    label === "week"
      ? 7 * day
      : label === "day"
        ? day
        : match
          ? Number(match[1]) * (match[2] === "d" ? day : hour)
          : 0;
  const reset = window.resetAt;
  if (!reset || reset <= now || duration <= 0 || duration > 31 * day || reset - duration > now) {
    return undefined;
  }
  return reset - duration;
}

async function quota(ctx: Context): Promise<ProviderUsageSnapshot | string> {
  const { cfg, agentId, sessionEntry } = ctx;
  const agentDir = ctx.agentDir ?? resolveAgentDir(cfg, agentId);
  const store = await ensureAuthProfileStoreAsync(agentDir, {
    config: cfg,
    readOnly: true,
    allowKeychainPrompt: false,
    syncExternalCli: false,
  });
  const model = ctx.provider === "openai" ? ctx.model : undefined;
  const preferred = model
    ? resolveSessionAuthProfilePreference({
        cfg,
        agentId,
        provider: "openai",
        modelId: model,
        sessionProfileId: sessionEntry?.authProfileOverride,
        sessionProfileSource: resolveSessionAuthProfileOverrideSource(sessionEntry),
      })
    : undefined;
  const candidates = resolveAuthProfileOrder({
    cfg,
    store,
    provider: "openai",
    forModel: model,
    readinessMode: "read-only",
  }).filter((key) => {
    const entry = store.profiles[key];
    return entry?.provider === "openai" && entry.type !== "api_key";
  });
  if (!preferred && candidates.length > 1) {
    return "有多个 OpenAI 账号，请先在当前会话选择账号。";
  }
  const id = preferred?.profileId ?? candidates[0];
  const credential = id && store.profiles[id];
  if (!id || !credential || credential.provider !== "openai" || credential.type === "api_key") {
    return "未找到当前绑定的 OpenAI 订阅账号。";
  }
  if (
    credential.type === "oauth" &&
    (credential.authFlow === "chatgpt-token-sharing" || credential.authFlow === "chatgpt-identity")
  ) {
    return "当前 ChatGPT 登录方式不提供订阅剩余比例和重置时间。";
  }
  const summary = await loadProviderUsageSummary({
    config: cfg,
    agentDir,
    workspaceDir: ctx.workspaceDir,
    authStore: store,
    requiredAuthProfileId: id,
    providers: ["openai"],
    timeoutMs: 5000,
  });
  return (
    summary.providers.find((p) => p.provider === "openai" && p.authProfileId === id && !p.error) ??
    "当前账号额度查询暂不可用。"
  );
}

async function local(ctx: Context, startMs: number, endMs: number) {
  let total = 0;
  let partial = false;
  let found = false;
  for (const agentId of new Set([ctx.agentId, ...listAgentIds(ctx.cfg)])) {
    try {
      const result = await loadCostUsageSummaryFromCache({
        config: ctx.cfg,
        agentId,
        startMs,
        endMs,
      });
      if (result.cacheStatus?.status !== "fresh" || result.cacheStatus.partial) {
        partial = true;
      }
      if (result.cacheStatus?.cachedFiles || result.totals.totalTokens > 0) {
        found = true;
        total += result.totals.totalTokens;
      }
    } catch {
      partial = true;
    }
  }
  if (!found) {
    return partial ? "用量统计暂不可用，请稍后重查" : "暂无用量记录";
  }
  return `${total.toLocaleString("en-US")} tokens${partial ? "（缓存不完整，稍后重查）" : ""}`;
}

export async function buildGptReport(ctx: Context, manual?: number) {
  const result = await quota(ctx).catch(() => "当前账号额度查询失败，请稍后重查。");
  const snapshot = typeof result === "string" ? undefined : result;
  const now = Date.now();
  const lines = ["北京时间 · 账号额度与本机用量分开统计"];
  const email = snapshot?.accountEmail;
  if (email?.includes("@")) {
    lines.push(`账号：${email.slice(0, 1)}***@${email.split("@")[1]}`);
  }
  const starts = new Set<number>();
  let measured = false;
  for (const w of snapshot?.windows ?? []) {
    if (!Number.isFinite(w.usedPercent) || (w.resetAt && w.resetAt <= now)) {
      continue;
    }
    measured = true;
    const used = Math.min(100, Math.max(0, w.usedPercent));
    lines.push(
      `${w.label}：剩余 ${Number((100 - used).toFixed(2))}% · 已用 ${used}% · 重置 ${w.resetAt ? beijing(w.resetAt) : "未知"}`,
    );
    const start = windowStart(w, now);
    if (start !== undefined) {
      starts.add(start);
    }
  }
  if (!measured) {
    lines.push(typeof result === "string" ? result : "未取得当前账号的有效额度窗口。");
  }
  lines.push("OpenClaw 本机合计（所有模型及账号，非订阅扣费比例）：");
  if (manual !== undefined) {
    lines.push(`指定起点 ${beijing(manual)} 至今：${await local(ctx, manual, now)}`);
  } else if (starts.size) {
    for (const start of starts) {
      lines.push(`推算窗口 ${beijing(start)} 至今：${await local(ctx, start, now)}`);
    }
  } else {
    lines.push(
      `近 24 小时：${await local(ctx, now - day, now)}`,
      "指定重置时间：/gpt YYYY-MM-DD HH:mm",
    );
  }
  return lines.join("\n");
}
