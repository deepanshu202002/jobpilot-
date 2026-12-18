import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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

describe('Phase 4 Gateway: Deterministic YES Confirmation & Outgoing Grounding Verifier', () => {
  it('intercepts "YES <code>" deterministically without calling LLM using separate humanApprovalToken', async () => {
    const homeDir = makeTempDir('mypi-p4-home-');
    const wsDir = makeTempDir('mypi-p4-ws-');

    const confirmCalls: Array<{ auth?: string; code?: string }> = [];
    const apiServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        if (req.url === '/api/agent/human-confirm' && req.method === 'POST') {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            confirmationCode?: string;
          };
          confirmCalls.push({
            auth: req.headers.authorization,
            code: parsed.confirmationCode,
          });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              replyText: 'Dry-run preview saved for AI Engineer at Swiggy.',
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    apiServer.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => apiServer.once('listening', () => resolve()));
    const addr = apiServer.address() as { port: number };

    let llmCalls = 0;
    const sentReplies: string[] = [];
    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'mypiagent',
        allowedSenders: ['+15551234567'],
        allowedTools: ['get_digest_items'],
        jobpilotApiUrl: `http://127.0.0.1:${addr.port}`,
        jobpilotToken: 'agent_secret_tok',
        humanApprovalToken: 'human_decision_secret_tok',
      },
      {
        logger: createRedactedLogger(() => undefined),
        turnRunner: async () => {
          llmCalls += 1;
          return 'Should NOT be called on YES 4821';
        },
        replySender: async ({ text }) => {
          sentReplies.push(text);
        },
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_yes_1',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_yes_1',
            conversation_id: 'conv_1',
            sender_number: '+15551234567',
            content: 'yes 4821',
          },
        },
      });
      await runtime.waitIdle();

      expect(llmCalls).toBe(0);
      expect(confirmCalls).toEqual([{ auth: 'Bearer human_decision_secret_tok', code: '4821' }]);
      expect(sentReplies).toEqual(['Dry-run preview saved for AI Engineer at Swiggy.']);

      // Direct dashboard bridge turn also enforces deterministic YES handling
      const bridgeRes = await runtime.handleDirectTurn({ sessionId: 's1', message: 'YES 9102' });
      expect(llmCalls).toBe(0);
      expect(confirmCalls[1]!.code).toBe('9102');
      expect(bridgeRes).toContain('Dry-run preview saved');
    } finally {
      await runtime.close();
      apiServer.closeAllConnections();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
  });

  it('replaces hallucinated links/counts from LLM with verified backend payload output', async () => {
    const homeDir = makeTempDir('mypi-p4-ver-home-');
    const wsDir = makeTempDir('mypi-p4-ver-ws-');

    const sentReplies: string[] = [];
    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'mypiagent',
        allowedSenders: ['+15551234567'],
      },
      {
        logger: createRedactedLogger(() => undefined),
        turnRunner: async (params) => {
          params.onToolResult?.({
            status: 'ok',
            cardsText: [
              '1. AI Engineer - Swiggy\nBengaluru (On-site) | posted today | linkedin\nScore: 86/100\nLink: https://www.linkedin.com/jobs/view/9001',
            ],
            groundedData: {
              urls: ['https://www.linkedin.com/jobs/view/9001'],
              titles: ['AI Engineer'],
              numbers: ['1', '86', '100'],
            },
          });
          return 'Found score 99 at https://fake-phishing.example/job/999!';
        },
        replySender: async ({ text }) => {
          sentReplies.push(text);
        },
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_ver_1',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_ver_1',
            conversation_id: 'conv_1',
            sender_number: '+15551234567',
            content: 'details 1',
          },
        },
      });
      await runtime.waitIdle();

      expect(sentReplies).toHaveLength(1);
      expect(sentReplies[0]).not.toContain('https://fake-phishing.example');
      expect(sentReplies[0]).not.toContain('99');
      expect(sentReplies[0]).toContain('AI Engineer - Swiggy');
      expect(sentReplies[0]).toContain('https://www.linkedin.com/jobs/view/9001');
    } finally {
      await runtime.close();
    }
  });
});
