import { assertNoForbiddenTools } from './tool-policy.js';

export interface PiToolInfoLike {
  name: string;
}

export interface PiExtensionApiLike {
  getAllTools(): PiToolInfoLike[];
  getActiveTools(): string[];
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
  allowedToolNames: string[];
}

export const HARDENED_SELF_CHECK_PREFIX = '__MYPI_SELF_CHECK__';

function readTurnPayload(): HardenedTurnPayload {
  const raw = process.env.INKBOX_PI_HARDENED_TURN;
  const selfCheck = process.env.INKBOX_PI_SELF_CHECK === '1';
  if (!raw && !selfCheck) {
    throw new Error('This hardened extension may only be started by @jobpilot/mypi-gateway.');
  }
  delete process.env.INKBOX_PI_HARDENED_TURN;
  if (!raw) {
    return { context: '', allowedToolNames: [] };
  }
  const parsed = JSON.parse(raw) as Partial<HardenedTurnPayload>;
  return {
    context: typeof parsed.context === 'string' ? parsed.context : '',
    allowedToolNames: Array.isArray(parsed.allowedToolNames)
      ? parsed.allowedToolNames.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

/**
 * Repo-owned Pi extension for iMessage-facing MyPiAgent turns.
 * - Never registers shell, filesystem, or outbound inkbox_* tools.
 * - Validates pi.getAllTools() and pi.getActiveTools() at session_start and
 *   terminates immediately if any forbidden tool is registered.
 * - Blocks any unexpected tool call as defense-in-depth.
 */
export default function hardenedMyPiExtension(pi: PiExtensionApiLike): void {
  const turn = readTurnPayload();
  const allowedSet = new Set(turn.allowedToolNames);
  const isSelfCheck = process.env.INKBOX_PI_SELF_CHECK === '1';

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
    return undefined;
  });

  pi.on('before_agent_start', (event, ctx) => {
    const modelLine =
      ctx.model?.provider && ctx.model?.id
        ? `\nCurrent model: ${ctx.model.provider}/${ctx.model.id}`
        : '';
    const extra = [turn.context, modelLine].filter(Boolean).join('\n');
    if (!extra) return undefined;
    return {
      systemPrompt: `${event.systemPrompt}\n\n${extra}`,
    };
  });
}
