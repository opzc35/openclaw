import { beforeEach, expect, it, vi } from "vitest";
import { buildGptReport, parseReset, windowStart } from "./commands-gpt.runtime.js";

const fixtures = vi.hoisted(() => ({
  usage: vi.fn(),
  cache: vi.fn(),
  ids: ["p"],
  authFlow: "",
}));

vi.mock("../../agents/agent-scope.js", () => ({
  listAgentIds: () => ["a", "b"],
  resolveAgentDir: () => "fixture",
}));
vi.mock("../../agents/auth-profiles.js", () => ({
  ensureAuthProfileStoreAsync: () => ({
    profiles: {
      p: { provider: "openai", type: "oauth", authFlow: fixtures.authFlow },
      q: { provider: "openai", type: "oauth" },
    },
  }),
  resolveAuthProfileOrder: () => fixtures.ids,
}));
vi.mock("../../agents/auth-profiles/selection-preference.js", () => ({
  resolveSessionAuthProfilePreference: () => undefined,
}));
vi.mock("../../config/sessions/auth-profile-override-provenance.js", () => ({
  resolveSessionAuthProfileOverrideSource: () => undefined,
}));
vi.mock("../../infra/provider-usage.load.js", () => ({ loadProviderUsageSummary: fixtures.usage }));
vi.mock("../../infra/session-cost-usage.js", () => ({
  loadCostUsageSummaryFromCache: fixtures.cache,
}));

const ctx = { cfg: {}, agentId: "a", workspaceDir: "fixture", provider: "other", model: "m" };
const now = Date.parse("2026-12-14T13:00:00Z");

beforeEach(() => {
  fixtures.ids = ["p"];
  fixtures.authFlow = "";
  fixtures.usage.mockReset().mockResolvedValue({
    providers: [
      { provider: "openai", authProfileId: "p", windows: [{ label: "5h", usedPercent: 28 }] },
    ],
  });
  fixtures.cache.mockReset().mockResolvedValue({
    cacheStatus: { status: "fresh", cachedFiles: 1 },
    totals: { totalTokens: 250 },
  });
});

it("queries a unique GPT subscription even with a different active provider", async () => {
  const report = await buildGptReport(ctx, now);
  expect(fixtures.usage).toHaveBeenCalledWith(
    expect.objectContaining({ requiredAuthProfileId: "p" }),
  );
  expect(report).toContain("剩余 72%");
  expect(report).toContain("500 tokens");
  expect(fixtures.cache).toHaveBeenCalledTimes(2);
});

it("does not guess among multiple accounts", async () => {
  fixtures.ids = ["p", "q"];
  expect(await buildGptReport(ctx)).toContain("多个 OpenAI");
  expect(fixtures.usage).not.toHaveBeenCalled();
});

it("keeps local totals without querying unsupported subscription sharing", async () => {
  fixtures.authFlow = "chatgpt-token-sharing";
  const report = await buildGptReport(ctx, now);
  expect(report).toContain("不提供订阅剩余比例");
  expect(report).not.toContain("%");
  expect(report).toContain("500 tokens");
  expect(fixtures.usage).not.toHaveBeenCalled();
});

it("distinguishes a failed cache from no activity", async () => {
  fixtures.cache.mockRejectedValue(new Error("private"));
  const report = await buildGptReport(ctx);
  expect(report).toContain("用量统计暂不可用");
  expect(report).not.toContain("private");
});

it("uses Beijing time and rejects future or invalid dates", () => {
  expect(parseReset("2026-12-14 20:00", now)).toBe(now - 3600000);
  expect(parseReset("2026-12-14 22:00", now)).toBeNull();
  expect(parseReset("2026-11-31 20:00", now)).toBeNull();
});

it("infers only supported, current windows", () => {
  const w = { label: "Week", usedPercent: 50, resetAt: now + 86400000 };
  expect(windowStart(w, now)).toBe(now - 6 * 86400000);
  expect(windowStart({ ...w, label: "unknown" }, now)).toBeUndefined();
  expect(windowStart({ ...w, resetAt: now }, now)).toBeUndefined();
});
