import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { AuthError, ForbiddenError, ValidationError, toErrorEnvelope } from '@jobpilot/shared';
import type { SessionRepository } from '@jobpilot/db';
import { SESSION_COOKIE_NAME, hashSessionToken, parseCookies } from './auth.js';

export interface AuthenticatedRequest extends Request {
  sessionExpiresAt?: string;
  sessionTokenHash?: string;
}

export function csrfOriginCheck(req: Request, _res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const host = req.headers.host;

  if (origin && host) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.host !== host) {
        next(new ForbiddenError('CSRF origin mismatch'));
        return;
      }
    } catch {
      next(new ForbiddenError('Invalid Origin header'));
      return;
    }
  }
  next();
}

export function createRequireAuth(sessionRepo: SessionRepository) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) {
      next(new AuthError());
      return;
    }
    const tokenHash = hashSessionToken(token);
    const session = sessionRepo.findValid(tokenHash);
    if (!session) {
      next(new AuthError('Session expired or invalid'));
      return;
    }
    req.sessionExpiresAt = session.expiresAt;
    req.sessionTokenHash = tokenHash;
    next();
  };
}

export function parseBody<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  body: unknown,
): z.output<TSchema> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError('Invalid request body', parsed.error.flatten());
  }
  return parsed.data as z.output<TSchema>;
}

export function parseQuery<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  query: unknown,
): z.output<TSchema> {
  const parsed = schema.safeParse(query);
  if (!parsed.success) {
    throw new ValidationError('Invalid query parameters', parsed.error.flatten());
  }
  return parsed.data as z.output<TSchema>;
}

export function errorMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const { statusCode, body } = toErrorEnvelope(err);
  res.status(statusCode).json(body);
}
