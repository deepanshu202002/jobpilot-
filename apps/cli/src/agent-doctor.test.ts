import { describe, expect, it, vi } from 'vitest';
import { JOBPILOT_TOOL_NAMES } from '@jobpilot/mypi-gateway';
import { runAgentDoctorChecks } from './agent-doctor.js';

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
});
