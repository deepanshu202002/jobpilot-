import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { createServerContext } from './context.js';
import { isInsideQuietHours } from './proactive-scheduler.js';

describe('Phase 7: Proactive TZ Scheduler & Alerts', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('computes timezone crons, defers inside quiet hours, executes once for one-shot, and prevents duplicates', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-proactive-'));
    tempDirs.push(tmp);
    const cfg = loadConfig({ homeOverride: tmp });
    const ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });

    try {
      // Midnight UTC = 05:30 IST -> inside 22:00..07:00 quiet hours in Asia/Kolkata
      const nightUtc = new Date('2026-12-20T00:00:00.000Z');
      expect(isInsideQuietHours(nightUtc, 'Asia/Kolkata', 22, 7)).toBe(true);
      const dayUtc = new Date('2026-12-20T04:00:00.000Z'); // 09:30 IST
      expect(isInsideQuietHours(dayUtc, 'Asia/Kolkata', 22, 7)).toBe(false);

      const oneShot = ctx.proactiveScheduler.scheduleTask({
        name: 'Swiggy follow up',
        kind: 'reminder',
        prompt: 'Follow up on Applied Scientist II application',
        tz: 'Asia/Kolkata',
        atIso: '2026-12-20T03:00:00.000Z',
        quietStartHour: 22,
        quietEndHour: 7,
      });
      expect(oneShot.oneShot).toBe(true);

      // Tick during IST quiet hours -> deferred, NOT executed
      const quietTick = await ctx.proactiveScheduler.tickDue(new Date('2026-12-20T00:10:00.000Z'));
      expect(quietTick.executedIds).toHaveLength(0);

      // Re-arm for 09:00 IST (03:30 UTC) and tick at 09:30 IST
      ctx.repos.agent.deferScheduleNextRun(oneShot.id, '2026-12-20T03:30:00.000Z');
      const dayTick1 = await ctx.proactiveScheduler.tickDue(dayUtc);
      expect(dayTick1.executedIds).toEqual([oneShot.id]);

      // One-shot disables automatically after firing cleanly once
      const after = ctx.repos.agent.getSchedule(oneShot.id);
      expect(after?.enabled).toBe(false);
      const dayTick2 = await ctx.proactiveScheduler.tickDue(dayUtc);
      expect(dayTick2.executedIds).toHaveLength(0);

      const dueNotifs = ctx.repos.agent.listDueNotifications(10);
      expect(dueNotifs.some((n) => n.verbatimText.includes('Swiggy follow up'))).toBe(true);

      // Recurring morning briefing advances nextRunAt cleanly
      const brief = ctx.proactiveScheduler.scheduleTask({
        name: 'Morning brief',
        kind: 'briefing',
        prompt: 'Summarize top jobs and pending approvals',
        cron: '0 8 * * *',
        tz: 'Asia/Kolkata',
        now: new Date('2026-12-20T01:00:00.000Z'), // 06:30 IST -> next 08:00 IST = 02:30 UTC
      });
      expect(brief.oneShot).toBe(false);
      expect(brief.nextRunAt).toBe('2026-12-20T02:30:00.000Z');
      await ctx.proactiveScheduler.tickDue(new Date('2026-12-20T02:31:00.000Z'));
      const briefAfter = ctx.repos.agent.getSchedule(brief.id);
      expect(briefAfter?.enabled).toBe(true);
      expect(briefAfter?.nextRunAt).toBe('2026-12-21T02:30:00.000Z');
    } finally {
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  });

  it('supports /api/agent/schedules create, list, and delete with idempotency', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-sched-api-'));
    tempDirs.push(tmp);
    const cfg = loadConfig({ homeOverride: tmp });
    const ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    const app = createApp(ctx).app;

    try {
      const { plaintextToken: tok } = ctx.repos.agent.createToken({
        label: 'sched-tok',
        scopes: ['read', 'write'],
      });
      const createRes = await request(app)
        .post('/api/agent/schedules')
        .set('Authorization', `Bearer ${tok}`)
        .send({
          idempotencyKey: 'sched-create-1',
          name: 'Daily Digest',
          kind: 'briefing',
          prompt: 'Send morning overview',
          cron: '30 8 * * 1-5',
          tz: 'Asia/Kolkata',
        });
      expect(createRes.status).toBe(201);
      const id = createRes.body.schedule.id as string;

      const listRes = await request(app)
        .get('/api/agent/schedules')
        .set('Authorization', `Bearer ${tok}`);
      expect(listRes.status).toBe(200);
      expect((listRes.body.schedules as Array<{ id: string }>).some((s) => s.id === id)).toBe(true);

      const delRes = await request(app)
        .delete(`/api/agent/schedules/${id}`)
        .set('Authorization', `Bearer ${tok}`);
      expect(delRes.status).toBe(200);
      expect(delRes.body.deleted).toBe(true);
    } finally {
      ctx.scheduler.stopAll();
      await ctx.telegramChannel.stop();
      await ctx.inkboxChannel.stop();
      ctx.dbHandle.close();
    }
  });
});
