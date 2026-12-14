---
title: "Telegram GPT panel"
summary: "Check subscription windows and local tokens, then choose an OpenAI model"
---

Send `/gpt` in an authorized Telegram owner DM. The panel uses Beijing time (UTC+8).
Choose an OpenAI model with the native picker. If buttons are unavailable, use
`/models openai` or `/model provider/model`. This changes the current session only.

The panel uses the session's OpenAI profile or a single eligible OpenAI subscription.
It does not guess between multiple accounts. Remaining percentages are account-wide,
not token balances. ChatGPT token sharing and identity logins do not expose these
windows through the OpenAI usage provider. No credentials are required in chat.

OpenClaw totals use cached usage from configured local agents across all accounts
and models. They cannot determine what fraction of a subscription OpenClaw used.
Window starts are estimates based on the next reset and reported period. If no
window is available, the panel shows the last 24 hours instead. Use
`/gpt 2026-12-14 08:30` with your actual reset date and time within the last 31 days
for an explicit local total. Partial data is marked; retry after the cache refreshes.
