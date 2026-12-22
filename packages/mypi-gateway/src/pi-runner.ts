import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { HARDENED_SELF_CHECK_PREFIX, HARDENED_TOOL_DATA_PREFIX } from './hardened-extension.js';
import {
  ForbiddenToolError,
  assertDedicatedWorkspace,
  assertNoForbiddenTools,
} from './tool-policy.js';

const DEFAULT_TURN_TIMEOUT_MS = 1_800_000;
const SELF_CHECK_TIMEOUT_MS = 15_000;

export function resolveHardenedExtensionPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const jsCandidate = path.join(here, 'hardened-extension.js');
  if (fs.existsSync(jsCandidate)) return jsCandidate;
  const tsCandidate = path.join(here, 'hardened-extension.ts');
  if (fs.existsSync(tsCandidate)) return tsCandidate;
  throw new Error(`Cannot locate hardened-extension at ${here}`);
}

export function resolvePiCliPath(explicitBin?: string): string {
  const candidate = (explicitBin || process.env.INKBOX_PI_BIN || '').trim();
  if (candidate && fs.existsSync(candidate)) {
    return candidate;
  }

  const appData = process.env.APPDATA ?? '';
  const nvmHome = process.env.NVM_SYMLINK ?? 'C:\\nvm4w\\nodejs';
  const commonCandidates = [
    path.join(nvmHome, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'),
    appData
      ? path.join(appData, 'npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
      : '',
    '/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
    '/usr/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
  ].filter(Boolean);

  for (const file of commonCandidates) {
    if (fs.existsSync(file)) return file;
  }

  return candidate || 'pi';
}

function buildSpawnSpec(piBin: string, args: string[]): { command: string; argv: string[] } {
  if (/\.(mjs|cjs|js)$/i.test(piBin)) {
    return { command: process.execPath, argv: [piBin, ...args] };
  }
  return { command: piBin, argv: args };
}

/**
 * Ordered Google AI Studio free-tier-capable chat models supported by Pi CLI,
 * ordered from fastest reliable tool-calling Flash/Lite models through Gemma fallbacks.
 */
export const DEFAULT_FREE_TIER_GOOGLE_MODELS = [
  'google/gemini-2.5-flash',
  'google/gemini-flash-latest',
  'google/gemini-2.5-flash-lite',
  'google/gemini-flash-lite-latest',
  'google/gemini-3.1-flash-lite',
  'google/gemini-3.5-flash-lite',
  'google/gemini-3.5-flash',
  'google/gemini-3-flash-preview',
  'google/gemma-4-31b-it',
  'google/gemma-4-26b-a4b-it',
] as const;

/**
 * Queries `pi --list-models google` and merges discovered free-tier-compatible
 * Google chat models with `DEFAULT_FREE_TIER_GOOGLE_MODELS` (never throwing if Pi CLI is unavailable).
 */
export async function discoverFreeTierGoogleModels(explicitPiBin?: string): Promise<string[]> {
  const piBin = resolvePiCliPath(explicitPiBin);
  const spec = buildSpawnSpec(piBin, [
    '--no-extensions',
    '--no-skills',
    '--no-tools',
    '--list-models',
    'google',
  ]);

  const discovered: string[] = [];
  try {
    const stdout = await new Promise<string>((resolve) => {
      const child = spawn(spec.command, spec.argv, {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      let out = '';
      const timer = setTimeout(() => {
        child.kill();
        resolve(out);
      }, 6_000);
      child.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
      });
      child.once('error', () => {
        clearTimeout(timer);
        resolve('');
      });
      child.once('close', () => {
        clearTimeout(timer);
        resolve(out);
      });
    });

    for (const rawLine of stdout.split(/\r?\n/)) {
      const match = rawLine.trim().match(/^google\s+([a-z0-9._-]+)\s+/i);
      if (!match) continue;
      const modelId = match[1]!.toLowerCase();
      if (/deep-research|robotics|tts|image|embedding|pro-latest|pro-preview/i.test(modelId)) {
        continue;
      }
      if (/flash|gemma/i.test(modelId)) {
        discovered.push(`google/${modelId}`);
      }
    }
  } catch {
    // fallback cleanly to static free-tier ladder below
  }

  return Array.from(new Set([...DEFAULT_FREE_TIER_GOOGLE_MODELS, ...discovered]));
}

export function buildHardenedPiArgs(options: {
  extensionPath: string;
  sessionFile?: string;
  noSession?: boolean;
  allowedTools?: readonly string[];
  model?: string;
  extraArgs?: readonly string[];
}): string[] {
  const allowed = [...(options.allowedTools ?? [])].filter(Boolean);
  const args = [
    '--mode',
    'rpc',
    ...(allowed.length > 0 ? ['--no-builtin-tools', '--tools', allowed.join(',')] : ['--no-tools']),
    '--no-extensions',
    '--no-skills',
    '--no-mcp',
    '--no-context-files',
    '--no-prompt-templates',
    '--no-themes',
    '--no-approve',
    '-e',
    options.extensionPath,
  ];
  if (options.model?.trim()) {
    args.push('--model', options.model.trim());
  }
  if (options.noSession) {
    args.push('--no-session');
  } else if (options.sessionFile) {
    args.push('--session', options.sessionFile);
  }
  if (options.extraArgs && options.extraArgs.length > 0) {
    args.push(...options.extraArgs);
  }
  return args;
}

export interface StartupSelfCheckResult {
  ok: true;
  registeredTools: string[];
  activeTools: string[];
}

/**
 * Spawns Pi in hardened RPC mode before the gateway accepts any traffic,
 * captures the registered tools emitted by hardened-extension on session_start,
 * and refuses to start if any forbidden tool exists.
 */
export async function runHardenedStartupSelfCheck(options: {
  workspaceDir: string;
  piBin?: string;
  allowedTools?: readonly string[];
  jobpilotApiUrl?: string;
  jobpilotToken?: string;
  extensionPath?: string;
  extraArgs?: readonly string[];
  timeoutMs?: number;
}): Promise<StartupSelfCheckResult> {
  const safeWorkspace = assertDedicatedWorkspace(options.workspaceDir);
  const piBin = resolvePiCliPath(options.piBin);
  const extensionPath = options.extensionPath ?? resolveHardenedExtensionPath();
  const allowedTools = [...(options.allowedTools ?? [])];
  const args = buildHardenedPiArgs({
    extensionPath,
    noSession: true,
    allowedTools,
    extraArgs: options.extraArgs,
  });
  const spec = buildSpawnSpec(piBin, args);

  return new Promise<StartupSelfCheckResult>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      INKBOX_PI_SELF_CHECK: '1',
      INKBOX_PI_HARDENED_TURN: JSON.stringify({
        context: '',
        skillText: '',
        allowedToolNames: allowedTools,
        jobpilotApiUrl: options.jobpilotApiUrl ?? '',
        jobpilotToken: options.jobpilotToken ?? '',
      }),
    };
    delete env.INKBOX_API_KEY;
    delete env.INKBOX_SIGNING_KEY;
    delete env.JOBPILOT_AGENT_TOKEN;
    const child = spawn(spec.command, spec.argv, {
      cwd: safeWorkspace,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stderrBuf = '';
    let selfCheckOutBuf = '';
    let selfCheckErrBuf = '';
    let parsedCheck: {
      ok: boolean;
      registeredTools?: string[];
      activeTools?: string[];
      forbidden?: string[];
      error?: string;
    } | null = null;
    let settled = false;

    const scanSelfCheckLines = (chunk: string, isErr: boolean) => {
      if (isErr) {
        selfCheckErrBuf += chunk;
      } else {
        selfCheckOutBuf += chunk;
      }
      const scan = (buf: string): string => {
        let idx: number;
        let rest = buf;
        while ((idx = rest.indexOf('\n')) >= 0) {
          const line = rest.slice(0, idx).trim();
          rest = rest.slice(idx + 1);
          if (line.startsWith(HARDENED_SELF_CHECK_PREFIX)) {
            try {
              parsedCheck = JSON.parse(
                line.slice(HARDENED_SELF_CHECK_PREFIX.length),
              ) as typeof parsedCheck;
              setTimeout(
                () => {
                  if (child.stdin && !child.stdin.writableEnded) {
                    child.stdin.end();
                  }
                },
                process.platform === 'win32' ? 150 : 0,
              );
            } catch {
              // ignore malformed line; handled on close
            }
          }
        }
        return rest;
      };
      if (isErr) {
        selfCheckErrBuf = scan(selfCheckErrBuf);
      } else {
        selfCheckOutBuf = scan(selfCheckOutBuf);
      }
    };

    const finish = (err: Error | null, result?: StartupSelfCheckResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(result!);
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(
        new Error(
          `MyPiAgent startup self-check timed out after ${options.timeoutMs ?? SELF_CHECK_TIMEOUT_MS}ms. stderr=${stderrBuf.slice(-400)}`,
        ),
      );
    }, options.timeoutMs ?? SELF_CHECK_TIMEOUT_MS);

    child.once('error', (err) => {
      finish(new Error(`Failed to launch Pi for startup self-check: ${err.message}`));
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      stderrBuf = (stderrBuf + chunk).slice(-4000);
      scanSelfCheckLines(chunk, true);
    });

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      scanSelfCheckLines(chunk, false);
    });

    child.once('close', (code) => {
      if (!parsedCheck) {
        finish(
          new Error(
            `MyPiAgent startup self-check did not report tool inventory (exit=${String(code)}): ${stderrBuf.trim() || 'no output'}`,
          ),
        );
        return;
      }
      if (!parsedCheck.ok) {
        finish(
          new ForbiddenToolError(
            parsedCheck.forbidden ?? [],
            parsedCheck.error ?? 'Forbidden tools detected during startup self-check.',
          ),
        );
        return;
      }
      const registeredTools = parsedCheck.registeredTools ?? [];
      const activeTools = parsedCheck.activeTools ?? [];
      try {
        assertNoForbiddenTools(
          Array.from(new Set([...registeredTools, ...activeTools])),
          allowedTools,
        );
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      finish(null, {
        ok: true,
        registeredTools,
        activeTools,
      });
    });
  });
}

export interface TurnTelemetry {
  toolsCompleted: string[];
  totalTokensUsed: number;
  elapsedMs: number;
  budgetStopReason: string | null;
  modelUsed: string | null;
  aborted: boolean;
}

export interface HardenedTurnOptions {
  workspaceDir: string;
  sessionFile: string;
  message: string;
  systemContext: string;
  skillText?: string;
  allowedTools?: readonly string[];
  jobpilotApiUrl?: string;
  jobpilotToken?: string;
  maxToolCalls?: number;
  maxTokensPerTurn?: number;
  maxAutoRetries?: number;
  model?: string;
  untrustedTrigger?: boolean;
  piBin?: string;
  extensionPath?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onToolResult?: (data: unknown) => void;
  onTurnComplete?: (telemetry: TurnTelemetry) => void;
}

export function formatPiModelError(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Model returned an unknown error.';
  try {
    let cur: unknown = JSON.parse(trimmed);
    for (let depth = 0; depth < 3; depth += 1) {
      if (cur && typeof cur === 'object' && 'error' in cur) {
        const inner = (cur as { error: unknown }).error;
        if (typeof inner === 'string') {
          try {
            cur = JSON.parse(inner);
            continue;
          } catch {
            return inner.slice(0, 300);
          }
        }
        cur = inner;
      } else if (cur && typeof cur === 'object' && 'message' in cur) {
        const obj = cur as Record<string, unknown>;
        const msg = String(obj.message);
        if (msg.trim().startsWith('{')) {
          try {
            cur = JSON.parse(msg);
            continue;
          } catch {
            // fall through
          }
        }
        const code = obj.code ? ` (HTTP ${String(obj.code)})` : '';
        return `${msg.slice(0, 260)}${code}`;
      } else {
        break;
      }
    }
  } catch {
    // plain text fallback
  }
  return trimmed.slice(0, 300);
}

export async function runHardenedPiTurn(options: HardenedTurnOptions): Promise<string> {
  const safeWorkspace = assertDedicatedWorkspace(options.workspaceDir);
  const piBin = resolvePiCliPath(options.piBin);
  const extensionPath = options.extensionPath ?? resolveHardenedExtensionPath();
  const allowedTools = [...(options.allowedTools ?? [])];
  const maxToolCalls = Math.max(1, Math.min(50, Math.floor(options.maxToolCalls ?? 18)));
  const maxTokensPerTurn = Math.max(1000, Math.floor(options.maxTokensPerTurn ?? 250_000));
  const maxAutoRetries = Math.max(0, Math.min(3, Math.floor(options.maxAutoRetries ?? 1)));
  const args = buildHardenedPiArgs({
    extensionPath,
    sessionFile: options.sessionFile,
    allowedTools,
    model: options.model,
  });
  const spec = buildSpawnSpec(piBin, args);

  return new Promise<string>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      INKBOX_PI_HARDENED_TURN: JSON.stringify({
        context: options.systemContext,
        skillText: options.skillText ?? '',
        allowedToolNames: allowedTools,
        jobpilotApiUrl: options.jobpilotApiUrl ?? '',
        jobpilotToken: options.jobpilotToken ?? '',
        maxToolCalls,
        untrustedTrigger: Boolean(options.untrustedTrigger),
      }),
    };
    delete env.INKBOX_PI_SELF_CHECK;
    delete env.INKBOX_API_KEY;
    delete env.INKBOX_SIGNING_KEY;
    delete env.JOBPILOT_AGENT_TOKEN;

    const child = spawn(spec.command, spec.argv, {
      cwd: safeWorkspace,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    if (!child.stdin || !child.stdout || !child.stderr) {
      child.kill('SIGKILL');
      reject(new Error('Pi started without stdio pipes.'));
      return;
    }

    const decoder = new StringDecoder('utf8');
    let stdoutBuf = '';
    let stderrBuf = '';
    let accepted = false;
    let settled = false;
    let finalAssistant: {
      role?: string;
      stopReason?: string;
      errorMessage?: string;
      usage?: { input?: number; output?: number; totalTokens?: number };
      content?: Array<{ type?: string; text?: string }>;
    } | null = null;
    let totalTokensUsed = 0;
    const toolCallsExecuted: string[] = [];
    let budgetStopReason: string | null = null;
    let lastModelError: string | null = null;
    let autoRetryCount = 0;
    let turnFailure: Error | null = null;
    let killer: ReturnType<typeof setTimeout> | undefined;

    const stopChild = () => {
      child.kill('SIGTERM');
      killer ??= setTimeout(() => child.kill('SIGKILL'), 3_000);
    };

    const timeoutMs = options.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
    const turnStartedAt = Date.now();
    const timer = setTimeout(() => {
      if (lastModelError) {
        turnFailure = new Error(`Model error: ${formatPiModelError(lastModelError)}`);
      } else if (toolCallsExecuted.length > 0) {
        budgetStopReason = `turn time budget reached (${Math.round(timeoutMs / 1000)}s)`;
      } else {
        turnFailure = new Error('MyPiAgent turn timed out waiting for the model.');
      }
      stopChild();
    }, timeoutMs);

    const onAbort = () => {
      turnFailure = new Error('MyPiAgent turn aborted by /stop.');
      stopChild();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) onAbort();

    child.once('error', (err) => {
      clearTimeout(timer);
      clearTimeout(killer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Failed to run hardened Pi turn: ${err.message}`));
    });

    let toolErrLineBuf = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      toolErrLineBuf += chunk;
      let idx: number;
      while ((idx = toolErrLineBuf.indexOf('\n')) >= 0) {
        const errLine = toolErrLineBuf.slice(0, idx);
        toolErrLineBuf = toolErrLineBuf.slice(idx + 1);
        if (errLine.startsWith(HARDENED_TOOL_DATA_PREFIX)) {
          try {
            const parsed = JSON.parse(errLine.slice(HARDENED_TOOL_DATA_PREFIX.length)) as unknown;
            options.onToolResult?.(parsed);
          } catch {
            // Ignore malformed tool payload
          }
        } else {
          stderrBuf = (stderrBuf + errLine + '\n').slice(-2000);
        }
      }
    });

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.startsWith(HARDENED_SELF_CHECK_PREFIX)) {
        const check = JSON.parse(trimmed.slice(HARDENED_SELF_CHECK_PREFIX.length)) as {
          ok: boolean;
          forbidden?: string[];
          error?: string;
        };
        if (!check.ok) {
          turnFailure ??= new ForbiddenToolError(check.forbidden ?? [], check.error);
          stopChild();
        }
        return;
      }
      const event = JSON.parse(trimmed) as {
        type?: string;
        id?: string;
        command?: string;
        success?: boolean;
        toolName?: string;
        data?: { disposition?: string };
        error?: string;
        message?: typeof finalAssistant;
      };
      if (event.type === 'extension_ui_request' && typeof event.id === 'string') {
        if (child.stdin.writable && !child.stdin.writableEnded) {
          child.stdin.write(
            `${JSON.stringify({ type: 'extension_ui_response', id: event.id, cancelled: true })}\n`,
          );
        }
        return;
      }
      if (event.type === 'response' && event.id === 'mypi-turn' && event.command === 'prompt') {
        if (!event.success || event.data?.disposition !== 'started') {
          turnFailure ??= new Error(event.error || 'Pi did not accept the turn prompt.');
          stopChild();
          return;
        }
        accepted = true;
      } else if (event.type === 'tool_execution_start' && typeof event.toolName === 'string') {
        toolCallsExecuted.push(event.toolName);
      } else if (event.type === 'auto_retry_start') {
        autoRetryCount += 1;
        if (autoRetryCount > maxAutoRetries) {
          const msg = lastModelError
            ? formatPiModelError(lastModelError)
            : 'Model failed and exceeded retry limit.';
          turnFailure ??= new Error(`Model error: ${msg}`);
          stopChild();
          return;
        }
      } else if (event.type === 'agent_settled') {
        settled = true;
      } else if (event.type === 'message_end' && event.message) {
        const usage = event.message.usage;
        const msgTokens =
          typeof usage?.totalTokens === 'number'
            ? usage.totalTokens
            : (typeof usage?.input === 'number' ? usage.input : 0) +
              (typeof usage?.output === 'number' ? usage.output : 0);
        if (Number.isFinite(msgTokens) && msgTokens > 0) {
          totalTokensUsed += msgTokens;
        }
        if (event.message.role === 'assistant') {
          finalAssistant = event.message;
          if (event.message.stopReason === 'error' && event.message.errorMessage) {
            lastModelError = event.message.errorMessage;
          }
        }
        if (totalTokensUsed > maxTokensPerTurn && !budgetStopReason) {
          budgetStopReason = `token budget reached (${totalTokensUsed}/${maxTokensPerTurn} tokens)`;
          stopChild();
          return;
        }
      }

      if (accepted && settled && !child.stdin.writableEnded) {
        if (process.platform === 'win32') {
          setTimeout(() => {
            if (!child.stdin.writableEnded) child.stdin.end();
          }, 200);
        } else {
          child.stdin.end();
        }
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      try {
        stdoutBuf += decoder.write(chunk);
        let boundary: number;
        while ((boundary = stdoutBuf.indexOf('\n')) >= 0) {
          handleLine(stdoutBuf.slice(0, boundary));
          stdoutBuf = stdoutBuf.slice(boundary + 1);
        }
      } catch (err) {
        turnFailure ??= err instanceof Error ? err : new Error(String(err));
        stdoutBuf = '';
        stopChild();
      }
    });

    child.stdin.write(
      `${JSON.stringify({ id: 'mypi-turn', type: 'prompt', message: options.message })}\n`,
    );

    child.once('close', (code) => {
      clearTimeout(timer);
      clearTimeout(killer);
      options.signal?.removeEventListener('abort', onAbort);
      try {
        if (turnFailure) throw turnFailure;
        handleLine(stdoutBuf + decoder.end());
        const extractAssistantText = () =>
          (finalAssistant?.content ?? [])
            .filter((b) => b.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text!)
            .join('')
            .trim();
        if (budgetStopReason) {
          const partial = extractAssistantText();
          const stepsDone = toolCallsExecuted.length > 0 ? toolCallsExecuted.join(', ') : 'none';
          options.onTurnComplete?.({
            toolsCompleted: [...toolCallsExecuted],
            totalTokensUsed,
            elapsedMs: Date.now() - turnStartedAt,
            budgetStopReason,
            modelUsed: options.model ?? null,
            aborted: Boolean(options.signal?.aborted),
          });
          const summary = [
            `Stopped cleanly: ${budgetStopReason}.`,
            `Tools completed (${toolCallsExecuted.length}): ${stepsDone}.`,
            partial || 'Remaining work can be continued in your next message.',
          ]
            .filter(Boolean)
            .join('\n');
          resolve(summary);
          return;
        }
        if (!accepted || !settled) {
          throw new Error(
            `Pi turn ended incomplete (exit=${String(code)}, stderr=${stderrBuf.trim()})`,
          );
        }
        if (finalAssistant?.stopReason === 'error') {
          throw new Error(
            formatPiModelError(finalAssistant.errorMessage || 'Pi model returned an error.'),
          );
        }
        if (code !== 0 || finalAssistant?.stopReason !== 'stop') {
          throw new Error(
            `Pi turn failed (exit=${String(code)}, stopReason=${finalAssistant?.stopReason})`,
          );
        }
        options.onTurnComplete?.({
          toolsCompleted: [...toolCallsExecuted],
          totalTokensUsed,
          elapsedMs: Date.now() - turnStartedAt,
          budgetStopReason: null,
          modelUsed: options.model ?? null,
          aborted: false,
        });
        const reply = extractAssistantText();
        resolve(reply || 'Done.');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}
