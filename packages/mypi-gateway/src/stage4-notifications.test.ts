import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentNotificationRecord } from '@jobpilot/shared';
import {
  HardenedGatewayRuntime,
  NotificationPoller,
  createRedactedLogger,
  formatNotificationBatchVerbatim,
} from './index.js';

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

describe('Stage 4: Proactive Notification Outbox, Batching & Offline Queueing', () => {
  it('formatNotificationBatchVerbatim preserves plain text and strips markdown', () => {
    const single = formatNotificationBatchVerbatim([
      { verbatimText: 'Found **2** new matching roles today.' },
    ]);
    expect(single).toBe('Found 2 new matching roles today.');

    const multi = formatNotificationBatchVerbatim([
      { verbatimText: 'Scraping run finished (12 discovered, 3 matched).' },
      { verbatimText: 'Recruiter reply received for AI Engineer at Acme.' },
    ]);
    expect(multi).toContain('[JobPilot Updates (2)]');
    expect(multi).toContain('1. Scraping run finished (12 discovered, 3 matched).');
    expect(multi).toContain('2. Recruiter reply received for AI Engineer at Acme.');
  });

  it('queues notifications when offline, batches on reconnect, respects rate limits, and retries on send failure', async () => {
    const homeDir = makeTempDir('mypi-s4-home-');
    const wsDir = makeTempDir('mypi-s4-ws-');
    let nowMs = Date.parse('2026-12-18T10:00:00.000Z');

    const store: AgentNotificationRecord[] = [
      {
        id: 'ntf_1',
        eventType: 'task_completed',
        dedupeKey: 'k1',
        verbatimText: 'Scraping task tsk_1 finished (10 discovered, 2 matched).',
        metadata: {},
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(nowMs - 1000).toISOString(),
        deliveredAt: null,
        createdAt: new Date(nowMs - 5000).toISOString(),
      },
      {
        id: 'ntf_2',
        eventType: 'task_progress',
        dedupeKey: 'k2',
        verbatimText: 'Still checking job boards, will send your summary soon.',
        metadata: {},
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(nowMs - 1000).toISOString(),
        deliveredAt: null,
        createdAt: new Date(nowMs - 4000).toISOString(),
      },
      {
        id: 'ntf_3',
        eventType: 'reply_received',
        dedupeKey: 'k3',
        verbatimText: 'Recruiter reply received for J-abcd1234 (AI Engineer at Acme).',
        metadata: {},
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(nowMs - 1000).toISOString(),
        deliveredAt: null,
        createdAt: new Date(nowMs - 3000).toISOString(),
      },
    ];

    const ackHistory: Array<{
      deliveredIds: string[];
      retryIds: Array<{ id: string; nextAttemptIso: string; rateLimited: boolean }>;
    }> = [];

    const apiServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        if (req.url?.startsWith('/api/agent/notifications') && req.method === 'GET') {
          const due = store.filter(
            (n) =>
              n.status !== 'delivered' &&
              (!n.nextAttemptAt || Date.parse(n.nextAttemptAt) <= nowMs),
          );
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ notifications: due }));
          return;
        }
        if (req.url === '/api/agent/notifications/ack' && req.method === 'POST') {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            deliveredIds: string[];
            retryIds: Array<{ id: string; nextAttemptIso: string; rateLimited: boolean }>;
          };
          ackHistory.push(body);
          for (const id of body.deliveredIds) {
            const item = store.find((s) => s.id === id);
            if (item) item.status = 'delivered';
          }
          for (const r of body.retryIds) {
            const item = store.find((s) => s.id === r.id);
            if (item) {
              item.status = r.rateLimited ? 'rate_limited' : 'pending';
              item.attempts += 1;
              item.nextAttemptAt = r.nextAttemptIso;
            }
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({ delivered: body.deliveredIds.length, retried: body.retryIds.length }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
    const port = (apiServer.address() as { port: number }).port;
    const jobpilotApiUrl = `http://127.0.0.1:${port}`;

    const deliveredMessages: Array<{ conversationId: string; text: string }> = [];
    let failNextSend = false;

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
      },
      {
        turnRunner: async () => 'hi back',
        replySender: async ({ conversationId, text }) => {
          deliveredMessages.push({ conversationId, text });
        },
        logger: createRedactedLogger(() => {}),
      },
    );

    const poller = new NotificationPoller({
      jobpilotApiUrl,
      jobpilotToken: 'tok_notify_test',
      resolveTarget: () => runtime.getPrimaryTarget('imessage'),
      replySender: async ({ conversationId, text }) => {
        if (failNextSend) {
          throw new Error('Inkbox temporarily unreachable');
        }
        deliveredMessages.push({ conversationId, text });
      },
      logger: createRedactedLogger(() => {}),
      minDispatchIntervalMs: 10_000,
      maxPerHour: 12,
      maxBatchSize: 2,
      nowFn: () => nowMs,
    });

    try {
      // 1. Offline / no conversation target yet -> notifications stay pending in backend outbox
      const noTargetRes = await poller.flushOnce();
      expect(noTargetRes).toMatchObject({
        fetched: 3,
        delivered: 0,
        skippedReason: 'no_target_conversation',
      });
      expect(store.every((n) => n.status === 'pending')).toBe(true);

      // 2. Allow-listed inbound message establishes primary iMessage target
      await runtime.handleVerifiedEvent({
        id: 'evt_hi',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_hi',
            conversation_id: 'conv_primary_1',
            sender_number: '+15551234567',
            content: 'hi',
          },
        },
      });
      await runtime.waitIdle();
      expect(runtime.getPrimaryTarget('imessage')).toBe('conv_primary_1');

      // 3. Reconnect flush fails temporarily -> backoff retry, zero items dropped
      failNextSend = true;
      const errRes = await poller.flushOnce();
      expect(errRes).toMatchObject({
        fetched: 3,
        delivered: 0,
        deferred: 2,
        skippedReason: 'send_failed',
      });
      expect(store.every((n) => n.status !== 'delivered')).toBe(true);

      // Advance past retry backoff (15s) and restore connectivity
      nowMs += 20_000;
      failNextSend = false;

      // 4. Reconnect flush batches first 2 notifications into one digest and defers 3rd for rate-limit spacing
      const okBatch = await poller.flushOnce();
      expect(okBatch).toMatchObject({ fetched: 3, delivered: 2, deferred: 1 });
      const digest = deliveredMessages[deliveredMessages.length - 1]!;
      expect(digest.conversationId).toBe('conv_primary_1');
      expect(digest.text).toContain('[JobPilot Updates (2)]');
      expect(digest.text).toContain('Still checking job boards');

      // Advance 11s -> 3rd notification is delivered individually
      nowMs += 11_000;
      const secondBatch = await poller.flushOnce();
      expect(secondBatch).toMatchObject({ fetched: 1, delivered: 1, deferred: 0 });
      expect(store.every((n) => n.status === 'delivered')).toBe(true);
    } finally {
      await poller.stop();
      await runtime.close();
      apiServer.closeAllConnections();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
  });

  it('enforces maxPerDay proactive cap and defers remaining updates until the next 24h window', async () => {
    let nowMs = Date.parse('2026-12-18T10:00:00.000Z');
    const store: AgentNotificationRecord[] = [
      {
        id: 'd_1',
        eventType: 'task_completed',
        dedupeKey: 'day_1',
        verbatimText: 'Digest 1 finished.',
        metadata: {},
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(nowMs - 1000).toISOString(),
        deliveredAt: null,
        createdAt: new Date(nowMs - 3000).toISOString(),
      },
      {
        id: 'd_2',
        eventType: 'task_completed',
        dedupeKey: 'day_2',
        verbatimText: 'Digest 2 finished.',
        metadata: {},
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(nowMs - 1000).toISOString(),
        deliveredAt: null,
        createdAt: new Date(nowMs - 2000).toISOString(),
      },
      {
        id: 'd_3',
        eventType: 'task_completed',
        dedupeKey: 'day_3',
        verbatimText: 'Digest 3 batched for tomorrow.',
        metadata: {},
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(nowMs - 1000).toISOString(),
        deliveredAt: null,
        createdAt: new Date(nowMs - 1000).toISOString(),
      },
    ];

    const apiServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        if (req.url?.startsWith('/api/agent/notifications/ack') && req.method === 'POST') {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            deliveredIds: string[];
            retryIds: Array<{ id: string; nextAttemptIso: string; rateLimited: boolean }>;
          };
          for (const id of body.deliveredIds) {
            const item = store.find((s) => s.id === id);
            if (item) {
              item.status = 'delivered';
              item.deliveredAt = new Date(nowMs).toISOString();
            }
          }
          for (const r of body.retryIds) {
            const item = store.find((s) => s.id === r.id);
            if (item) {
              item.status = r.rateLimited ? 'rate_limited' : 'pending';
              item.nextAttemptAt = r.nextAttemptIso;
            }
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ delivered: body.deliveredIds.length }));
          return;
        }
        const due = store.filter(
          (n) =>
            n.status !== 'delivered' && (!n.nextAttemptAt || Date.parse(n.nextAttemptAt) <= nowMs),
        );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ notifications: due }));
      });
    });
    apiServer.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => apiServer.once('listening', () => resolve()));
    const addr = apiServer.address() as { port: number };

    const sent: string[] = [];
    const poller = new NotificationPoller({
      jobpilotApiUrl: `http://127.0.0.1:${addr.port}`,
      jobpilotToken: 'tok',
      resolveTarget: () => 'conv_1',
      replySender: async ({ text }) => {
        sent.push(text);
      },
      logger: createRedactedLogger(() => undefined),
      minDispatchIntervalMs: 1000,
      maxPerHour: 10,
      maxPerDay: 2,
      maxBatchSize: 1,
      nowFn: () => nowMs,
    });

    try {
      expect((await poller.flushOnce()).delivered).toBe(1);
      nowMs += 2000;
      expect((await poller.flushOnce()).delivered).toBe(1);

      // 3rd proactive message within same 24h must be rate-limited & deferred
      nowMs += 2000;
      const capped = await poller.flushOnce();
      expect(capped).toMatchObject({
        fetched: 1,
        delivered: 0,
        deferred: 1,
        skippedReason: 'rate_limited',
      });
      expect(sent).toHaveLength(2);

      // After 24h window passes, the deferred update delivers cleanly
      nowMs += 86_400_000;
      const resumed = await poller.flushOnce();
      expect(resumed).toMatchObject({ fetched: 1, delivered: 1, deferred: 0 });
      expect(sent).toHaveLength(3);
    } finally {
      await poller.stop();
      apiServer.closeAllConnections();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
  });

  it('dispatches ordered 2-part digestParts separately so neither iMessage exceeds 700 chars', async () => {
    const part1 = 'Found 1,015 jobs from 9 sources (212 new: 84 today, 128 earlier).';
    const part2 = 'Top picks:\n1. AWS Cloud Engineer - Lakshya Software, Remote, 82, posted today';
    const store: AgentNotificationRecord[] = [
      {
        id: 'dg_ntf_1',
        eventType: 'task_completed',
        dedupeKey: 'dg_k1',
        verbatimText: `${part1}\n\n${part2}`,
        metadata: { digestParts: [part1, part2] },
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
        deliveredAt: null,
        createdAt: new Date(Date.now() - 1000).toISOString(),
      },
    ];
    const apiServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        if (req.url?.startsWith('/api/agent/notifications/ack')) {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            deliveredIds: string[];
          };
          for (const id of body.deliveredIds) {
            const item = store.find((s) => s.id === id);
            if (item) item.status = 'delivered';
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ delivered: body.deliveredIds.length }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ notifications: store.filter((s) => s.status !== 'delivered') }));
      });
    });
    apiServer.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => apiServer.once('listening', () => resolve()));
    const addr = apiServer.address() as { port: number };
    const sent: string[] = [];
    const poller = new NotificationPoller({
      jobpilotApiUrl: `http://127.0.0.1:${addr.port}`,
      jobpilotToken: 'tok',
      resolveTarget: () => 'conv_1',
      replySender: async ({ text }) => {
        sent.push(text);
      },
      logger: createRedactedLogger(() => undefined),
    });
    try {
      const res = await poller.flushOnce();
      expect(res.delivered).toBe(1);
      expect(sent).toEqual([part1, part2]);
    } finally {
      await poller.stop();
      apiServer.closeAllConnections();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
  });

  it('pauses proactive notifications on Inkbox unanswered_message_quota_exceeded 429 and resumes after user replies', async () => {
    const store: Array<{ id: string; verbatimText: string; status: string; attempts: number }> = [
      {
        id: 'notif-quota-1',
        verbatimText: 'Run digest ready.',
        status: 'pending',
        attempts: 0,
      },
    ];
    const apiServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        if (req.url?.startsWith('/api/agent/notifications/ack')) {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            deliveredIds: string[];
          };
          for (const id of body.deliveredIds) {
            const item = store.find((s) => s.id === id);
            if (item) item.status = 'delivered';
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ delivered: body.deliveredIds.length }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ notifications: store.filter((s) => s.status !== 'delivered') }));
      });
    });
    apiServer.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => apiServer.once('listening', () => resolve()));
    const addr = apiServer.address() as { port: number };
    let quotaExceeded = true;
    let sendCalls = 0;
    const poller = new NotificationPoller({
      jobpilotApiUrl: `http://127.0.0.1:${addr.port}`,
      jobpilotToken: 'tok',
      minDispatchIntervalMs: 0,
      resolveTarget: () => 'conv_1',
      replySender: async () => {
        sendCalls += 1;
        if (quotaExceeded) {
          throw new Error(
            'HTTP 429: {"error":"imessage_unanswered_message_quota_exceeded","limit":30}',
          );
        }
      },
      logger: createRedactedLogger(() => undefined),
    });
    try {
      const first = await poller.flushOnce();
      expect(first.skippedReason).toBe('unanswered_quota_paused');
      expect(sendCalls).toBe(1);

      // Next poll does NOT hammer Inkbox while paused
      const second = await poller.flushOnce();
      expect(second.skippedReason).toBe('unanswered_quota_paused');
      expect(sendCalls).toBe(1);

      // Once user replies in iMessage, noteUserReplied() clears the pause immediately
      quotaExceeded = false;
      poller.noteUserReplied();
      const third = await poller.flushOnce();
      expect(third.delivered).toBe(1);
      expect(sendCalls).toBe(2);
    } finally {
      await poller.stop();
      apiServer.closeAllConnections();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
  });
});
