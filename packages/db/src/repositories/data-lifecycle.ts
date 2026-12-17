import type { JobpilotDb } from '../client.js';
import {
  agentIdempotency,
  agentNotifications,
  agentServiceTokens,
  agentTasks,
  answerBank,
  applications,
  approvals,
  auditLog,
  companies,
  contacts,
  emailTemplates,
  emails,
  jobScores,
  jobs,
  outreach,
  outreachEvents,
  profile,
  profileFactVersions,
  profileFacts,
  providerConfigs,
  providerUsage,
  resumes,
  runs,
  sessions,
  settings,
  suppressionList,
  tailoredDocuments,
} from '../schema.js';

export function exportAllData(db: JobpilotDb): Record<string, unknown> {
  return {
    exportedAt: new Date().toISOString(),
    settings: db.select().from(settings).all(),
    providers: db
      .select({
        id: providerConfigs.id,
        name: providerConfigs.name,
        baseUrl: providerConfigs.baseUrl,
        model: providerConfigs.model,
        embeddingModel: providerConfigs.embeddingModel,
        priority: providerConfigs.priority,
        enabled: providerConfigs.enabled,
        localOnly: providerConfigs.localOnly,
        rpmLimit: providerConfigs.rpmLimit,
        dailyLimit: providerConfigs.dailyLimit,
      })
      .from(providerConfigs)
      .all(),
    providerUsage: db.select().from(providerUsage).all(),
    profile: db.select().from(profile).all(),
    resumes: db.select().from(resumes).all(),
    profileFacts: db
      .select({
        id: profileFacts.id,
        kind: profileFacts.kind,
        text: profileFacts.text,
        structuredJson: profileFacts.structuredJson,
        sourceResumeId: profileFacts.sourceResumeId,
        createdAt: profileFacts.createdAt,
      })
      .from(profileFacts)
      .all(),
    jobs: db.select().from(jobs).all(),
    jobScores: db.select().from(jobScores).all(),
    tailoredDocuments: db.select().from(tailoredDocuments).all(),
    approvals: db.select().from(approvals).all(),
    applications: db.select().from(applications).all(),
    answerBank: db
      .select({
        id: answerBank.id,
        questionText: answerBank.questionText,
        questionNorm: answerBank.questionNorm,
        answerText: answerBank.answerText,
        factIdsJson: answerBank.factIdsJson,
        createdAt: answerBank.createdAt,
      })
      .from(answerBank)
      .all(),
    companies: db.select().from(companies).all(),
    contacts: db.select().from(contacts).all(),
    emailTemplates: db.select().from(emailTemplates).all(),
    outreach: db.select().from(outreach).all(),
    outreachEvents: db.select().from(outreachEvents).all(),
    suppressionList: db.select().from(suppressionList).all(),
    emails: db.select().from(emails).all(),
    runs: db.select().from(runs).all(),
    auditLog: db.select().from(auditLog).all(),
  };
}

export function wipeAllData(db: JobpilotDb): void {
  db.transaction((tx) => {
    tx.delete(agentNotifications).run();
    tx.delete(agentTasks).run();
    tx.delete(agentIdempotency).run();
    tx.delete(agentServiceTokens).run();
    tx.delete(profileFactVersions).run();
    tx.delete(auditLog).run();
    tx.delete(runs).run();
    tx.delete(emails).run();
    tx.delete(outreachEvents).run();
    tx.delete(outreach).run();
    tx.delete(suppressionList).run();
    tx.delete(contacts).run();
    tx.delete(companies).run();
    tx.delete(emailTemplates).run();
    tx.delete(answerBank).run();
    tx.delete(applications).run();
    tx.delete(approvals).run();
    tx.delete(tailoredDocuments).run();
    tx.delete(jobScores).run();
    tx.delete(jobs).run();
    tx.delete(profileFacts).run();
    tx.delete(resumes).run();
    tx.delete(profile).run();
    tx.delete(providerUsage).run();
    tx.delete(providerConfigs).run();
    tx.delete(sessions).run();
    tx.delete(settings).run();
  });
}
