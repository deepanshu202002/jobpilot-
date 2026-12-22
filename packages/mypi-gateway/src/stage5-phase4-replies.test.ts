import fs from 'node:fs';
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

describe('Phase 1 Gateway: Removal of Confirmation Codes & Outgoing Grounding Verifier', () => {
  it('routes "yes" and "yes 4821" normally without deterministic confirmation-code interception', async () => {
    const homeDir = makeTempDir('mypi-p4-home-');
    const wsDir = makeTempDir('mypi-p4-ws-');

    const sentReplies: string[] = [];
    let llmCalls = 0;
    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'mypiagent',
        allowedSenders: ['+15551234567'],
        allowedTools: ['get_digest_items'],
        jobpilotApiUrl: 'http://127.0.0.1:4310',
        jobpilotToken: 'agent_secret_tok',
        humanApprovalToken: 'human_decision_secret_tok',
        ackDelayMs: 0,
      },
      {
        logger: createRedactedLogger(() => undefined),
        turnRunner: async ({ message }) => {
          llmCalls += 1;
          return `Handled naturally: ${message}`;
        },
        replySender: async ({ text }) => {
          sentReplies.push(text);
        },
        fetchImpl: async () => {
          throw new Error('Must NOT call removed /api/agent/human-confirm endpoint');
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

      expect(llmCalls).toBe(1);
      expect(sentReplies[0]).toContain('Handled naturally: yes 4821');

      const bridgeRes = await runtime.handleDirectTurn({ sessionId: 's1', message: 'yes' });
      expect(llmCalls).toBe(2);
      expect(bridgeRes).toContain('Handled naturally: yes');
    } finally {
      await runtime.close();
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
