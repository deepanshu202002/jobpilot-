import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { AuthError, ForbiddenError, type AgentTokenScope } from '@jobpilot/shared';
import { type AgentRepository, type SettingsRepository, hashAgentSecret } from '@jobpilot/db';

export interface AgentAuthenticatedRequest extends Request {
  agentTokenId?: string;
  agentTokenLabel?: string;
  agentScopes?: AgentTokenScope[];
  agentRequestId?: string;
  untrustedTrigger?: boolean;
}

const DEFAULT_PRIVATE_IP_PREFIXES = [
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
  '10.',
  '192.168.',
  '172.16.',
  '172.17.',
  '172.18.',
  '172.19.',
  '172.20.',
  '172.21.',
  '172.22.',
  '172.23.',
  '172.24.',
  '172.25.',
  '172.26.',
  '172.27.',
  '172.28.',
  '172.29.',
  '172.30.',
  '172.31.',
];

function extractClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || '').trim();
}

export function isAllowedAgentClientIp(
  ip: string,
  tokenAllowedIps: readonly string[],
  envAllowlistRaw = process.env.JOBPILOT_AGENT_ALLOWED_IPS,
): boolean {
  const cleanIp = ip.trim();
  const explicitList = [
    ...tokenAllowedIps,
    ...(envAllowlistRaw
      ? envAllowlistRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : []),
  ];

  if (explicitList.length > 0) {
    return explicitList.some((allowed) => cleanIp === allowed || cleanIp === `::ffff:${allowed}`);
  }

  // Default: loopback or RFC1918 private network only (never arbitrary public internet)
  return DEFAULT_PRIVATE_IP_PREFIXES.some(
    (prefix) => cleanIp === prefix || cleanIp.startsWith(prefix),
  );
}

export function createRequireAgentAuth(agentRepo: AgentRepository) {
  return (req: AgentAuthenticatedRequest, res: Response, next: NextFunction): void => {
    const reqIdHeader = req.headers['x-request-id'];
    const requestId =
      typeof reqIdHeader === 'string' && reqIdHeader.trim()
        ? reqIdHeader.trim().slice(0, 128)
        : `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    req.agentRequestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next(new AuthError('Missing Bearer agent service token'));
      return;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      next(new AuthError('Empty agent service token'));
      return;
    }

    let tokenId = '';
    let tokenLabel = '';
    let scopes: AgentTokenScope[] = [];
    let allowedIps: string[] = [];

    const dbToken = agentRepo.verifyToken(token);
    if (dbToken) {
      tokenId = dbToken.id;
      tokenLabel = dbToken.label;
      scopes = dbToken.scopes;
      allowedIps = dbToken.allowedIps;
    } else {
      // Optional single-machine / container env token fallback
      const envToken = process.env.JOBPILOT_AGENT_TOKEN?.trim();
      if (!envToken) {
        next(new AuthError('Invalid or revoked agent service token'));
        return;
      }
      const a = Buffer.from(hashAgentSecret(token), 'hex');
      const b = Buffer.from(hashAgentSecret(envToken), 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        next(new AuthError('Invalid agent service token'));
        return;
      }
      const envScopes = (process.env.JOBPILOT_AGENT_SCOPES ?? 'read,write,gated')
        .split(',')
        .map((s) => s.trim())
        .filter((s): s is AgentTokenScope => s === 'read' || s === 'write' || s === 'gated');
      tokenId = 'env_agent_token';
      tokenLabel = 'env-configured';
      scopes = envScopes;
    }

    const clientIp = extractClientIp(req);
    if (!isAllowedAgentClientIp(clientIp, allowedIps)) {
      next(new ForbiddenError(`Agent API access denied from IP "${clientIp}"`));
      return;
    }

    const untrustedHeader = req.headers['x-untrusted-trigger'];
    req.untrustedTrigger =
      String(untrustedHeader ?? '').toLowerCase() === 'true' ||
      (req.body &&
        typeof req.body === 'object' &&
        (req.body as { untrustedTrigger?: unknown }).untrustedTrigger === true);

    req.agentTokenId = tokenId;
    req.agentTokenLabel = tokenLabel;
    req.agentScopes = scopes;
    next();
  };
}

export function requireAgentScope(scope: AgentTokenScope) {
  return (req: AgentAuthenticatedRequest, _res: Response, next: NextFunction): void => {
    const scopes = req.agentScopes ?? [];
    if (!scopes.includes(scope)) {
      next(
        new ForbiddenError(
          `Agent token lacks required "${scope}" scope (granted: ${scopes.join(', ') || 'none'})`,
        ),
      );
      return;
    }
    if (scope === 'gated' && req.untrustedTrigger) {
      next(
        new ForbiddenError(
          'Gated tools cannot be invoked from a turn triggered solely by untrusted external content.',
        ),
      );
      return;
    }
    next();
  };
}

export function provisionHumanDecisionCredential(settingsRepo: SettingsRepository): {
  plaintextHumanToken: string;
} {
  const plaintextHumanToken = `jphd_${crypto.randomBytes(24).toString('hex')}`;
  settingsRepo.set('human_decision_token_hash', {
    tokenHash: hashAgentSecret(plaintextHumanToken),
    updatedAt: new Date().toISOString(),
  });
  return { plaintextHumanToken };
}

/**
 * Authenticates ONLY the separate human-decision credential (used deterministically
 * by the gateway on "YES <code>" replies). Rejects agent service tokens with 403 so
 * the AI agent can never approve its own actions.
 */
export function createRequireHumanDecisionAuth(
  settingsRepo: SettingsRepository,
  agentRepo: AgentRepository,
) {
  return (req: AgentAuthenticatedRequest, res: Response, next: NextFunction): void => {
    const reqIdHeader = req.headers['x-request-id'];
    const requestId =
      typeof reqIdHeader === 'string' && reqIdHeader.trim()
        ? reqIdHeader.trim().slice(0, 128)
        : `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    req.agentRequestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next(new AuthError('Missing Bearer human-decision credential'));
      return;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      next(new AuthError('Empty human-decision credential'));
      return;
    }

    // Explicitly block agent tokens (even with 'gated' scope) from calling evidence-recording endpoints
    if (agentRepo.verifyToken(token)) {
      next(
        new ForbiddenError(
          'Agent service tokens cannot confirm approvals; a separate human-decision credential is required.',
        ),
      );
      return;
    }
    const envAgentTok = process.env.JOBPILOT_AGENT_TOKEN?.trim();
    if (envAgentTok && token === envAgentTok) {
      next(
        new ForbiddenError(
          'Agent service tokens cannot confirm approvals; a separate human-decision credential is required.',
        ),
      );
      return;
    }

    const candidateHash = hashAgentSecret(token);
    const storedHash =
      settingsRepo.get<{ tokenHash?: string }>('human_decision_token_hash')?.tokenHash?.trim() ||
      '';
    const envHumanTok = process.env.JOBPILOT_HUMAN_APPROVAL_TOKEN?.trim() || '';
    const expectedHash = storedHash || (envHumanTok ? hashAgentSecret(envHumanTok) : '');

    if (!expectedHash) {
      next(new ForbiddenError('Human-decision credential is not configured on this server.'));
      return;
    }
    const a = Buffer.from(candidateHash, 'hex');
    const b = Buffer.from(expectedHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      next(new AuthError('Invalid human-decision credential'));
      return;
    }

    const clientIp = extractClientIp(req);
    if (!isAllowedAgentClientIp(clientIp, [])) {
      next(new ForbiddenError(`Human-decision endpoint denied from IP "${clientIp}"`));
      return;
    }

    req.agentTokenId = 'human_decision_credential';
    req.agentTokenLabel = 'human-decision';
    next();
  };
}

export const agentApiRateLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const r = req as AgentAuthenticatedRequest;
    return r.agentTokenId || req.ip || 'agent';
  },
  handler: (_req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Agent API rate limit exceeded; slow down and retry.',
      },
    });
  },
});
