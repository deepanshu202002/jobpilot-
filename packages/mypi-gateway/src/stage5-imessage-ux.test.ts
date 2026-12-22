import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HardenedGatewayRuntime, createRedactedLogger } from './index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('F4: iMessage Experience (Read Receipt, Typing, Humble Ack, Safe Errors)', () => {
  it('sends read receipt & typing indicator, skips ack on fast replies, and sends humble ack on slow turns', async () => {
    const homeDir = makeTempDir('mypi-ux-home-');
    const wsDir = makeTempDir('mypi-ux-ws-');
    const sent: Array<{ text: string; idempotencyKey: string }> = [];
    const readReceipts: string[] = [];
    const typings: string[] = [];

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlow = r;
    });

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
        ackDelayMs: 40,
      },
      {
        logger: createRedactedLogger(() => {}),
        readReceiptSender: async (conv) => {
          readReceipts.push(conv);
        },
        typingSender: async (conv) => {
          typings.push(conv);
        },
        replySender: async ({ text, idempotencyKey }) => {
          sent.push({ text, idempotencyKey });
        },
        turnRunner: async ({ message }) => {
          if (message === 'slow-search') {
            await slowGate;
            return 'Found 3 matching AI Engineer jobs.';
          }
          return 'Quick reply!';
        },
      },
    );

    try {
      // Fast reply -> 1 message only (no redundant ack)
      await runtime.handleVerifiedEvent({
        id: 'evt_fast',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_fast',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: 'hi',
          },
        },
      });
      await runtime.waitIdle();
      expect(readReceipts).toEqual(['conv_u']);
      expect(typings).toContain('conv_u');
      expect(sent.map((s) => s.text)).toEqual(['Quick reply!']);

      // Slow turn -> fires humble ack while waiting, then sends final reply cleanly
      sent.length = 0;
      const ackPromise = runtime.handleVerifiedEvent({
        id: 'evt_slow',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_slow',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: 'slow-search',
          },
        },
      });
      await ackPromise;
      await new Promise((r) => setTimeout(r, 90));
      expect(sent.length).toBe(1);
      expect(sent[0]!.text).toMatch(/moment|pulling|working|checking|details|on that|on it/i);

      releaseSlow();
      await runtime.waitIdle();
      expect(sent.length).toBe(2);
      expect(sent[1]!.text).toBe('Found 3 matching AI Engineer jobs.');
      expect(sent[0]!.idempotencyKey).not.toBe(sent[1]!.idempotencyKey);
    } finally {
      await runtime.close();
    }
  });

  it('scrubs raw SQL/stack/file-path internal errors before sending an iMessage error reply', async () => {
    const homeDir = makeTempDir('mypi-err-home-');
    const wsDir = makeTempDir('mypi-err-ws-');
    const replies: string[] = [];

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
        ackDelayMs: 0,
      },
      {
        logger: createRedactedLogger(() => {}),
        replySender: async ({ text }) => {
          replies.push(text);
        },
        turnRunner: vi.fn(async () => {
          throw new Error(
            'SQLITE_ERROR: near "SELECT" in E:\\jobpilot\\secret.db {"token":"secret_tok_99"} at Object.run (file:///E:/jobpilot/apps/server/dist/app.js:42:9)',
          );
        }),
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_raw_err',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_err',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: 'check status',
          },
        },
      });
      await runtime.waitIdle();

      expect(replies).toHaveLength(1);
      expect(replies[0]).toContain('Sorry, I hit a problem');
      expect(replies[0]).not.toContain('SQLITE_ERROR');
      expect(replies[0]).not.toContain('secret.db');
      expect(replies[0]).not.toContain('secret_tok_99');
      expect(replies[0]).not.toContain('Object.run');
    } finally {
      await runtime.close();
    }
  });

  it('handles "stop everything" and "ask me before applying" immediately without LLM confirmation', async () => {
    const homeDir = makeTempDir('mypi-stop-home-');
    const wsDir = makeTempDir('mypi-stop-ws-');
    const replies: string[] = [];
    const downgradeCalls: Array<{ stopAll: boolean; reason?: string }> = [];
    const turnRunner = vi.fn(async () => 'Should not run LLM for instant downgrade/stop');

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
        jobpilotApiUrl: 'http://127.0.0.1:4310',
        jobpilotToken: 'jp_tok_test',
        ackDelayMs: 0,
      },
      {
        logger: createRedactedLogger(() => {}),
        replySender: async ({ text }) => {
          replies.push(text);
        },
        turnRunner,
        fetchImpl: async (url, init) => {
          expect(String(url)).toContain('/api/agent/permissions/downgrade');
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { stopAll: boolean; reason?: string };
          downgradeCalls.push(parsed);
          return new Response(
            JSON.stringify({
              replyText: parsed.stopAll
                ? 'Stopped active automation and paused everything.'
                : 'Updated assistant mode: Asking before every application.',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        },
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_stop_all',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_stop',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: 'stop everything',
          },
        },
      });
      await runtime.handleVerifiedEvent({
        id: 'evt_ask_first',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_ask',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: 'for now ask me before applying',
          },
        },
      });
      await runtime.waitIdle();

      expect(turnRunner).not.toHaveBeenCalled();
      expect(downgradeCalls.map((c) => c.stopAll)).toEqual([true, false]);
      expect(replies).toEqual([
        'Stopped active automation and paused everything.',
        'Updated assistant mode: Asking before every application.',
      ]);
    } finally {
      await runtime.close();
    }
  });

  it('handles iMessage resume PDF attachments (with empty text caption) via bounded download and provides clean dashboard fallback on invalid attachments', async () => {
    const homeDir = makeTempDir('mypi-media-home-');
    const wsDir = makeTempDir('mypi-media-ws-');
    const replies: string[] = [];
    const uploadedPayloads: Array<{ filename: string; roleTag?: string; sizeBytes: number }> = [];
    const turnRunner = vi.fn(async () => 'Should not call LLM for deterministic resume upload');

    const pdfBytes = Buffer.from('%PDF-1.4\nBT (Deepanshu Resume) Tj ET\n%%EOF', 'utf8');

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
        jobpilotApiUrl: 'http://127.0.0.1:4310',
        jobpilotToken: 'jp_tok_test',
        inkboxApiKey: 'InkboxSecretKey_123',
        ackDelayMs: 0,
      },
      {
        logger: createRedactedLogger(() => {}),
        replySender: async ({ text }) => {
          replies.push(text);
        },
        turnRunner,
        fetchImpl: async (url, init) => {
          const target = String(url);
          if (target.startsWith('https://cdn.inkbox.ai/media/')) {
            // Inkbox CDN receives x-api-key; foreign hosts must NEVER receive it
            expect((init?.headers as Record<string, string>)['x-api-key']).toBe(
              'InkboxSecretKey_123',
            );
            return new Response(pdfBytes, {
              status: 200,
              headers: { 'content-type': 'application/pdf' },
            });
          }
          if (target.includes('/api/agent/resumes/inbound')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              filename: string;
              roleTag?: string;
              dataBase64: string;
            };
            uploadedPayloads.push({
              filename: body.filename,
              roleTag: body.roleTag,
              sizeBytes: Buffer.from(body.dataBase64, 'base64').length,
            });
            return new Response(
              JSON.stringify({
                replyText:
                  'Parsed CV.pdf (4 facts found, tag: AI Engineer). Let me know if these look right.',
              }),
              { status: 201, headers: { 'content-type': 'application/json' } },
            );
          }
          throw new Error(`Unexpected fetch: ${target}`);
        },
      },
    );

    try {
      // Stranger sending media must still be ignored
      const stranger = await runtime.handleVerifiedEvent({
        id: 'evt_stranger_media',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_stranger_media',
            conversation_id: 'conv_s',
            sender_number: '+19998887777',
            content: null,
            media: [
              {
                id: 'med_s',
                content_type: 'application/pdf',
                size: 100,
                url: 'https://cdn.inkbox.ai/media/stranger.pdf',
              },
            ],
          },
        },
      });
      expect(stranger).toBe('ignored');

      // Owner sends PDF attachment with NO text caption
      const accepted = await runtime.handleVerifiedEvent({
        id: 'evt_owner_pdf',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_pdf',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: null,
            media: [
              {
                id: 'med_1',
                content_type: 'application/pdf',
                size: pdfBytes.length,
                url: 'https://cdn.inkbox.ai/media/resume.pdf',
              },
            ],
          },
        },
      });
      expect(accepted).toBe('accepted');

      // Unsupported image attachment -> clean guidance with dashboard upload link
      await runtime.handleVerifiedEvent({
        id: 'evt_owner_png',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_png',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: null,
            media: [
              {
                id: 'med_2',
                content_type: 'image/png',
                size: 512,
                url: 'https://cdn.inkbox.ai/media/photo.png',
              },
            ],
          },
        },
      });

      await runtime.waitIdle();
      expect(turnRunner).not.toHaveBeenCalled();
      expect(uploadedPayloads).toHaveLength(1);
      expect(uploadedPayloads[0]!.sizeBytes).toBe(pdfBytes.length);
      expect(replies[0]).toContain('Parsed CV.pdf');
      expect(replies[1]).toMatch(/PDF or DOCX.*profile/i);
    } finally {
      await runtime.close();
    }
  });

  it('scrubs raw token budget and internal tool names before sending iMessage replies', async () => {
    const homeDir = makeTempDir('mypi-budget-scrub-home-');
    const wsDir = makeTempDir('mypi-budget-scrub-ws-');
    const replies: string[] = [];

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
        ackDelayMs: 0,
      },
      {
        logger: createRedactedLogger(() => {}),
        replySender: async ({ text }) => {
          replies.push(text);
        },
        turnRunner: async () =>
          'Stopped cleanly: token budget reached (89363/60000 tokens).\nTools completed (4): prepare_application, check_connections, get_system_status, login_website.\nRemaining work can be continued in your next message.',
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_budget_scrub',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_budget',
            conversation_id: 'conv_u',
            sender_number: '+15551234567',
            content: 'apply to 1',
          },
        },
      });
      await runtime.waitIdle();
      expect(replies).toHaveLength(1);
      expect(replies[0]).not.toContain('89363/60000');
      expect(replies[0]).not.toContain('prepare_application');
      expect(replies[0]).toMatch(/stopped cleanly|paused|finished/i);
    } finally {
      await runtime.close();
    }
  });
});
