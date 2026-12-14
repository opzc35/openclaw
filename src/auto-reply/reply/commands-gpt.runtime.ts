import { listAgentIds, resolveAgentDir } from "../../agents/agent-scope.js";
import { ensureAuthProfileStoreAsync, resolveAuthProfileOrder } from "../../agents/auth-profiles.js";
import { resolveSessionAuthProfilePreference } from "../../agents/auth-profiles/selection-preference.js";
import { resolveSessionAuthProfileOverrideSource } from "../../config/sessions/auth-profile-override-provenance.js";
import { loadProviderUsageSummary } from "../../infra/provider-usage.load.js";
import type { UsageWindow } from "../../infra/provider-usage.types.js";
import { loadCostUsageSummaryFromCache } from "../../infra/session-cost-usage.js";
import type { HandleCommandsParams } from "./commands-types.js";

const hour = 3600000;
const day = 24 * hour;
type Context = Pick<HandleCommandsParams, "cfg" | "agentId" | "agentDir" | "workspaceDir" | "sessionEntry" | "provider" | "model">;

function beijing(ms: number) {
  return new Date(ms + 8 * hour).toISOString().slice(0, 16).replace("T", " ");
}

export function parseReset(args: string, now: number) {
  if (!args) {
    return undefined;
  }
  const ms = Date.parse(`${args.replace(" ", "T")}:00+08:00`);
  return Number.isFinite(ms) && ms <= now && now - ms <= 31 * day && beijing(ms) === args ? ms : null;
}

export function windowStart(window: UsageWindow, now: number) {
  const label = window.label.toLowerCase();
  const match = /^(\d+)(h|d)$/u.exec(label);
  const duration = label === "week" ? 7 * day : label === "day" ? day : match ? Number(match[1]) * (match[2] === "d" ? day : hour) : 0;
  const reset = window.resetAt;
  if (!reset || reset <= now || duration <= 0 || duration > 31 * day || reset - duration > now) {
    return undefined;
  }
  return reset - duration;
}

async function quota(ctx: Context) {
  if (ctx.provider !== "openai") {
    return undefined;
  }
  const { cfg, agentId, sessionEntry } = ctx;
  const agentDir = ctx.agentDir ?? resolveAgentDir(cfg, agentId);
  const store = await ensureAuthProfileStoreAsync(agentDir, {
    config: cfg, readOnly: true, allowKeychainPrompt: false, syncExternalCli: false,
  });
  const preferred = resolveSessionAuthProfilePreference({
    cfg, agentId, provider: "openai", modelId: ctx.model ?? "",
    sessionProfileId: sessionEntry?.authProfileOverride,
    sessionProfileSource: resolveSessionAuthProfileOverrideSource(sessionEntry),
  });
  const candidates = resolveAuthProfileOrder({ cfg, store, provider: "openai", forModel: ctx.model, readinessMode: "read-only" });
  const id = preferred?.profileId ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (!id) {
    return undefined;
  }
  const credential = store.profiles[id];
  if (!credential || credential.provider !== "openai" || credential.type === "api_key") {
    return undefined;
  }
  const summary = await loadProviderUsageSummary({
    config: cfg, agentDir, workspaceDir: ctx.workspaceDir, authStore: store,
    requiredAuthProfileId: id, providers: ["openai"], timeoutMs: 5000,
  });
  return summary.providers.find((p) => p.provider === "openai" && p.authProfileId === id && !p.error);
}

async function local(ctx: Context, startMs: number, endMs: number) {
  let total = 0;
  let partial = false;
  let found = false;
  for (const agentId of new Set([ctx.agentId, ...listAgentIds(ctx.cfg)])) {
    try {
      const result = await loadCostUsageSummaryFromCache({ config: ctx.cfg, agentId, startMs, endMs });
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
  return found ? `${total.toLocaleString("en-US")} tokens${partial ? "（缓存不完整，稍后重查）" : ""}` : "暂无用量记录";
}

export async function buildGptReport(ctx: Context, manual?: number) {
  const snapshot = await quota(ctx).catch(() => undefined);
  const now = Date.now();
  const lines = ["北京时间 · 账号额度与本机用量分开统计"];
  const email = snapshot?.accountEmail;
  if (email?.includes("@")) {
    lines.push(`账号：${email.slice(0, 1)}***@${email.split("@")[1]}`);
  }
  const starts = new Set<number>();
  for (const w of snapshot?.windows ?? []) {
    if (!Number.isFinite(w.usedPercent) || (w.resetAt && w.resetAt <= now)) {
      continue;
    }
    const used = Math.min(100, Math.max(0, w.usedPercent));
    lines.push(`${w.label}：剩余 ${Number((100 - used).toFixed(2))}% · 已用 ${used}% · 重置 ${w.resetAt ? beijing(w.resetAt) : "未知"}`);
    const start = windowStart(w, now);
    if (start !== undefined) {
      starts.add(start);
    }
  }
  if (!lines.some((line) => line.includes("剩余"))) {
    lines.push("未取得当前账号的订阅额度，不能推算剩余比例。");
  }
  lines.push("OpenClaw 本机合计（所有模型及账号，非订阅扣费比例）：");
  if (manual !== undefined) {
    lines.push(`指定起点 ${beijing(manual)} 至今：${await local(ctx, manual, now)}`);
  } else if (starts.size) {
    for (const start of starts) {
      lines.push(`推算窗口 ${beijing(start)} 至今：${await local(ctx, start, now)}`);
    }
  } else {
    lines.push(`近 24 小时：${await local(ctx, now - day, now)}`, "指定重置时间：/gpt YYYY-MM-DD HH:mm");
  }
  return lines.join("\n");
}
