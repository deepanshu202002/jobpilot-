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

describe('Phase 5: Gateway Deterministic OTP & RETRY LOGIN Relay', () => {
  it('routes OTP codes and RETRY LOGIN deterministically via humanApprovalToken without hitting the LLM or logging secrets', async () => {
    const workspaceDir = makeTempDir('mypi-otp-gw-ws-');
    const homeDir = makeTempDir('mypi-otp-gw-data-');
    const seenLogs: string[] = [];
    const llmCalls: string[] = [];
    const forwardedCalls: Array<{
      url: string;
      auth: string | null;
      body: Record<string, unknown> | null;
    }> = [];
    let pendingOtp = true;

    const gateway = new HardenedGatewayRuntime(
      {
        identity: 'mypiagent@inkbox.ai',
        workspaceDir,
        homeDir,
        allowedSenders: ['+919999000111'],
        allowedTools: ['search_jobs'],
        jobpilotApiUrl: 'http://127.0.0.1:4310',
        jobpilotToken: 'agent_tok_123',
        humanApprovalToken: 'human_tok_secret',
      },
      {
        logger: createRedactedLogger((line: string) => seenLogs.push(line)),
        replySender: async () => undefined,
        turnRunner: async (req) => {
          llmCalls.push(req.message);
          return `LLM reply to: ${req.message}`;
        },
        fetchImpl: (async (url: string | URL, init?: RequestInit) => {
          const u = String(url);
          if (u.endsWith('/api/agent/otp-pending')) {
            return new Response(
              JSON.stringify(pendingOtp ? { pending: true, takeoverId: 'tkv_1' } : { pending: false }),
              { status: 200 },
            );
          }
          if (u.endsWith('/api/agent/otp-submit')) {
            const headers = new Headers(init?.headers);
            forwardedCalls.push({
              url: u,
              auth: headers.get('authorization'),
              body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
            });
            return new Response(
              JSON.stringify({ ok: true, replyText: 'Verification accepted. Signed in.' }),
              { status: 200 },
            );
          }
          return new Response('{}', { status: 404 });
        }) as typeof fetch,
      },
    );

    const prefixedReply = await gateway.handleDirectTurn({
      sessionId: 'sess-1',
      message: 'CODE 739104',
    });
    expect(prefixedReply).toContain('Verification accepted');
    expect(llmCalls).toEqual([]);
    expect(forwardedCalls[0]).toEqual({
      url: 'http://127.0.0.1:4310/api/agent/otp-submit',
      auth: 'Bearer human_tok_secret',
      body: {
        action: 'submit_code',
        code: '739104',
        sender: undefined,
        channel: 'dashboard',
      },
    });
    expect(seenLogs.join('\n')).not.toContain('739104');

    const bareReply = await gateway.handleDirectTurn({
      sessionId: 'sess-1',
      message: '842019',
    });
    expect(bareReply).toContain('Verification accepted');
    expect(forwardedCalls[1]?.body?.code).toBe('842019');
    expect(llmCalls).toEqual([]);

    const retryReply = await gateway.handleDirectTurn({
      sessionId: 'sess-1',
      message: 'RETRY LOGIN naukri',
    });
    expect(retryReply).toContain('Verification accepted');
    expect(forwardedCalls[2]?.body).toEqual({
      action: 'retry_login',
      providerHint: 'naukri',
      sender: undefined,
      channel: 'dashboard',
    });
    expect(llmCalls).toEqual([]);

    // When no OTP takeover is waiting, bare numbers must go to normal LLM conversation
    pendingOtp = false;
    const normalYearReply = await gateway.handleDirectTurn({
      sessionId: 'sess-1',
      message: '2026',
    });
    expect(normalYearReply).toBe('LLM reply to: 2026');
    expect(llmCalls).toEqual(['2026']);

    await gateway.close();
  });
});
