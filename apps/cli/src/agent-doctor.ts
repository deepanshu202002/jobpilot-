import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LlmService } from '@jobpilot/llm';
import {
  JOBPILOT_TOOL_NAMES,
  JOBPILOT_TOOL_SPECS,
  invokeJobPilotBackendTool,
  runHardenedStartupSelfCheck,
} from '@jobpilot/mypi-gateway';

export interface AgentDoctorCheckItem {
  name: string;
  ok: boolean;
  fail?: boolean;
  detail: string;
}

export interface AgentDoctorDeps {
  llm: Pick<LlmService, 'completeWithTools'>;
  hasConfiguredLlmKey: boolean;
  env?: NodeJS.ProcessEnv;
  selfCheckFn?: typeof runHardenedStartupSelfCheck;
  backendInvokeFn?: typeof invokeJobPilotBackendTool;
}

function resolveInkboxConfigDefaults(env: NodeJS.ProcessEnv): {
  projectDir?: string;
  jobpilotApiUrl?: string;
  jobpilotToken?: string;
} {
  const homeDir = path.resolve(
    env.INKBOX_PI_HOME || path.join(env.HOME || os.homedir(), '.inkbox-pi'),
  );
  const cfgPath = path.join(homeDir, 'config.json');
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    return {
      projectDir: typeof raw.projectDirectory === 'string' ? raw.projectDirectory : undefined,
      jobpilotApiUrl: typeof raw.jobpilotApiUrl === 'string' ? raw.jobpilotApiUrl : undefined,
      jobpilotToken: typeof raw.jobpilotToken === 'string' ? raw.jobpilotToken : undefined,
    };
  } catch {
    return {};
  }
}

export async function runAgentDoctorChecks(deps: AgentDoctorDeps): Promise<AgentDoctorCheckItem[]> {
  const env = deps.env ?? process.env;
  const checks: AgentDoctorCheckItem[] = [];
  const saved = resolveInkboxConfigDefaults(env);

  // 1. Hardened MyPiAgent startup self-check with JobPilot tool set
  const configuredDir = env.INKBOX_PI_PROJECT_DIR || saved.projectDir;
  let tempDir: string | null = null;
  const workspaceDir =
    configuredDir && fs.existsSync(configuredDir)
      ? configuredDir
      : (tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-doctor-agent-')));

  try {
    const runSelfCheck = deps.selfCheckFn ?? runHardenedStartupSelfCheck;
    const selfCheck = await runSelfCheck({
      workspaceDir,
      allowedTools: [...JOBPILOT_TOOL_NAMES],
    });
    const hasExpected = JOBPILOT_TOOL_NAMES.every((name) =>
      selfCheck.registeredTools.includes(name),
    );
    checks.push({
      name: 'MyPiAgent hardened self-check',
      ok: selfCheck.ok && hasExpected,
      fail: !(selfCheck.ok && hasExpected),
      detail: `registeredTools=${selfCheck.registeredTools.length} (expected ${JOBPILOT_TOOL_NAMES.length}, workspaceMode=${tempDir ? 'temp-sandbox' : 'configured'}, zero forbidden tools)`,
    });
  } catch (err) {
    checks.push({
      name: 'MyPiAgent hardened self-check',
      ok: false,
      fail: true,
      detail: err instanceof Error ? err.message : String(err),
    });
  } finally {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  // 2. Backend Agent API connectivity & token check
  const apiUrl = String(
    env.JOBPILOT_API_URL || saved.jobpilotApiUrl || 'http://127.0.0.1:4310',
  ).replace(/\/+$/, '');
  const token = String(env.JOBPILOT_AGENT_TOKEN || saved.jobpilotToken || '').trim();
  const statusSpec = JOBPILOT_TOOL_SPECS.find((s) => s.name === 'get_system_status')!;

  if (!token) {
    checks.push({
      name: 'MyPiAgent backend token & API',
      ok: false,
      fail: false,
      detail: `JOBPILOT_AGENT_TOKEN not configured (create a read,write token in Settings or POST ${apiUrl}/api/agent-tokens)`,
    });
  } else {
    const invoke = deps.backendInvokeFn ?? invokeJobPilotBackendTool;
    const res = await invoke({
      spec: statusSpec,
      rawArgs: {},
      apiBaseUrl: apiUrl,
      serviceToken: token,
    });
    if (res.ok) {
      checks.push({
        name: 'MyPiAgent backend token & API',
        ok: true,
        detail: `Authenticated cleanly against ${apiUrl}/api/agent/status`,
      });
    } else if (res.status === 401 || res.status === 403) {
      checks.push({
        name: 'MyPiAgent backend token & API',
        ok: false,
        fail: true,
        detail: `Token rejected by ${apiUrl}/api/agent/status (HTTP ${res.status})`,
      });
    } else {
      checks.push({
        name: 'MyPiAgent backend token & API',
        ok: false,
        fail: false,
        detail: `Server unreachable at ${apiUrl} (${res.text}); start jobpilot first to test live API`,
      });
    }
  }

  // 3. Planner model multi-tool calling capability test
  if (!deps.hasConfiguredLlmKey) {
    checks.push({
      name: 'Agent planner multi-tool check',
      ok: false,
      fail: false,
      detail: 'Skipped live test: no enabled LLM provider with an API key is configured.',
    });
    return checks;
  }

  try {
    const res = await deps.llm.completeWithTools(
      {
        temperature: 0,
        maxTurns: 4,
        messages: [
          {
            role: 'system',
            content:
              'You are running a tool-calling capability check. Call BOTH tools (check_profile_probe and check_jobs_probe) before answering with their returned codes.',
          },
          {
            role: 'user',
            content: 'Call check_profile_probe and check_jobs_probe, then reply with both codes.',
          },
        ],
        tools: [
          {
            name: 'check_profile_probe',
            description: 'Returns the test profile probe token.',
            parameters: {
              type: 'object',
              properties: { tag: { type: 'string' } },
              required: ['tag'],
            },
          },
          {
            name: 'check_jobs_probe',
            description: 'Returns the test jobs probe count.',
            parameters: {
              type: 'object',
              properties: { limit: { type: 'number' } },
              required: ['limit'],
            },
          },
        ],
      },
      async (toolName, args) => {
        if (toolName === 'check_profile_probe') {
          return { probeCode: 'PROF_OK_1', echoTag: args.tag ?? null };
        }
        if (toolName === 'check_jobs_probe') {
          return { probeCode: 'JOBS_OK_2', count: 3 };
        }
        return { error: `Unknown probe tool: ${toolName}` };
      },
    );

    const calledNames = Array.from(new Set(res.executedTools.map((t) => t.name)));
    const passedBoth =
      calledNames.includes('check_profile_probe') && calledNames.includes('check_jobs_probe');

    checks.push({
      name: 'Agent planner multi-tool check',
      ok: passedBoth,
      fail: !passedBoth,
      detail: passedBoth
        ? `Model ${res.model} (${res.providerId}) called both tools cleanly (${calledNames.join(', ')})`
        : `Model ${res.model} (${res.providerId}) failed multi-tool check; called: ${calledNames.join(', ') || 'none'}. Configure a stronger tool-calling planner model.`,
    });
  } catch (err) {
    checks.push({
      name: 'Agent planner multi-tool check',
      ok: false,
      fail: true,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return checks;
}

export function linkMyPiAgentConfig(params: {
  createToken: (input: { label: string; scopes: Array<'read' | 'write' | 'gated'> }) => {
    record: { id: string; label: string; scopes: string[] };
    plaintextToken: string;
  };
  createHumanCredential?: () => { plaintextHumanToken: string };
  apiUrl: string;
  scopes?: Array<'read' | 'write' | 'gated'>;
  label?: string;
  inkboxHomeDir?: string;
}): {
  configPath: string;
  tokenId: string;
  label: string;
  scopes: string[];
  apiUrl: string;
  hasHumanCredential: boolean;
} {
  const scopes = params.scopes ?? ['read', 'write', 'gated'];
  const label = params.label?.trim() || 'mypiagent';
  const apiUrl = params.apiUrl.trim().replace(/\/+$/, '');
  const homeDir = path.resolve(
    params.inkboxHomeDir || process.env.INKBOX_PI_HOME || path.join(os.homedir(), '.inkbox-pi'),
  );
  const configPath = path.join(homeDir, 'config.json');

  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(configPath)) {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  }

  const { record, plaintextToken } = params.createToken({ label, scopes });
  const human = params.createHumanCredential?.();
  const next = {
    ...existing,
    jobpilotApiUrl: apiUrl,
    jobpilotToken: plaintextToken,
    ...(human?.plaintextHumanToken
      ? { jobpilotHumanApprovalToken: human.plaintextHumanToken }
      : {}),
  };
  fs.writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });

  return {
    configPath,
    tokenId: record.id,
    label: record.label,
    scopes: record.scopes,
    apiUrl,
    hasHumanCredential: Boolean(human?.plaintextHumanToken || existing.jobpilotHumanApprovalToken),
  };
}
