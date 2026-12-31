import { createHmac, timingSafeEqual } from 'node:crypto';

import {
  botsDb,
  type BotChannelsConfig,
  type BotRow,
} from '@/modules/database/index.js';
import { AppError } from '@/shared/utils.js';

/** Used by `bots.service.ts` and `bot-mcp.service.ts` to describe verified outbound IM targets. */
export type BotChannelTarget = {
  channelKey: 'feishu' | 'telegram' | 'webhook';
  label: string;
  targetId: string;
  enabled: boolean;
};

/** Used by `bots.service.ts` to process normalized inbound channel or webhook messages. */
export type InboundBotChannelEvent = {
  botId: string;
  channelKey: 'feishu' | 'telegram' | 'webhook';
  externalChatId: string;
  senderName: string;
  text: string;
  sessionKey?: string | null;
  deliveryId?: string | null;
  projectPath?: string | null;
};

type InboundChannelHandler = (event: InboundBotChannelEvent) => Promise<{ replyText: string; workId?: string | null }>;

const processedDeliveryIds = new Map<string, number>();
const MAX_PROCESSED_DELIVERIES = 500;
const telegramPollTimers = new Map<string, ReturnType<typeof setTimeout>>();

let inboundHandler: InboundChannelHandler | null = null;

function parseChannelsSafe(raw: string | null | undefined): BotChannelsConfig {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as BotChannelsConfig)
      : {};
  } catch {
    return {};
  }
}

function safeCompareToken(expected: string | undefined, provided: string | undefined): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected.trim(), 'utf8');
  const b = Buffer.from(provided.trim(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function recordDeliveryIdOnce(key: string): boolean {
  const now = Date.now();
  if (processedDeliveryIds.has(key)) {
    return false;
  }
  if (processedDeliveryIds.size >= MAX_PROCESSED_DELIVERIES) {
    const oldest = processedDeliveryIds.keys().next().value;
    if (oldest) processedDeliveryIds.delete(oldest);
  }
  processedDeliveryIds.set(key, now);
  return true;
}

/** Computes Feishu custom bot webhook signature (`base64(hmac_sha256(timestamp + "\n" + secret, ""))`). */
function computeFeishuWebhookSign(timestampSec: string, secret: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return createHmac('sha256', stringToSign).update('').digest('base64');
}

async function postJsonWithTimeout(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  timeoutMs = 10_000,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await res.text().catch(() => '');
    let data: unknown = raw;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = raw;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * External channel switchboard (Feishu / Telegram / Webhook) for Airhelm Bots.
 *
 * Handles outbound message delivery (proactive `send_bot_channel_message`, Routine reports,
 * and inbound reply write-back), inbound webhook/Feishu event verification & deduplication,
 * and optional Telegram `getUpdates` long-polling for paired owner chats.
 *
 * Used by `bots.service.ts`, `bot-mcp.service.ts`, and `bot-webhooks.routes.ts`.
 */
export const botChannelsService = {
  registerInboundHandler(handler: InboundChannelHandler): void {
    inboundHandler = handler;
  },

  parseChannels(bot: BotRow): BotChannelsConfig {
    return parseChannelsSafe(bot.channels_json);
  },

  /** Redacts secret tokens/keys before returning channel state to non-secret views or exports. */
  redactChannelsForExport(config: BotChannelsConfig): BotChannelsConfig {
    const out: BotChannelsConfig = {};
    if (config.feishu) {
      out.feishu = {
        enabled: Boolean(config.feishu.enabled),
        defaultProjectPath: config.feishu.defaultProjectPath ?? null,
      };
    }
    if (config.telegram) {
      out.telegram = {
        enabled: Boolean(config.telegram.enabled),
        defaultChatId: config.telegram.defaultChatId,
        allowedChatIds: config.telegram.allowedChatIds ?? [],
        pollInbound: Boolean(config.telegram.pollInbound),
        defaultProjectPath: config.telegram.defaultProjectPath ?? null,
      };
    }
    if (config.webhook) {
      out.webhook = {
        enabled: Boolean(config.webhook.enabled),
        outboundUrl: config.webhook.outboundUrl,
        defaultProjectPath: config.webhook.defaultProjectPath ?? null,
        grantCeiling: config.webhook.grantCeiling ?? 'commands',
      };
    }
    return out;
  },

  listVerifiedTargets(bot: BotRow): BotChannelTarget[] {
    const cfg = parseChannelsSafe(bot.channels_json);
    const targets: BotChannelTarget[] = [];
    if (cfg.feishu?.webhookUrl?.trim()) {
      targets.push({
        channelKey: 'feishu',
        label: '飞书群机器人 (Feishu Webhook)',
        targetId: 'default',
        enabled: Boolean(cfg.feishu.enabled),
      });
    }
    if (cfg.telegram?.botToken?.trim()) {
      const chatIds = new Set<string>();
      if (cfg.telegram.defaultChatId?.trim()) chatIds.add(cfg.telegram.defaultChatId.trim());
      for (const id of cfg.telegram.allowedChatIds ?? []) {
        if (typeof id === 'string' && id.trim()) chatIds.add(id.trim());
      }
      for (const chatId of chatIds) {
        targets.push({
          channelKey: 'telegram',
          label: `Telegram (${chatId})`,
          targetId: chatId,
          enabled: Boolean(cfg.telegram.enabled),
        });
      }
    }
    if (cfg.webhook?.outboundUrl?.trim()) {
      targets.push({
        channelKey: 'webhook',
        label: `自定义 Webhook (${cfg.webhook.outboundUrl})`,
        targetId: 'default',
        enabled: Boolean(cfg.webhook.enabled),
      });
    }
    return targets;
  },

  /** Pushes a rich message to a configured Feishu, Telegram, or outbound Webhook target. */
  async sendChannelMessage(
    bot: BotRow,
    input: {
      channelKey: 'feishu' | 'telegram' | 'webhook';
      targetId?: string | null;
      title?: string | null;
      body: string;
    },
  ): Promise<{ ok: boolean; channelKey: string; targetId: string; status: number }> {
    const cfg = parseChannelsSafe(bot.channels_json);
    const cleanBody = input.body.trim();
    if (!cleanBody) {
      throw new AppError('Channel message body cannot be empty.', {
        code: 'CHANNEL_BODY_REQUIRED',
        statusCode: 400,
      });
    }

    if (input.channelKey === 'feishu') {
      const feishu = cfg.feishu;
      if (!feishu?.enabled || !feishu.webhookUrl?.trim()) {
        throw new AppError('Feishu channel is not enabled or missing webhookUrl.', {
          code: 'FEISHU_NOT_CONFIGURED',
          statusCode: 400,
        });
      }
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signFields = feishu.signSecret?.trim()
        ? { timestamp, sign: computeFeishuWebhookSign(timestamp, feishu.signSecret.trim()) }
        : {};
      const titleLine = input.title?.trim() ? `【${bot.name}】${input.title.trim()}` : `【${bot.name}】汇报`;
      const payload: Record<string, unknown> = {
        ...signFields,
        msg_type: 'interactive',
        card: {
          header: {
            title: { tag: 'plain_text', content: titleLine },
            template: 'blue',
          },
          elements: [
            {
              tag: 'markdown',
              content: cleanBody.slice(0, 3800),
            },
          ],
        },
      };
      const res = await postJsonWithTimeout(feishu.webhookUrl.trim(), payload);
      const feishuCode =
        res.data && typeof res.data === 'object' && 'code' in (res.data as Record<string, unknown>)
          ? Number((res.data as Record<string, unknown>).code)
          : 0;
      if (!res.ok || (Number.isFinite(feishuCode) && feishuCode !== 0)) {
        throw new AppError(`Feishu delivery failed (HTTP ${res.status}, code=${feishuCode}).`, {
          code: 'FEISHU_SEND_FAILED',
          statusCode: 502,
        });
      }
      return { ok: true, channelKey: 'feishu', targetId: 'default', status: res.status };
    }

    if (input.channelKey === 'telegram') {
      const tg = cfg.telegram;
      if (!tg?.enabled || !tg.botToken?.trim()) {
        throw new AppError('Telegram channel is not enabled or missing botToken.', {
          code: 'TELEGRAM_NOT_CONFIGURED',
          statusCode: 400,
        });
      }
      const chatId = (input.targetId?.trim() || tg.defaultChatId?.trim() || tg.allowedChatIds?.[0]?.trim() || '');
      if (!chatId) {
        throw new AppError('Telegram target chatId is required.', {
          code: 'TELEGRAM_CHAT_ID_REQUIRED',
          statusCode: 400,
        });
      }
      const allowedSet = new Set(
        [tg.defaultChatId, ...(tg.allowedChatIds ?? [])]
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim()),
      );
      if (allowedSet.size > 0 && !allowedSet.has(chatId)) {
        throw new AppError(`Telegram chatId "${chatId}" is not in this Bot's verified allowlist.`, {
          code: 'TELEGRAM_TARGET_UNVERIFIED',
          statusCode: 403,
        });
      }
      const text = input.title?.trim()
        ? `[${bot.name}] ${input.title.trim()}\n\n${cleanBody}`.slice(0, 4000)
        : `[${bot.name}]\n${cleanBody}`.slice(0, 4000);
      const apiUrl = `https://api.telegram.org/bot${encodeURIComponent(tg.botToken.trim())}/sendMessage`;
      const res = await postJsonWithTimeout(apiUrl, { chat_id: chatId, text });
      if (!res.ok) {
        throw new AppError(`Telegram sendMessage failed (HTTP ${res.status}).`, {
          code: 'TELEGRAM_SEND_FAILED',
          statusCode: 502,
        });
      }
      return { ok: true, channelKey: 'telegram', targetId: chatId, status: res.status };
    }

    const wh = cfg.webhook;
    if (!wh?.enabled || !wh.outboundUrl?.trim()) {
      throw new AppError('Outbound webhook channel is not enabled or missing outboundUrl.', {
        code: 'WEBHOOK_NOT_CONFIGURED',
        statusCode: 400,
      });
    }
    const bodyObj: Record<string, unknown> = {
      botId: bot.bot_id,
      botName: bot.name,
      handle: bot.handle,
      title: input.title ?? null,
      text: cleanBody,
      timestamp: new Date().toISOString(),
    };
    const serialized = JSON.stringify(bodyObj);
    const headers: Record<string, string> = {};
    if (wh.secretToken?.trim()) {
      const sig = createHmac('sha256', wh.secretToken.trim()).update(serialized).digest('hex');
      headers['X-Airhelm-Signature'] = `sha256=${sig}`;
    }
    const res = await postJsonWithTimeout(wh.outboundUrl.trim(), bodyObj, headers);
    if (!res.ok) {
      throw new AppError(`Outbound webhook failed (HTTP ${res.status}).`, {
        code: 'WEBHOOK_SEND_FAILED',
        statusCode: 502,
      });
    }
    return { ok: true, channelKey: 'webhook', targetId: 'default', status: res.status };
  },

  /**
   * Handles inbound HTTP requests to `/api/bot-webhooks/:botId/:token` (supports Feishu event
   * callbacks with `url_verification` challenge, generic CI/GitHub/Sentry webhooks with
   * `X-Airhelm-Key` session affinity and `X-Delivery-Id` idempotency, and Telegram webhooks).
   */
  async handleInboundHttpWebhook(
    botId: string,
    providedToken: string,
    headers: Record<string, string | string[] | undefined>,
    payload: Record<string, unknown>,
    query: Record<string, unknown> = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const bot = botsDb.getBotById(botId);
    if (!bot) {
      return { status: 404, body: { ok: false, error: 'Bot not found' } };
    }
    if (bot.paused) {
      return { status: 409, body: { ok: false, error: `Bot "${bot.name}" is paused` } };
    }

    const cfg = parseChannelsSafe(bot.channels_json);

    // 1. Feishu event subscription URL verification challenge
    if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
      const expectedFeishuToken = cfg.feishu?.verificationToken?.trim() || cfg.webhook?.secretToken?.trim();
      if (!safeCompareToken(expectedFeishuToken, providedToken)) {
        return { status: 401, body: { ok: false, error: 'Invalid verification token' } };
      }
      return { status: 200, body: { challenge: payload.challenge } };
    }

    // Verify token against Feishu verificationToken OR Webhook secretToken
    const feishuMatch = Boolean(
      cfg.feishu?.enabled && safeCompareToken(cfg.feishu.verificationToken, providedToken),
    );
    const webhookMatch = Boolean(
      cfg.webhook?.enabled && safeCompareToken(cfg.webhook.secretToken, providedToken),
    );
    if (!feishuMatch && !webhookMatch) {
      return { status: 401, body: { ok: false, error: 'Unauthorized webhook token or channel disabled' } };
    }

    // Idempotency deduplication (`X-Delivery-Id` / `X-GitHub-Delivery` / Feishu `header.event_id`)
    const headerEventId =
      (payload.header && typeof payload.header === 'object'
        ? String((payload.header as Record<string, unknown>).event_id ?? '')
        : '') ||
      String(headers['x-delivery-id'] ?? headers['x-github-delivery'] ?? payload.deliveryId ?? '').trim();

    if (headerEventId) {
      const dedupeKey = `${bot.bot_id}::${headerEventId}`;
      if (!recordDeliveryIdOnce(dedupeKey)) {
        return { status: 200, body: { ok: true, duplicate: true, deliveryId: headerEventId } };
      }
    }

    // Extract text & chat identity from either Feishu `im.message.receive_v1` or generic JSON payload
    let channelKey: 'feishu' | 'webhook' = feishuMatch && payload.event ? 'feishu' : 'webhook';
    let text = '';
    let externalChatId = 'default';
    let senderName = 'External Trigger';

    if (payload.event && typeof payload.event === 'object') {
      const eventObj = payload.event as Record<string, unknown>;
      const msgObj = (eventObj.message as Record<string, unknown> | undefined) ?? {};
      externalChatId = String(msgObj.chat_id ?? 'feishu-default');
      const senderObj = (eventObj.sender as Record<string, unknown> | undefined) ?? {};
      const senderIdObj = (senderObj.sender_id as Record<string, unknown> | undefined) ?? {};
      senderName = String(senderIdObj.open_id ?? senderIdObj.user_id ?? 'Feishu User');
      if (typeof msgObj.content === 'string') {
        try {
          const parsedContent = JSON.parse(msgObj.content) as { text?: string };
          text = String(parsedContent.text ?? msgObj.content);
        } catch {
          text = msgObj.content;
        }
      }
      channelKey = 'feishu';
    } else {
      text = String(
        payload.prompt ??
          payload.text ??
          payload.message ??
          (payload.body && typeof payload.body === 'string' ? payload.body : JSON.stringify(payload, null, 2)),
      ).trim();
      senderName = String(payload.sender ?? payload.source ?? 'Webhook');
    }

    const sessionKey = String(
      headers['x-airhelm-key'] ??
        headers['x-kettu-key'] ??
        query.airhelm_key ??
        query.kettu_key ??
        payload.sessionKey ??
        externalChatId,
    ).trim();

    if (!text) {
      return { status: 400, body: { ok: false, error: 'Webhook payload contained no actionable text/prompt' } };
    }

    if (!inboundHandler) {
      return { status: 503, body: { ok: false, error: 'Bot inbound handler is not initialized' } };
    }

    const projectPath =
      (typeof payload.projectPath === 'string' && payload.projectPath.trim()) ||
      (channelKey === 'feishu' ? cfg.feishu?.defaultProjectPath : cfg.webhook?.defaultProjectPath) ||
      null;

    // Dispatch asynchronously so webhook callers (like Feishu's 3-second SLA) never time out!
    void inboundHandler({
      botId: bot.bot_id,
      channelKey,
      externalChatId,
      senderName,
      text: text.slice(0, 16_000),
      sessionKey: sessionKey || null,
      deliveryId: headerEventId || null,
      projectPath,
    })
      .then(async (outcome) => {
        if (!outcome.replyText.trim()) return;
        if (channelKey === 'feishu' && cfg.feishu?.enabled && cfg.feishu.webhookUrl?.trim()) {
          await this.sendChannelMessage(bot, {
            channelKey: 'feishu',
            title: `回复 ${senderName}`,
            body: outcome.replyText,
          }).catch(() => {});
        } else if (channelKey === 'webhook' && cfg.webhook?.enabled && cfg.webhook.outboundUrl?.trim()) {
          await this.sendChannelMessage(bot, {
            channelKey: 'webhook',
            title: `Webhook 执行完成`,
            body: outcome.replyText,
          }).catch(() => {});
        }
      })
      .catch((err) => {
        console.warn('[BotChannels] Inbound webhook execution failed:', err);
      });

    return {
      status: 202,
      body: {
        ok: true,
        accepted: true,
        botId: bot.bot_id,
        channelKey,
        sessionKey: sessionKey || null,
      },
    };
  },

  /** Syncs background Telegram `getUpdates` pollers for Bots that enabled `telegram.pollInbound`. */
  syncTelegramPollers(): void {
    const bots = botsDb.listBots();
    const activeIds = new Set<string>();

    for (const bot of bots) {
      const cfg = parseChannelsSafe(bot.channels_json);
      const tg = cfg.telegram;
      if (!bot.paused && tg?.enabled && tg.pollInbound && tg.botToken?.trim()) {
        activeIds.add(bot.bot_id);
        if (!telegramPollTimers.has(bot.bot_id)) {
          this.scheduleNextTelegramPoll(bot.bot_id, 1500);
        }
      }
    }

    for (const [botId, timer] of telegramPollTimers.entries()) {
      if (!activeIds.has(botId)) {
        clearTimeout(timer);
        telegramPollTimers.delete(botId);
      }
    }
  },

  scheduleNextTelegramPoll(botId: string, delayMs: number): void {
    const existing = telegramPollTimers.get(botId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      void this.pollTelegramOnce(botId);
    }, delayMs);
    timer.unref?.();
    telegramPollTimers.set(botId, timer);
  },

  async pollTelegramOnce(botId: string): Promise<void> {
    const bot = botsDb.getBotById(botId);
    if (!bot || bot.paused) {
      telegramPollTimers.delete(botId);
      return;
    }
    const cfg = parseChannelsSafe(bot.channels_json);
    const tg = cfg.telegram;
    if (!tg?.enabled || !tg.pollInbound || !tg.botToken?.trim()) {
      telegramPollTimers.delete(botId);
      return;
    }

    let nextDelayMs = 4000;
    try {
      const offset = (tg.lastUpdateId ?? 0) + 1;
      const url = `https://api.telegram.org/bot${encodeURIComponent(tg.botToken.trim())}/getUpdates?timeout=0&offset=${offset}&limit=10`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timeout));
      if (res.ok) {
        const json = (await res.json()) as {
          ok?: boolean;
          result?: Array<{
            update_id: number;
            message?: {
              chat?: { id?: number | string; title?: string };
              from?: { username?: string; first_name?: string };
              text?: string;
            };
          }>;
        };
        const updates = Array.isArray(json.result) ? json.result : [];
        let maxUpdateId = tg.lastUpdateId ?? 0;
        const allowedSet = new Set(
          [tg.defaultChatId, ...(tg.allowedChatIds ?? [])]
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim()),
        );

        for (const upd of updates) {
          if (typeof upd.update_id === 'number' && upd.update_id > maxUpdateId) {
            maxUpdateId = upd.update_id;
          }
          const chatId = upd.message?.chat?.id !== undefined ? String(upd.message.chat.id) : '';
          const msgText = upd.message?.text?.trim() ?? '';
          if (!chatId || !msgText) continue;
          if (allowedSet.size > 0 && !allowedSet.has(chatId)) continue;

          if (inboundHandler) {
            const sender = upd.message?.from?.username || upd.message?.from?.first_name || chatId;
            void inboundHandler({
              botId: bot.bot_id,
              channelKey: 'telegram',
              externalChatId: chatId,
              senderName: sender,
              text: msgText,
              sessionKey: `tg:${chatId}`,
              projectPath: tg.defaultProjectPath ?? null,
            })
              .then(async (outcome) => {
                if (outcome.replyText.trim()) {
                  const freshBot = botsDb.getBotById(bot.bot_id);
                  if (freshBot) {
                    await this.sendChannelMessage(freshBot, {
                      channelKey: 'telegram',
                      targetId: chatId,
                      body: outcome.replyText,
                    }).catch(() => {});
                  }
                }
              })
              .catch(() => {});
          }
        }

        if (maxUpdateId > (tg.lastUpdateId ?? 0)) {
          const fresh = botsDb.getBotById(botId);
          if (fresh) {
            const freshCfg = parseChannelsSafe(fresh.channels_json);
            if (freshCfg.telegram) {
              freshCfg.telegram.lastUpdateId = maxUpdateId;
              botsDb.updateBot(botId, { channels: freshCfg });
            }
          }
        }
      }
    } catch {
      nextDelayMs = 10_000;
    }

    if (telegramPollTimers.has(botId)) {
      this.scheduleNextTelegramPoll(botId, nextDelayMs);
    }
  },

  stopAllPollers(): void {
    for (const timer of telegramPollTimers.values()) {
      clearTimeout(timer);
    }
    telegramPollTimers.clear();
  },
};
