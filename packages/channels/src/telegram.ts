import fs from 'node:fs';
import { Bot, InlineKeyboard, InputFile } from 'grammy';
import type { SecretsVault } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import { formatOutreachApprovalText } from './templates.js';
import type { ApprovalRequestPayload, Channel, OutreachApprovalPayload } from './types.js';

export interface TelegramConfig {
  token: string;
  chatId?: string;
}

export type DecisionHandler = (
  approvalId: string,
  decision: 'approved' | 'skipped',
) => Promise<void>;

export class TelegramChannel implements Channel {
  readonly id = 'telegram';
  readonly name = 'Telegram';

  private bot: Bot | null = null;
  private running = false;
  private pendingAnswerResolve: ((text: string) => void) | null = null;
  private pendingAnswerReject: ((err: Error) => void) | null = null;

  constructor(
    private readonly settingsRepo: SettingsRepository,
    private readonly vault: SecretsVault,
    private readonly onDecision: DecisionHandler,
    private readonly handlers?: {
      onTriggerRun?: () => Promise<string>;
      onStatus?: () => string;
      onOutreachDecision?: (
        outreachId: string,
        decision: 'approved' | 'discarded',
      ) => Promise<void>;
    },
  ) {}

  private loadConfig(): TelegramConfig | null {
    const storedToken = this.settingsRepo.get<{ ciphertext: string }>('telegram_bot_token');
    const token = storedToken?.ciphertext
      ? this.vault.decrypt(storedToken.ciphertext)
      : process.env.TELEGRAM_BOT_TOKEN;
    if (!token) return null;

    const storedChat = this.settingsRepo.get<{ chatId: string }>('telegram_chat_id');
    const chatId = storedChat?.chatId ?? process.env.TELEGRAM_CHAT_ID;
    return { token, chatId };
  }

  isConfigured(): boolean {
    const cfg = this.loadConfig();
    return Boolean(cfg?.token && cfg?.chatId);
  }

  getStatus(): { hasToken: boolean; chatId: string | null; running: boolean } {
    const cfg = this.loadConfig();
    return {
      hasToken: Boolean(cfg?.token),
      chatId: cfg?.chatId ?? null,
      running: this.running,
    };
  }

  saveCredentials(token: string, chatId?: string): void {
    this.settingsRepo.set('telegram_bot_token', {
      ciphertext: this.vault.encrypt(token.trim()),
    });
    if (chatId && chatId.trim().length > 0) {
      this.settingsRepo.set('telegram_chat_id', { chatId: chatId.trim() });
    }
  }

  async testConnection(
    tokenOverride?: string,
  ): Promise<{ ok: boolean; username?: string; error?: string }> {
    const cfg = this.loadConfig();
    const token = tokenOverride?.trim() || cfg?.token;
    if (!token) {
      return { ok: false, error: 'Telegram bot token is not configured' };
    }
    try {
      const bot = new Bot(token);
      const me = await bot.api.getMe();
      return { ok: true, username: me.username };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async start(): Promise<void> {
    if (this.running) return;
    const cfg = this.loadConfig();
    if (!cfg?.token) return;

    const bot = new Bot(cfg.token);
    this.bot = bot;

    bot.command('start', async (ctx) => {
      const chatId = String(ctx.chat.id);
      this.settingsRepo.set('telegram_chat_id', { chatId });
      await ctx.reply(
        `jobpilot linked to chat ${chatId}. You will receive job approvals and prompts here.`,
      );
    });

    bot.command('link', async (ctx) => {
      const chatId = String(ctx.chat.id);
      this.settingsRepo.set('telegram_chat_id', { chatId });
      await ctx.reply(`Linked chat ${chatId} to jobpilot.`);
    });

    bot.command('help', async (ctx) => {
      await ctx.reply(
        [
          'jobpilot Telegram commands:',
          '/status - Show pending approvals and schedule',
          '/run - Start a manual job discovery + tailoring run',
          'Tap Apply/Skip on job cards, or reply directly when asked for missing form fields/OTPs.',
        ].join('\n'),
      );
    });

    bot.command('status', async (ctx) => {
      const summary = this.handlers?.onStatus?.() ?? 'jobpilot bot is online and waiting.';
      await ctx.reply(summary);
    });

    bot.command('run', async (ctx) => {
      if (!this.handlers?.onTriggerRun) {
        await ctx.reply('Run trigger is not available right now.');
        return;
      }
      try {
        const runId = await this.handlers.onTriggerRun();
        await ctx.reply(`Started jobpilot discovery run: ${runId}`);
      } catch (err) {
        await ctx.reply(`Could not start run: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    bot.callbackQuery(/^(approve|skip):(.+)$/, async (ctx) => {
      const action = ctx.match[1] as 'approve' | 'skip';
      const approvalId = ctx.match[2]!;
      const decision = action === 'approve' ? 'approved' : 'skipped';
      try {
        await this.onDecision(approvalId, decision);
        await ctx.answerCallbackQuery({
          text: decision === 'approved' ? 'Approved!' : 'Skipped.',
        });
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch (err) {
        await ctx.answerCallbackQuery({
          text: err instanceof Error ? err.message : 'Decision failed',
        });
      }
    });

    bot.callbackQuery(/^outreach_(approve|skip):(.+)$/, async (ctx) => {
      const action = ctx.match[1] as 'approve' | 'skip';
      const outreachId = ctx.match[2]!;
      const decision = action === 'approve' ? 'approved' : 'discarded';
      try {
        if (!this.handlers?.onOutreachDecision) {
          throw new Error('Outreach approval handler unavailable');
        }
        await this.handlers.onOutreachDecision(outreachId, decision);
        await ctx.answerCallbackQuery({
          text: decision === 'approved' ? 'Email approved!' : 'Email discarded.',
        });
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch (err) {
        await ctx.answerCallbackQuery({
          text: err instanceof Error ? err.message : 'Decision failed',
        });
      }
    });

    bot.on('message:text', async (ctx) => {
      const cfgNow = this.loadConfig();
      if (cfgNow?.chatId && String(ctx.chat.id) !== cfgNow.chatId) {
        return;
      }
      if (this.pendingAnswerResolve) {
        const resolve = this.pendingAnswerResolve;
        this.pendingAnswerResolve = null;
        this.pendingAnswerReject = null;
        resolve(ctx.message.text.trim());
        return;
      }
      const text = ctx.message.text.trim();
      if (!text.startsWith('/')) {
        await ctx.reply(
          'Telegram handles notifications, /status, /run, and approval buttons only. Talk to MyPiAgent on iMessage or Dashboard Chat.',
        );
      }
    });

    bot.catch((err) => {
      console.error('Telegram bot error:', err.message);
    });

    this.running = true;
    // Webhook-free long polling in background
    void bot.start({ drop_pending_updates: false }).catch(() => {
      this.running = false;
    });
  }

  async stop(): Promise<void> {
    if (this.pendingAnswerReject) {
      this.pendingAnswerReject(new Error('Telegram channel stopped'));
      this.pendingAnswerResolve = null;
      this.pendingAnswerReject = null;
    }
    if (this.bot && this.running) {
      await this.bot.stop();
    }
    this.running = false;
    this.bot = null;
  }

  async sendApprovalRequest(payload: ApprovalRequestPayload): Promise<string | null> {
    const cfg = this.loadConfig();
    if (!cfg?.token || !cfg.chatId) return null;
    const bot = this.bot ?? new Bot(cfg.token);

    const keyboard = new InlineKeyboard()
      .text('Apply', `approve:${payload.approvalId}`)
      .text('Skip', `skip:${payload.approvalId}`);

    const text = [
      `${payload.job.title} at ${payload.job.company}`,
      `${payload.job.location}${payload.job.remote ? ' (Remote)' : ''}`,
      payload.score ? `Score: ${payload.score.score}/100` : '',
      payload.resume ? `Resume: ${payload.resume.label}` : '',
      payload.job.url,
    ]
      .filter(Boolean)
      .join('\n');
    const msg = await bot.api.sendMessage(cfg.chatId, text, {
      reply_markup: keyboard,
    });
    if (payload.resumePdfPath && fs.existsSync(payload.resumePdfPath)) {
      await bot.api.sendDocument(cfg.chatId, new InputFile(payload.resumePdfPath), {
        caption: `Tailored resume for ${payload.job.title} @ ${payload.job.company}`,
      });
    }
    return String(msg.message_id);
  }

  async sendOutreachApprovalRequest(payload: OutreachApprovalPayload): Promise<string | null> {
    const cfg = this.loadConfig();
    if (!cfg?.token || !cfg.chatId) return null;
    const bot = this.bot ?? new Bot(cfg.token);
    const keyboard = new InlineKeyboard()
      .text('Approve Email', `outreach_approve:${payload.outreachId}`)
      .text('Skip Email', `outreach_skip:${payload.outreachId}`);

    const msg = await bot.api.sendMessage(cfg.chatId, formatOutreachApprovalText(payload), {
      reply_markup: keyboard,
    });
    return String(msg.message_id);
  }

  async sendNotification(message: string): Promise<void> {
    const cfg = this.loadConfig();
    if (!cfg?.token || !cfg.chatId) return;
    const bot = this.bot ?? new Bot(cfg.token);
    await bot.api.sendMessage(cfg.chatId, message);
  }

  async askQuestion(prompt: string, timeoutMs = 120_000): Promise<string> {
    const cfg = this.loadConfig();
    if (!cfg?.token || !cfg.chatId) {
      throw new Error('Telegram channel is not linked');
    }
    const bot = this.bot ?? new Bot(cfg.token);
    await bot.api.sendMessage(cfg.chatId, prompt);

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingAnswerReject) {
          this.pendingAnswerResolve = null;
          this.pendingAnswerReject = null;
          reject(new Error('Timed out waiting for Telegram reply'));
        }
      }, timeoutMs);

      this.pendingAnswerResolve = (val: string) => {
        clearTimeout(timer);
        resolve(val);
      };
      this.pendingAnswerReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  }
}
