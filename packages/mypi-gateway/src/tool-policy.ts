import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Built-in Pi shell/filesystem tools and Inkbox outbound tools that MUST NEVER
 * be exposed to the iMessage-facing MyPiAgent profile.
 */
export const FORBIDDEN_BUILTIN_TOOLS = [
  'bash',
  'read',
  'edit',
  'write',
  'grep',
  'find',
  'ls',
] as const;

export const FORBIDDEN_INKBOX_TOOL_PREFIXES = ['inkbox_'] as const;

const WORKSPACE_FORBIDDEN_ENTRIES = [
  '.git',
  '.env',
  '.env.local',
  'package.json',
  'pnpm-workspace.yaml',
  'jobpilot.db',
  'apps',
  'packages',
  'src',
] as const;

export class ForbiddenToolError extends Error {
  readonly code = 'FORBIDDEN_TOOL_DETECTED';
  readonly forbiddenTools: readonly string[];

  constructor(forbiddenTools: readonly string[], message?: string) {
    super(
      message ??
        `Refusing to start MyPiAgent: forbidden tool(s) registered: ${forbiddenTools.join(', ')}`,
    );
    this.name = 'ForbiddenToolError';
    this.forbiddenTools = forbiddenTools;
  }
}

export class WorkspaceIsolationError extends Error {
  readonly code = 'WORKSPACE_ISOLATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceIsolationError';
  }
}

export function isForbiddenToolName(
  toolName: string,
  allowedTools: readonly string[] = [],
): boolean {
  const normalized = toolName.trim();
  if (!normalized) return true;

  if ((FORBIDDEN_BUILTIN_TOOLS as readonly string[]).includes(normalized)) {
    return true;
  }
  if (FORBIDDEN_INKBOX_TOOL_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  // Fail-closed: only explicitly allowed JobPilot tools may exist.
  return !allowedTools.includes(normalized);
}

/**
 * Startup and extension self-check: inspects the actual tools registered in Pi
 * and throws ForbiddenToolError if any shell, filesystem, Inkbox outbound, or
 * non-allowlisted tool is present.
 */
export function assertNoForbiddenTools(
  registeredToolNames: readonly string[],
  allowedTools: readonly string[] = [],
): void {
  const violations = registeredToolNames.filter((name) => isForbiddenToolName(name, allowedTools));
  if (violations.length > 0) {
    throw new ForbiddenToolError(Array.from(new Set(violations)));
  }
}

/**
 * Ensures the agent runs inside an empty or dedicated scratch workspace directory,
 * never inside the repository root, user home directory, or a directory with secrets/DBs.
 */
export function assertDedicatedWorkspace(workspaceDir: string): string {
  const raw = workspaceDir.trim();
  if (!raw) {
    throw new WorkspaceIsolationError('Workspace directory must be configured.');
  }
  const resolved = path.resolve(raw);
  const home = path.resolve(os.homedir());
  const root = path.parse(resolved).root;

  if (resolved === home || resolved === root) {
    throw new WorkspaceIsolationError(
      `Refusing to run MyPiAgent in unsafe root/home directory: ${resolved}`,
    );
  }

  fs.mkdirSync(resolved, { recursive: true });
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new WorkspaceIsolationError(`Workspace path is not a directory: ${resolved}`);
  }

  const entries = new Set(fs.readdirSync(resolved).map((name) => name.toLowerCase()));
  for (const forbidden of WORKSPACE_FORBIDDEN_ENTRIES) {
    if (entries.has(forbidden.toLowerCase())) {
      throw new WorkspaceIsolationError(
        `Refusing to run MyPiAgent in workspace containing "${forbidden}" (${resolved}). Use a dedicated empty workspace directory.`,
      );
    }
  }

  return resolved;
}
