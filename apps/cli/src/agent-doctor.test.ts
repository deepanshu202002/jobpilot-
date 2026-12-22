import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JOBPILOT_TOOL_NAMES } from '@jobpilot/mypi-gateway';
import { linkMyPiAgentConfig, runAgentDoctorChecks } from './agent-doctor.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('runAgentDoctorChecks', () => {
  it('passes hardened self-check, backend auth check, and multi-tool check when model calls both tools', async () => {
    const completeWithTools = vi.fn(async (opts, executeTool) => {
      await executeTool('check_profile_probe', { tag: 'x' });
      await executeTool('check_jobs_probe', { limit: 2 });
      expect(opts.tools).toHaveLength(2);
      return {
        content: 'PROF_OK_1 JOBS_OK_2',
        model: 'gemini-2.5-flash',
        providerId: 'gemini',
        tokensUsed: 120,
        executedTools: [
          { name: 'check_profile_probe', args: { tag: 'x' }, result: { probeCode: 'PROF_OK_1' } },
          { name: 'check_jobs_probe', args: { limit: 2 }, result: { probeCode: 'JOBS_OK_2' } },
        ],
      };
    });

    const checks = await runAgentDoctorChecks({
      llm: { completeWithTools },
      hasConfiguredLlmKey: true,
      env: {
        JOBPILOT_API_URL: 'http://127.0.0.1:4310',
        JOBPILOT_AGENT_TOKEN: 'jp_test_token',
      },
      selfCheckFn: async () => ({
        ok: true,
        registeredTools: [...JOBPILOT_TOOL_NAMES],
        activeTools: [...JOBPILOT_TOOL_NAMES],
      }),
      backendInvokeFn: async () => ({
        ok: true,
        status: 200,
        data: { status: 'ok' },
        text: '{"status":"ok"}',
      }),
    });

    expect(checks).toHaveLength(3);
    expect(checks.every((c) => c.ok && !c.fail)).toBe(true);
  });

  it('fails multi-tool check when model only calls zero or one tool, and fails on 401 token error', async () => {
    const checks = await runAgentDoctorChecks({
      llm: {
        completeWithTools: vi.fn(async () => ({
          content: 'done without second tool',
          model: 'weak-model',
          providerId: 'ollama',
          tokensUsed: 40,
          executedTools: [{ name: 'check_profile_probe', args: {}, result: {} }],
        })),
      },
      hasConfiguredLlmKey: true,
      env: {
        JOBPILOT_API_URL: 'http://127.0.0.1:4310',
        JOBPILOT_AGENT_TOKEN: 'bad_token',
      },
      selfCheckFn: async () => ({
        ok: true,
        registeredTools: [...JOBPILOT_TOOL_NAMES],
        activeTools: [...JOBPILOT_TOOL_NAMES],
      }),
      backendInvokeFn: async () => ({
        ok: false,
        status: 401,
        data: { error: 'Unauthorized' },
        text: 'HTTP 401',
      }),
    });

    expect(checks[0]!.ok).toBe(true);
    expect(checks[1]!.fail).toBe(true);
    expect(checks[2]!.fail).toBe(true);
    expect(checks[2]!.detail).toContain('failed multi-tool check');
  });

  it('linkMyPiAgentConfig preserves existing ~/.inkbox-pi/config.json keys and writes jobpilotApiUrl + jobpilotToken', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-inkbox-link-'));
    tempDirs.push(tmpHome);
    const cfgPath = path.join(tmpHome, 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        identity: 'agent1',
        allowedSenders: ['+15550001111'],
      }),
      'utf8',
    );

    const res = linkMyPiAgentConfig({
      inkboxHomeDir: tmpHome,
      apiUrl: 'http://127.0.0.1:4310/',
      createToken: ({ label, scopes }) => ({
        record: { id: 'tok_123', label, scopes },
        plaintextToken: 'jp_plaintext_secret_999',
      }),
    });

    expect(res.tokenId).toBe('tok_123');
    expect(res.apiUrl).toBe('http://127.0.0.1:4310');
    const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    expect(saved.identity).toBe('agent1');
    expect(saved.allowedSenders).toEqual(['+15550001111']);
    expect(saved.jobpilotApiUrl).toBe('http://127.0.0.1:4310');
    expect(saved.jobpilotToken).toBe('jp_plaintext_secret_999');
  });
});
