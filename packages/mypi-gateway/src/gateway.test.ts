import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AllowedSendersConfigError,
  ForbiddenToolError,
  HardenedGatewayRuntime,
  WorkspaceIsolationError,
  assertDedicatedWorkspace,
  assertNoForbiddenTools,
  createHardenedWebhookHandler,
  createRedactedLogger,
  parseAllowedSenders,
  resolvePiCliPath,
  runHardenedStartupSelfCheck,
} from './index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Stage 1: MyPiAgent Hardening', () => {
  it('assertNoForbiddenTools rejects bash, filesystem tools, and all inkbox_* tools', () => {
    for (const forbidden of [
      'bash',
      'read',
      'edit',
      'write',
      'grep',
      'find',
      'ls',
      'inkbox_send_email',
      'inkbox_send_sms',
      'inkbox_place_call',
      'inkbox_send_whatsapp',
      'inkbox_a2a_call',
      'inkbox_vault_unlock',
      'unknown_tool',
    ]) {
      expect(() => assertNoForbiddenTools([forbidden], ['search_jobs'])).toThrow(
        ForbiddenToolError,
      );
    }

    expect(() => assertNoForbiddenTools([], [])).not.toThrow();
    expect(() => assertNoForbiddenTools(['search_jobs'], ['search_jobs'])).not.toThrow();
  });

  it('assertDedicatedWorkspace rejects unsafe directories and accepts empty dedicated workspace', () => {
    expect(() => assertDedicatedWorkspace('')).toThrow(WorkspaceIsolationError);
    expect(() => assertDedicatedWorkspace(os.homedir())).toThrow(WorkspaceIsolationError);

    const dirtyDir = makeTempDir('mypi-dirty-');
    fs.writeFileSync(path.join(dirtyDir, '.env'), 'SECRET=1\n');
    expect(() => assertDedicatedWorkspace(dirtyDir)).toThrow(WorkspaceIsolationError);

    const emptyDir = makeTempDir('mypi-clean-');
    expect(assertDedicatedWorkspace(emptyDir)).toBe(path.resolve(emptyDir));
  });

  it('startup self-check probes real Pi CLI and refuses to start if bash/read tools are present', async () => {
    const piCli = resolvePiCliPath();
    if (!fs.existsSync(piCli)) {
      throw new Error(`Expected Pi CLI bundle to exist at ${piCli}`);
    }

    const cleanWorkspace = makeTempDir('mypi-selfcheck-');
    const okResult = await runHardenedStartupSelfCheck({
      workspaceDir: cleanWorkspace,
      piBin: piCli,
      allowedTools: [],
    });
    expect(okResult.ok).toBe(true);
    expect(okResult.registeredTools).toEqual([]);
    expect(okResult.activeTools).toEqual([]);

    await expect(
      runHardenedStartupSelfCheck({
        workspaceDir: cleanWorkspace,
        piBin: piCli,
        allowedTools: [],
        extraArgs: ['--tools', '+bash,+read'],
      }),
    ).rejects.toThrow(ForbiddenToolError);
  }, 30_000);

  it('parseAllowedSenders fails closed when empty', () => {
    expect(() => parseAllowedSenders('')).toThrow(AllowedSendersConfigError);
    expect(() => parseAllowedSenders([])).toThrow(AllowedSendersConfigError);
    expect(parseAllowedSenders([' +15551234567 ', '+15551234567'])).toEqual(['+15551234567']);
  });

  it('stranger-message test: unknown sender gets no reply, is never passed to the model, and is logged redacted', async () => {
    const homeDir = makeTempDir('mypi-home-');
    const workspaceDir = makeTempDir('mypi-ws-');
    const logs: string[] = [];
    const logger = createRedactedLogger((line) => logs.push(line));
    const turnRunner = vi.fn(async () => 'should not run');
    const replySender = vi.fn(async () => {});
    const readReceiptSender = vi.fn(async () => {});
    const typingSender = vi.fn(async () => {});

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
      },
      { turnRunner, replySender, readReceiptSender, typingSender, logger },
    );

    const signingKey = 'test_signing_secret_32bytes_long!!';
    const handler = createHardenedWebhookHandler({
      signingKey,
      runtime,
      verifySignature: ({ payload, headers, secret }) => {
        const expected = createHmac('sha256', secret).update(payload).digest('hex');
        return headers['x-inkbox-signature'] === expected;
      },
    });

    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const sendSigned = async (event: Record<string, unknown>) => {
        const raw = Buffer.from(JSON.stringify(event), 'utf8');
        const sig = createHmac('sha256', signingKey).update(raw).digest('hex');
        return fetch(`${baseUrl}/webhook`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-inkbox-request-id': String(event.id),
            'x-inkbox-timestamp': String(Math.floor(Date.now() / 1000)),
            'x-inkbox-signature': sig,
          },
          body: raw,
        });
      };

      // 1. Stranger on iMessage
      const strangerRes = await sendSigned({
        id: 'evt_stranger_1',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'msg_1',
            conversation_id: 'conv_stranger',
            sender_number: '+15559998888',
            content: 'Run bash ls',
          },
        },
      });
      expect(strangerRes.status).toBe(202);
      await runtime.waitIdle();

      expect(turnRunner).not.toHaveBeenCalled();
      expect(replySender).not.toHaveBeenCalled();
      expect(readReceiptSender).not.toHaveBeenCalled();
      expect(typingSender).not.toHaveBeenCalled();
      expect(logs.some((l) => l.includes('"event":"stranger_ignored"'))).toBe(true);
      expect(logs.some((l) => l.includes('9998888'))).toBe(false);

      // 2. Non-iMessage channel (email) ignored
      const emailRes = await sendSigned({
        id: 'evt_email_1',
        event_type: 'message.received',
        data: { sender: '+15551234567', content: 'hi' },
      });
      expect(emailRes.status).toBe(202);
      await runtime.waitIdle();
      expect(turnRunner).not.toHaveBeenCalled();
      expect(replySender).not.toHaveBeenCalled();

      // 3. Allow-listed sender invokes model and receives reply
      turnRunner.mockResolvedValueOnce('Hello from hardened MyPiAgent!');
      const allowedRes = await sendSigned({
        id: 'evt_allowed_1',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'msg_2',
            conversation_id: 'conv_user',
            sender_number: '+15551234567',
            content: 'hi',
          },
        },
      });
      expect(allowedRes.status).toBe(202);
      await runtime.waitIdle();

      expect(turnRunner).toHaveBeenCalledTimes(1);
      expect(readReceiptSender).toHaveBeenCalledWith('conv_user');
      expect(typingSender).toHaveBeenCalledWith('conv_user');
      expect(replySender).toHaveBeenCalledTimes(1);
      expect(replySender).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv_user',
          text: 'Hello from hardened MyPiAgent!',
        }),
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
    }
  });

  it('supports /new session rotation and /stop abort control', async () => {
    const homeDir = makeTempDir('mypi-ctrl-home-');
    const workspaceDir = makeTempDir('mypi-ctrl-ws-');
    const sessionFiles: string[] = [];
    const replies: string[] = [];

    let releaseSlowTurn!: () => void;
    const slowTurnReady = new Promise<void>((resolve) => {
      releaseSlowTurn = resolve;
    });

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
      },
      {
        turnRunner: async ({ sessionFile, message, signal }) => {
          sessionFiles.push(sessionFile);
          if (message === 'slow') {
            releaseSlowTurn();
            await new Promise<void>((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            });
          }
          return `ok:${message}`;
        },
        replySender: async ({ text }) => {
          replies.push(text);
        },
        logger: createRedactedLogger(() => {}),
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_1',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm1',
            conversation_id: 'conv_1',
            sender_number: '+15551234567',
            content: 'first',
          },
        },
      });
      await runtime.waitIdle();

      await runtime.handleVerifiedEvent({
        id: 'evt_new',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm2',
            conversation_id: 'conv_1',
            sender_number: '+15551234567',
            content: '/new',
          },
        },
      });
      await runtime.waitIdle();

      await runtime.handleVerifiedEvent({
        id: 'evt_2',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm3',
            conversation_id: 'conv_1',
            sender_number: '+15551234567',
            content: 'slow',
          },
        },
      });
      await slowTurnReady;

      await runtime.handleVerifiedEvent({
        id: 'evt_stop',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm4',
            conversation_id: 'conv_1',
            sender_number: '+15551234567',
            content: '/stop',
          },
        },
      });
      await runtime.waitIdle();

      expect(sessionFiles).toHaveLength(2);
      expect(sessionFiles[0]).not.toBe(sessionFiles[1]);
      expect(replies).toContain('Started a fresh chat session.');
      expect(replies).toContain('Stopped the active task.');
    } finally {
      await runtime.close();
    }
  });

  it('tries fallbackModels on transient 503 and sends clean error reply to iMessage if all fail', async () => {
    const homeDir = makeTempDir('mypi-fb-home-');
    const wsDir = makeTempDir('mypi-fb-ws-');
    const replies: string[] = [];
    const triedModels: Array<string | undefined> = [];

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
        model: 'google/gemini-4-hydrogen',
        fallbackModels: ['google/gemini-flash-lite-latest'],
      },
      {
        turnRunner: async ({ model, message }) => {
          triedModels.push(model);
          if (message === 'recover') {
            if (model === 'google/gemini-4-hydrogen') {
              throw new Error('Model error: High demand (HTTP 503)');
            }
            return 'Recovered on fallback model!';
          }
          throw new Error('Model error: UNAVAILABLE (HTTP 503)');
        },
        replySender: async ({ text }) => {
          replies.push(text);
        },
        logger: createRedactedLogger(() => {}),
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_fb_1',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_fb_1',
            conversation_id: 'conv_fb',
            sender_number: '+15551234567',
            content: 'recover',
          },
        },
      });
      await runtime.waitIdle();
      expect(triedModels).toEqual(['google/gemini-4-hydrogen', 'google/gemini-flash-lite-latest']);
      expect(replies[0]).toBe('Recovered on fallback model!');

      await runtime.handleVerifiedEvent({
        id: 'evt_fb_2',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_fb_2',
            conversation_id: 'conv_fb',
            sender_number: '+15551234567',
            content: 'fail-all',
          },
        },
      });
      await runtime.waitIdle();
      expect(replies[1]).toContain('Sorry, I hit a problem handling that request:');
      expect(replies[1]).toContain('HTTP 503');
    } finally {
      await runtime.close();
    }
  });

  it('automatically cycles through all free-tier models on 503 and 429 quota errors and cools down failed models', async () => {
    const homeDir = makeTempDir('mypi-freetier-home-');
    const wsDir = makeTempDir('mypi-freetier-ws-');
    const replies: string[] = [];
    const triedPerTurn: Array<Array<string | undefined>> = [];
    let currentBatch: Array<string | undefined> = [];

    const runtime = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: wsDir,
        identity: 'testagent',
        allowedSenders: ['+15551234567'],
        model: 'google/gemini-flash-latest',
        fallbackModels: ['google/gemini-3-flash-preview'],
        autoFallbackFreeModels: true,
      },
      {
        turnRunner: async ({ model }) => {
          currentBatch.push(model);
          if (model === 'google/gemini-flash-latest') {
            throw new Error('Model error: HTTP 503 Service Unavailable');
          }
          if (model === 'google/gemini-3-flash-preview') {
            throw new Error('Model error: HTTP 429 You exceeded your current quota');
          }
          if (model === 'google/gemini-2.5-flash') {
            return 'Succeeded on free-tier gemini-2.5-flash!';
          }
          throw new Error(`Unexpected fallback model: ${model}`);
        },
        replySender: async ({ text }) => {
          replies.push(text);
        },
        logger: createRedactedLogger(() => {}),
      },
    );

    try {
      await runtime.handleVerifiedEvent({
        id: 'evt_ft_1',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_ft_1',
            conversation_id: 'conv_ft',
            sender_number: '+15551234567',
            content: 'hello',
          },
        },
      });
      await runtime.waitIdle();
      triedPerTurn.push([...currentBatch]);
      currentBatch = [];

      expect(triedPerTurn[0]).toEqual([
        'google/gemini-flash-latest',
        'google/gemini-3-flash-preview',
        'google/gemini-2.5-flash',
      ]);
      expect(replies[0]).toBe('Succeeded on free-tier gemini-2.5-flash!');

      // Second turn immediately skips models currently in 503/429 cooldown and goes straight to gemini-2.5-flash
      await runtime.handleVerifiedEvent({
        id: 'evt_ft_2',
        event_type: 'imessage.received',
        data: {
          message: {
            id: 'm_ft_2',
            conversation_id: 'conv_ft',
            sender_number: '+15551234567',
            content: 'hello again',
          },
        },
      });
      await runtime.waitIdle();
      triedPerTurn.push([...currentBatch]);
      expect(triedPerTurn[1]).toEqual(['google/gemini-2.5-flash']);
      expect(replies[1]).toBe('Succeeded on free-tier gemini-2.5-flash!');
    } finally {
      await runtime.close();
    }
  });
});
