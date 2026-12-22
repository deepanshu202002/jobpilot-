import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { ensurePasscodeInitialized } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';

describe('Phase 6: /conversation/voice-compose API', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let writeToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-phase6-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ensurePasscodeInitialized(ctx.repos.settings);
    app = createApp(ctx).app;
    writeToken = ctx.repos.agent.createToken({
      label: 'p6-write',
      scopes: ['read', 'write'],
    }).plaintextToken;
  });

  afterEach(async () => {
    ctx.connectionManager.stopAllWatchers();
    ctx.scheduler.stopAll();
    await ctx.telegramChannel.stop();
    await ctx.inkboxChannel.stop();
    ctx.dbHandle.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('composes varied fallback messages via POST /api/agent/conversation/voice-compose and records them', async () => {
    const r1 = await request(app)
      .post('/api/agent/conversation/voice-compose')
      .set('Authorization', `Bearer ${writeToken}`)
      .send({
        threadKey: 'imessage:p6',
        slot: 'ack_search',
        vars: { query: 'AI Engineer' },
        useLlm: false,
        recordMessage: true,
      });
    expect(r1.status).toBe(200);
    expect(r1.body.source).toBe('fallback');
    expect(r1.body.text).toContain('AI Engineer');
    expect(r1.body.messages.length).toBeLessThanOrEqual(2);

    const r2 = await request(app)
      .post('/api/agent/conversation/voice-compose')
      .set('Authorization', `Bearer ${writeToken}`)
      .send({
        threadKey: 'imessage:p6',
        slot: 'ack_search',
        vars: { query: 'AI Engineer' },
        useLlm: false,
        recordMessage: true,
      });
    expect(r2.status).toBe(200);
    expect(r2.body.fallbackId).not.toBe(r1.body.fallbackId);
    expect(r2.body.text).not.toBe(r1.body.text);

    const recent = ctx.repos.conversation.getRecentAssistantMessages('imessage:p6', 10);
    expect(recent).toHaveLength(2);
  });
});
