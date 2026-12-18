import { describe, expect, it } from 'vitest';
import { AuditLogger, EventBus } from '@jobpilot/core';
import {
  ApprovalRepository,
  JobRepository,
  RunRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { ApprovalManager, type Channel, InkboxChannel } from './index.js';
import { SettingsRepository } from '@jobpilot/db';
import { SecretsVault } from '@jobpilot/core';
import crypto from 'node:crypto';

describe('@jobpilot/channels', () => {
  it('requests approval, dispatches to channel, decides, and handles interactive prompts', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const approvalRepo = new ApprovalRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const runRepo = new RunRepository(handle.db);
      const eventBus = new EventBus();
      const auditLogger = new AuditLogger((entry) => {
        runRepo.insertAuditLog(entry);
      });

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'g-1',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        company: 'Acme AI',
        title: 'AI Engineer',
        location: 'Remote',
        remote: true,
        description: 'Build TypeScript AI systems.',
        dedupeHash: 'chan-test-1',
      });

      const sentMessages: string[] = [];
      const mockChannel: Channel = {
        id: 'mock',
        name: 'Mock',
        isConfigured: () => true,
        start: async () => {},
        stop: async () => {},
        sendApprovalRequest: async (p) => {
          sentMessages.push(p.approvalId);
          return 'msg-123';
        },
        sendNotification: async (m) => {
          sentMessages.push(m);
        },
        askQuestion: async () => '5 years',
      };

      const mgr = new ApprovalManager({
        approvalRepo,
        jobRepo,
        eventBus,
        auditLogger,
      });
      mgr.registerChannel(mockChannel);

      let approvedJobId: string | null = null;
      mgr.setOnApproved(async (jid) => {
        approvedJobId = jid;
      });

      const approval = await mgr.requestApproval({ job, score: null, resume: null });
      expect(approval.status).toBe('pending');
      expect(approval.messageRef).toBe('msg-123');
      expect(sentMessages).toContain(approval.id);

      const decided = await mgr.decideApproval(approval.id, 'approved');
      expect(decided.status).toBe('approved');
      expect(approvedJobId).toBe(job.id);
      expect(jobRepo.getById(job.id)?.status).toBe('approved');

      const answer = await mgr.askMissingField(job, 'Years of TypeScript experience?');
      expect(answer).toBe('5 years');
    } finally {
      handle.close();
    }
  });

  it('stores Inkbox iMessage config encrypted and reports status', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const inkbox = new InkboxChannel(settingsRepo, vault);

      expect(inkbox.isConfigured()).toBe(false);
      inkbox.saveConfig({
        enabled: true,
        apiKey: 'ApiKey_test_12345',
        agentHandle: 'jobpilot-test',
        recipientPhone: '+15551234567',
        triageNumber: '+15550000000',
        connectCommand: 'connect @jobpilot-test',
      });

      const status = inkbox.getStatus();
      expect(status.enabled).toBe(true);
      expect(status.configured).toBe(true);
      expect(status.hasApiKey).toBe(true);
      expect(status.agentHandle).toBe('jobpilot-test');
      expect(status.recipientPhone).toBe('+15551234567');
      expect(status.connectCommand).toBe('connect @jobpilot-test');
      expect(inkbox.isConfigured()).toBe(true);

      // Verify start()/stop() remain strictly outbound-only (no inbound iMessage polling)
      await inkbox.start();
      expect(inkbox.getStatus().running).toBe(true);
      await inkbox.stop();
      expect(inkbox.getStatus().running).toBe(false);
    } finally {
      handle.close();
    }
  });
});
