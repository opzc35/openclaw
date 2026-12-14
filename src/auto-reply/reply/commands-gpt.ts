import { setReplyPayloadMetadata } from "../reply-payload.js";
import { commandReply, defineAuthorizedTextCommand, matchCommandPrefix } from "./command-gates.js";
import { resolveModelsCommandReply } from "./commands-models.js";
import type { CommandHandler } from "./commands-types.js";

export const handleGptCommand: CommandHandler = defineAuthorizedTextCommand(
  {
    label: "/gpt",
    ownerOnly: true,
    match: (body, params) =>
      params.command.channel === "telegram" ? matchCommandPrefix(body.trim(), "/gpt") : null,
  },
  async (params, args) => {
    if (params.isGroup || params.ctx.ChatType !== "direct") {
      return commandReply("请在 Telegram 私聊中使用 /gpt。");
    }
    const sessionEntry = params.sessionStore?.[params.sessionKey] ?? params.sessionEntry;
    const currentModel = params.model ? `${params.provider}/${params.model}` : undefined;
    const { buildGptReport, parseReset } = await import("./commands-gpt.runtime.js");
    const start = parseReset(args, Date.now());
    if (start === null) {
      return commandReply("用法：/gpt 或 /gpt YYYY-MM-DD HH:mm（北京时间，最近 31 天内）");
    }
    const [report, picker] = await Promise.all([
      buildGptReport({ ...params, sessionEntry }, start).catch(() => "额度暂不可用。"),
      resolveModelsCommandReply({
        cfg: params.cfg,
        commandBodyNormalized: "/models openai",
        surface: "telegram",
        currentModel,
        agentId: params.agentId,
        agentDir: params.agentDir,
        workspaceDir: params.workspaceDir,
        sessionEntry,
      }).catch(() => null),
    ]);
    params.command.assertAuthorizedCurrent?.();
    return commandReply(
      setReplyPayloadMetadata(
        {
          text: [
            `当前模型：${currentModel ?? "未设置"}`,
            report,
            picker?.channelData
              ? "选择下方模型切换当前会话："
              : "切换模型：/models openai 或 /model 提供商/模型",
          ].join("\n\n"),
          channelData: picker?.channelData,
        },
        { contextFreeCommand: true },
      ),
    );
  },
);
