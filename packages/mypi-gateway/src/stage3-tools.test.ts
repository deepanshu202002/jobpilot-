import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ForbiddenToolError,
  HardenedGatewayRuntime,
  JOBPILOT_GATED_TOOLS,
  JOBPILOT_READ_TOOLS,
  JOBPILOT_TOOL_NAMES,
  JOBPILOT_TOOL_SPECS,
  JOBPILOT_WRITE_TOOLS,
  hardenedMyPiExtension,
  invokeJobPilotBackendTool,
  resolvePiCliPath,
  runHardenedPiTurn,
  runHardenedStartupSelfCheck,
  type PiExtensionApiLike,
  type PiRegisteredToolDef,
  type TurnTelemetry,
} from './index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.INKBOX_PI_HARDENED_TURN;
  delete process.env.INKBOX_PI_SELF_CHECK;
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Stage 3: MyPiAgent JobPilot Tools & Budgets', () => {
  it('registers all 30 JobPilot tools cleanly on real Pi CLI and still blocks bash/read', async () => {
    const piCli = resolvePiCliPath();
    if (!fs.existsSync(piCli)) {
      throw new Error(`Expected Pi CLI bundle at ${piCli}`);
    }

    const ws = makeTempDir('mypi-stage3-ws-');
    const res = await runHardenedStartupSelfCheck({
      workspaceDir: ws,
      piBin: piCli,
      allowedTools: [...JOBPILOT_TOOL_NAMES],
    });

    expect(res.ok).toBe(true);
    expect(res.registeredTools.length).toBe(JOBPILOT_TOOL_NAMES.length);
    for (const toolName of JOBPILOT_TOOL_NAMES) {
      expect(res.registeredTools).toContain(toolName);
    }
    expect(res.registeredTools).not.toContain('bash');
    expect(res.registeredTools).not.toContain('read');

    await expect(
      runHardenedStartupSelfCheck({
        workspaceDir: ws,
        piBin: piCli,
        allowedTools: [...JOBPILOT_TOOL_NAMES],
        extraArgs: ['--tools', '+bash,+read'],
      }),
    ).rejects.toThrow(ForbiddenToolError);
  }, 30_000);

  it('validates tool schemas, sends scoped auth headers, truncates huge bodies, and handles unreachable backend without leaking token', async () => {
    expect(JOBPILOT_READ_TOOLS).toHaveLength(25);
    expect(JOBPILOT_WRITE_TOOLS).toHaveLength(37);
    expect(JOBPILOT_GATED_TOOLS).toHaveLength(7);
    expect(JOBPILOT_TOOL_NAMES.some((n) => /get_password|dump_secret/i.test(n))).toBe(false);

    const captured: Array<{
      method: string;
      url: string;
      auth: string | undefined;
      reqId: string | undefined;
      untrusted: string | undefined;
      body: string;
    }> = [];

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        captured.push({
          method: req.method ?? '',
          url: req.url ?? '',
          auth: req.headers.authorization,
          reqId: req.headers['x-request-id'] as string | undefined,
          untrusted: req.headers['x-untrusted-trigger'] as string | undefined,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (req.url?.startsWith('/api/agent/jobs?')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ huge: 'x'.repeat(20_000) }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const apiBaseUrl = `http://127.0.0.1:${addr.port}`;
    const secretToken = 'jp_test_secret_token_never_log';

    try {
      const searchSpec = JOBPILOT_TOOL_SPECS.find((s) => s.name === 'search_jobs')!;
      const searchRes = await invokeJobPilotBackendTool({
        spec: searchSpec,
        rawArgs: { query: 'AI Engineer', remote: true, limit: 5 },
        apiBaseUrl,
        serviceToken: secretToken,
        untrustedTrigger: true,
      });

      expect(searchRes.ok).toBe(true);
      expect(searchRes.status).toBe(200);
      expect(searchRes.text.length).toBeLessThan(16_100);
      expect(searchRes.text).toContain('...[truncated]');
      expect(captured[0]!.auth).toBe(`Bearer ${secretToken}`);
      expect(captured[0]!.untrusted).toBe('true');
      expect(captured[0]!.reqId).toMatch(/^mypi_/);

      const submitSpec = JOBPILOT_TOOL_SPECS.find((s) => s.name === 'submit_application')!;
      const submitRes = await invokeJobPilotBackendTool({
        spec: submitSpec,
        rawArgs: {
          jobRef: 'J-1234abcd',
          proposalId: 'prop_123',
          evidenceMessageId: 'msg_123',
        },
        apiBaseUrl,
        serviceToken: secretToken,
      });
      expect(submitRes.ok).toBe(true);
      expect(captured[1]!.method).toBe('POST');
      expect(captured[1]!.url).toBe('/api/agent/gated/submit-application');
      expect(JSON.parse(captured[1]!.body)).toMatchObject({
        jobRef: 'J-1234abcd',
        proposalId: 'prop_123',
        evidenceMessageId: 'msg_123',
      });

      // Unreachable backend test returns clean error without leaking token
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const downRes = await invokeJobPilotBackendTool({
        spec: searchSpec,
        rawArgs: { query: 'Backend' },
        apiBaseUrl,
        serviceToken: secretToken,
      });
      expect(downRes.ok).toBe(false);
      expect(downRes.status).toBe(0);
      expect(downRes.text).not.toContain(secretToken);
      expect(downRes.text).toContain('Error reaching JobPilot backend');
    } finally {
      if (server.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  });

  it('enforces per-turn maxToolCalls budget and strips secrets from env in hardened extension', async () => {
    const registered: PiRegisteredToolDef[] = [];
    const handlers: {
      tool_call?: (
        e: { toolName: string; input: unknown },
        ctx: unknown,
      ) => { block: boolean; reason: string } | void;
      before_agent_start?: (
        e: { systemPrompt: string },
        ctx: { model?: { provider?: string; id?: string } },
      ) => { systemPrompt: string } | void;
    } = {};

    const fakePi: PiExtensionApiLike = {
      getAllTools: () => registered.map((r) => ({ name: r.name })),
      getActiveTools: () => registered.map((r) => r.name),
      registerTool: (def) => {
        registered.push(def);
      },
      on(event: string, fn: never) {
        if (event === 'tool_call') handlers.tool_call = fn;
        if (event === 'before_agent_start') handlers.before_agent_start = fn;
      },
    };

    process.env.JOBPILOT_AGENT_TOKEN = 'should_be_cleared';
    process.env.INKBOX_PI_HARDENED_TURN = JSON.stringify({
      context: 'Context note',
      skillText: 'Skill instructions',
      allowedToolNames: ['search_jobs'],
      jobpilotApiUrl: 'http://127.0.0.1:4310',
      jobpilotToken: 'tok_internal',
      maxToolCalls: 2,
    });

    hardenedMyPiExtension(fakePi);

    expect(process.env.INKBOX_PI_HARDENED_TURN).toBeUndefined();
    expect(process.env.JOBPILOT_AGENT_TOKEN).toBeUndefined();
    expect(registered.map((t) => t.name)).toEqual(['search_jobs']);

    expect(handlers.tool_call?.({ toolName: 'bash', input: {} }, {})).toMatchObject({
      block: true,
    });
    expect(handlers.tool_call?.({ toolName: 'search_jobs', input: {} }, {})).toBeUndefined();
    expect(handlers.tool_call?.({ toolName: 'search_jobs', input: {} }, {})).toBeUndefined();
    const blocked3rd = handlers.tool_call?.({ toolName: 'search_jobs', input: {} }, {});
    expect(blocked3rd).toMatchObject({
      block: true,
      reason: expect.stringContaining('Turn tool-call budget exhausted (2 tool calls)'),
    });

    const promptRes = handlers.before_agent_start?.(
      { systemPrompt: 'Base prompt' },
      { model: { provider: 'google', id: 'gemini-2.5-flash' } },
    );
    expect(promptRes?.systemPrompt).toContain('Skill instructions');
    expect(promptRes?.systemPrompt).toContain('Context note');
    expect(promptRes?.systemPrompt).toContain('google/gemini-2.5-flash');
  });

  it('stops cleanly and reports completed tools when maxTokensPerTurn budget is exceeded', async () => {
    const ws = makeTempDir('mypi-budget-ws-');
    const sessionDir = makeTempDir('mypi-budget-sess-');
    const mockPi = path.join(sessionDir, 'mock-pi.mjs');

    fs.writeFileSync(
      mockPi,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'prompt') {
    process.stdout.write(JSON.stringify({ type: 'response', id: msg.id, command: 'prompt', success: true, data: { disposition: 'started' } }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'tool_execution_start', toolName: 'search_jobs' }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        usage: { totalTokens: 5000 },
        content: [{ type: 'text', text: 'Partial search summary.' }],
      },
    }) + '\\n');
  }
});
setTimeout(() => process.exit(0), 5000);
`.trim(),
    );

    let telemetry: TurnTelemetry | null = null;
    const result = await runHardenedPiTurn({
      workspaceDir: ws,
      sessionFile: path.join(sessionDir, 'session.jsonl'),
      message: 'find jobs',
      systemContext: 'ctx',
      allowedTools: ['search_jobs'],
      maxTokensPerTurn: 1500,
      piBin: mockPi,
      onTurnComplete: (t) => {
        telemetry = t;
      },
    });

    expect(result).toContain('Stopped cleanly: token budget reached (5000/1500 tokens).');
    expect(result).toContain('Tools completed (1): search_jobs.');
    expect(result).toContain('Partial search summary.');
    expect(telemetry).toMatchObject({
      toolsCompleted: ['search_jobs'],
      totalTokensUsed: 5000,
      budgetStopReason: 'token budget reached (5000/1500 tokens)',
    });
  });

  it('persists resumable turn checkpoints across simulated gateway restarts', async () => {
    const homeDir = makeTempDir('mypi-restart-home-');
    const ws = makeTempDir('mypi-restart-ws-');

    const rt1 = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: ws,
        identity: 'mypiagent',
        allowedSenders: ['+15550001111'],
      },
      {
        replySender: async () => undefined,
        turnRunner: async (params) => {
          params.onTurnComplete?.({
            toolsCompleted: ['search_jobs', 'match_jobs_with_cv'],
            totalTokensUsed: 4200,
            elapsedMs: 1200,
            budgetStopReason: 'token budget reached (4200/4000 tokens)',
            modelUsed: 'gemini-test',
            aborted: false,
          });
          return 'Stopped cleanly: token budget reached.';
        },
      },
    );

    const reply = await rt1.handleDirectTurn({ sessionId: 'dash1', message: 'Find top AI jobs' });
    expect(reply).toContain('Stopped cleanly');
    expect(rt1.listResumableThreadCheckpoints()).toHaveLength(1);
    await rt1.close();

    // Simulate gateway restart with the same homeDir and identity
    const rt2 = new HardenedGatewayRuntime(
      {
        homeDir,
        workspaceDir: ws,
        identity: 'mypiagent',
        allowedSenders: ['+15550001111'],
      },
      {
        replySender: async () => undefined,
      },
    );
    try {
      const checkpoints = rt2.listResumableThreadCheckpoints();
      expect(checkpoints).toHaveLength(1);
      expect(checkpoints[0]?.toolsCompleted).toEqual(['search_jobs', 'match_jobs_with_cv']);
      expect(checkpoints[0]?.budgetStopReason).toContain('token budget reached');
    } finally {
      await rt2.close();
    }
  });

  it('caps runaway auto_retry_start loops on 503 and surfaces extracted model error', async () => {
    const ws = makeTempDir('mypi-retry-ws-');
    const sessionDir = makeTempDir('mypi-retry-sess-');
    const mockPi = path.join(sessionDir, 'mock-pi-503.mjs');

    fs.writeFileSync(
      mockPi,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'prompt') {
    process.stdout.write(JSON.stringify({ type: 'response', id: msg.id, command: 'prompt', success: true, data: { disposition: 'started' } }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: JSON.stringify({ error: { code: 503, message: 'High demand temporary spike' } }),
        content: [],
      },
    }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'auto_retry_start' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'auto_retry_start' }) + '\\n');
  }
});
setTimeout(() => process.exit(0), 5000);
`.trim(),
    );

    await expect(
      runHardenedPiTurn({
        workspaceDir: ws,
        sessionFile: path.join(sessionDir, 'session.jsonl'),
        message: 'run linkedin scrape',
        systemContext: 'ctx',
        allowedTools: ['start_job_scraping'],
        maxAutoRetries: 1,
        piBin: mockPi,
      }),
    ).rejects.toThrow(/Model error: High demand temporary spike \(HTTP 503\)/);
  });
});
