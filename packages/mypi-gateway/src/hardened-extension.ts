import { JOBPILOT_TOOL_SPECS, invokeJobPilotBackendTool } from './jobpilot-tools.js';
import { loadSkillByName } from './skills-catalog.js';
import { assertNoForbiddenTools } from './tool-policy.js';

export interface PiToolInfoLike {
  name: string;
}

export interface PiRegisteredToolDef {
  name: string;
  label: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: unknown,
  ): Promise<{
    content: Array<{ type: 'text'; text: string }>;
    details: unknown;
  }>;
}

export interface PiExtensionApiLike {
  getAllTools(): PiToolInfoLike[];
  getActiveTools(): string[];
  registerTool?(tool: PiRegisteredToolDef): void;
  on(
    event: 'session_start',
    handler: (event: unknown, ctx: { shutdown?: () => void }) => void | Promise<void>,
  ): void;
  on(
    event: 'before_agent_start',
    handler: (
      event: { systemPrompt: string },
      ctx: { model?: { provider?: string; id?: string } },
    ) => { systemPrompt: string } | void,
  ): void;
  on(
    event: 'tool_call',
    handler: (
      event: { toolName: string; input: unknown },
      ctx: unknown,
    ) => { block: boolean; reason: string } | void,
  ): void;
}

interface HardenedTurnPayload {
  context: string;
  skillText: string;
  allowedToolNames: string[];
  jobpilotApiUrl: string;
  jobpilotToken: string;
  skillsDir?: string;
  maxToolCalls: number;
  untrustedTrigger: boolean;
}

export const HARDENED_SELF_CHECK_PREFIX = '__MYPI_SELF_CHECK__';
export const HARDENED_TOOL_DATA_PREFIX = '__MYPI_TOOL_DATA__';

function readTurnPayload(): HardenedTurnPayload {
  const raw = process.env.INKBOX_PI_HARDENED_TURN;
  const selfCheck = process.env.INKBOX_PI_SELF_CHECK === '1';
  if (!raw && !selfCheck) {
    throw new Error('This hardened extension may only be started by @jobpilot/mypi-gateway.');
  }
  delete process.env.INKBOX_PI_HARDENED_TURN;
  delete process.env.JOBPILOT_AGENT_TOKEN;
  if (!raw) {
    return {
      context: '',
      skillText: '',
      allowedToolNames: [],
      jobpilotApiUrl: '',
      jobpilotToken: '',
      maxToolCalls: 12,
      untrustedTrigger: false,
    };
  }
  const parsed = JSON.parse(raw) as Partial<HardenedTurnPayload>;
  const rawMax = typeof parsed.maxToolCalls === 'number' ? parsed.maxToolCalls : 12;
  return {
    context: typeof parsed.context === 'string' ? parsed.context : '',
    skillText: typeof parsed.skillText === 'string' ? parsed.skillText : '',
    allowedToolNames: Array.isArray(parsed.allowedToolNames)
      ? parsed.allowedToolNames.filter((x): x is string => typeof x === 'string')
      : [],
    jobpilotApiUrl: typeof parsed.jobpilotApiUrl === 'string' ? parsed.jobpilotApiUrl : '',
    jobpilotToken: typeof parsed.jobpilotToken === 'string' ? parsed.jobpilotToken : '',
    skillsDir: typeof parsed.skillsDir === 'string' ? parsed.skillsDir : undefined,
    maxToolCalls: Math.max(1, Math.min(50, Math.floor(rawMax))),
    untrustedTrigger: Boolean(parsed.untrustedTrigger),
  };
}

/**
 * Repo-owned Pi extension for iMessage-facing MyPiAgent turns.
 * - Registers only allowlisted JobPilot backend API tools (no bash, fs, or inkbox_* tools).
 * - Validates pi.getAllTools() and pi.getActiveTools() at session_start and
 *   terminates immediately if any forbidden tool is registered.
 * - Enforces per-turn tool-call allowlist and maxToolCalls budget on every tool_call.
 */
export function hardenedMyPiExtension(pi: PiExtensionApiLike): void {
  const turn = readTurnPayload();
  const allowedSet = new Set(turn.allowedToolNames);
  const isSelfCheck = process.env.INKBOX_PI_SELF_CHECK === '1';
  let toolCallCount = 0;

  if (typeof pi.registerTool === 'function' && allowedSet.size > 0) {
    for (const spec of JOBPILOT_TOOL_SPECS) {
      if (!allowedSet.has(spec.name)) continue;
      pi.registerTool({
        name: spec.name,
        label: spec.label,
        description: spec.description,
        parameters: spec.parameters,
        execute: async (_toolCallId, params) => {
          try {
            const res = await invokeJobPilotBackendTool({
              spec,
              rawArgs: params,
              apiBaseUrl: turn.jobpilotApiUrl,
              serviceToken: turn.jobpilotToken,
              untrustedTrigger: turn.untrustedTrigger,
            });
            if (res.ok && res.data !== undefined) {
              try {
                const payloadLine = JSON.stringify(res.data);
                if (payloadLine.length <= 24_000) {
                  process.stderr.write(`${HARDENED_TOOL_DATA_PREFIX}${payloadLine}\n`);
                }
              } catch {
                // Ignore non-serializable debug capture
              }
            }
            return {
              content: [{ type: 'text', text: res.text }],
              details: { ok: res.ok, status: res.status },
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
              content: [{ type: 'text', text: `Invalid arguments for ${spec.name}: ${msg}` }],
              details: { ok: false, status: 400 },
            };
          }
        },
      });
    }

    if (allowedSet.has('load_skill')) {
      pi.registerTool({
        name: 'load_skill',
        label: 'Load Skill Playbook',
        description:
          'Load the full instructions for a playbook listed in <available_skills> by its exact name.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Exact skill name from <available_skills>' },
          },
          required: ['name'],
        },
        execute: async (_toolCallId, params) => {
          const skillName = typeof params.name === 'string' ? params.name : '';
          const res = loadSkillByName(skillName, turn.skillsDir);
          if (!res.ok) {
            return {
              content: [{ type: 'text', text: res.error }],
              details: { ok: false, status: 404 },
            };
          }
          return {
            content: [{ type: 'text', text: res.content }],
            details: { ok: true, name: res.name },
          };
        },
      });
    }
  }

  pi.on('session_start', (_event, ctx) => {
    const registeredTools = pi.getAllTools().map((t) => t.name);
    const activeTools = pi.getActiveTools();
    const combined = Array.from(new Set([...registeredTools, ...activeTools]));

    try {
      assertNoForbiddenTools(combined, turn.allowedToolNames);
    } catch (err) {
      const forbidden =
        err && typeof err === 'object' && 'forbiddenTools' in err
          ? (err as { forbiddenTools: string[] }).forbiddenTools
          : combined;
      process.stderr.write(
        `${HARDENED_SELF_CHECK_PREFIX}${JSON.stringify({
          ok: false,
          registeredTools,
          activeTools,
          forbidden,
          error: err instanceof Error ? err.message : String(err),
        })}\n`,
      );
      ctx.shutdown?.();
      process.exit(78);
      return;
    }

    if (isSelfCheck) {
      process.stderr.write(
        `${HARDENED_SELF_CHECK_PREFIX}${JSON.stringify({
          ok: true,
          registeredTools,
          activeTools,
        })}\n`,
      );
      ctx.shutdown?.();
    }
  });

  pi.on('tool_call', (event) => {
    if (!allowedSet.has(event.toolName)) {
      return {
        block: true,
        reason: `Tool "${event.toolName}" is blocked in the hardened MyPiAgent profile.`,
      };
    }
    toolCallCount += 1;
    if (toolCallCount > turn.maxToolCalls) {
      return {
        block: true,
        reason: `Turn tool-call budget exhausted (${turn.maxToolCalls} tool calls). Stop calling tools and summarize what you found and what remains.`,
      };
    }
    return undefined;
  });

  pi.on('before_agent_start', (event, ctx) => {
    const modelLine =
      ctx.model?.provider && ctx.model?.id
        ? `\nCurrent model: ${ctx.model.provider}/${ctx.model.id}`
        : '';
    const extra = [turn.skillText, turn.context, modelLine].filter(Boolean).join('\n\n');
    if (!extra) return undefined;
    return {
      systemPrompt: `${event.systemPrompt}\n\n${extra}`,
    };
  });
}

export default hardenedMyPiExtension;
