import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TailoredContent } from '@jobpilot/shared';
import { loadConfig } from '@jobpilot/core';
import { createApp } from './app.js';
import { ensurePasscodeInitialized } from './auth.js';
import { createServerContext, type ServerContext } from './context.js';
import { classifyUserMessageIntents, resolveProposalReferences } from './conversation-flow.js';
import {
  answerJobOrCompanyQuestion,
  applyProposalEdit,
  findResumeByHint,
  parseModifyDirectives,
  promoteBulletsBySkills,
  trimSummaryLines,
} from './edit-and-qa.js';

function makeTailoredContent(): TailoredContent {
  return {
    headline: 'AI & ML Engineer',
    summary: [
      { text: 'First summary line covering distributed ML platforms.', factIds: ['f1'] },
      { text: 'Second summary line covering evaluation harnesses.', factIds: ['f1'] },
      { text: 'Third extra summary line that should be trimmed.', factIds: ['f2'] },
    ],
    skills: [{ text: 'Python, RAG, TypeScript', factIds: ['f1'] }],
    experience: [
      {
        company: 'Acme',
        title: 'AI Engineer',
        dates: '2024 - 2026',
        factId: 'f1',
        bullets: [
          { text: 'Built REST dashboards for analytics teams.', factIds: ['f2'] },
          { text: 'Shipped production RAG retrieval pipeline cutting latency by 40%.', factIds: ['f1'] },
        ],
      },
    ],
    projects: [],
    education: [],
    coverLetterParagraphs: [{ text: 'Excited to apply for this role.', factIds: ['f1'] }],
  };
}

describe('Phase 5: Edit Loop & Question Answering', () => {
  let tmpHome: string;
  let ctx: ServerContext;
  let app: ReturnType<typeof createApp>['app'];
  let readToken: string;
  let writeToken: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'jp-phase5-'));
    const cfg = loadConfig({ homeOverride: tmpHome });
    ctx = await createServerContext(cfg, {
      dbPathOverride: ':memory:',
      disableKeytar: true,
      disableFileLogs: true,
    });
    ensurePasscodeInitialized(ctx.repos.settings);
    app = createApp(ctx).app;
    readToken = ctx.repos.agent.createToken({
      label: 'p5-read',
      scopes: ['read'],
    }).plaintextToken;
    writeToken = ctx.repos.agent.createToken({
      label: 'p5-write',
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

  function seedBase() {
    const job = ctx.repos.jobs.upsertByDedupeHash({
      source: 'linkedin',
      externalId: 'swiggy-ai-1',
      url: 'https://www.linkedin.com/jobs/view/777111',
      company: 'Swiggy',
      title: 'AI Engineer',
      location: 'Bengaluru',
      remote: false,
      description: 'Build RAG and LLM systems for ordering experiences.',
      dedupeHash: 'p5-swiggy-ai',
    }).job;

    const aiResume = ctx.repos.profile.createResume({
      roleTag: 'AI Engineer',
      label: 'AI Engineer Resume',
      filename: 'ai_engineer.pdf',
      filePath: path.join(tmpHome, 'ai_engineer.pdf'),
      isDefault: true,
    });
    const mlResume = ctx.repos.profile.createResume({
      roleTag: 'ML Engineer',
      label: 'ML Specialist Resume',
      filename: 'ml_resume.pdf',
      filePath: path.join(tmpHome, 'ml_resume.pdf'),
      isDefault: false,
    });

    ctx.repos.profile.createFact({
      id: 'f1',
      kind: 'experience',
      text: 'Built production RAG pipeline cutting latency by 40%.',
      structured: {},
      provenanceSource: 'user_confirmed',
      confirmedAt: new Date().toISOString(),
    });
    ctx.repos.profile.createFact({
      id: 'f2',
      kind: 'skill',
      text: 'Built REST dashboards in TypeScript.',
      structured: {},
      provenanceSource: 'user_confirmed',
      confirmedAt: new Date().toISOString(),
    });

    const proposal = ctx.repos.conversation.createProposal({
      threadKey: 'imessage:p5',
      actionKind: 'apply',
      jobIds: [job.id],
      resumeId: aiResume.id,
      summary: 'Apply to AI Engineer at Swiggy using AI Engineer Resume',
    });

    return { job, aiResume, mlResume, proposal };
  }

  it('parses natural modify directives and transforms content deterministically without losing factIds', () => {
    const d1 = parseModifyDirectives('use the ML one and make it shorter');
    expect(d1.resumeHint).toBe('ML');
    expect(d1.shorterSummary).toBe(true);
    expect(d1.addCoverLetter).toBe(false);

    const d2 = parseModifyDirectives('emphasize RAG, Python and write a cover letter first');
    expect(d2.emphasizeSkills).toEqual(['RAG', 'Python']);
    expect(d2.addCoverLetter).toBe(true);

    const d3 = parseModifyDirectives('set Notice Period to 30 days');
    expect(d3.answerOverrides).toEqual({ 'Notice Period': '30 days' });

    const { aiResume, mlResume } = seedBase();
    expect(findResumeByHint([aiResume, mlResume], 'ML')?.id).toBe(mlResume.id);

    const baseContent = makeTailoredContent();
    const trimmed = trimSummaryLines(baseContent, 2);
    expect(trimmed.trimmed).toBe(true);
    expect(trimmed.content.summary).toHaveLength(2);
    expect(trimmed.content.summary[0]?.factIds).toEqual(['f1']);

    const promoted = promoteBulletsBySkills(baseContent, ['RAG']);
    expect(promoted.promotedCount).toBeGreaterThan(0);
    expect(promoted.content.experience[0]?.bullets[0]?.text).toContain('RAG');
    expect(promoted.content.experience[0]?.bullets[0]?.factIds).toEqual(['f1']);
  });

  it('switches to ML resume, shortens summary, stays open, and lets a bare "yes" resolve cleanly', async () => {
    const { job, mlResume, proposal } = seedBase();

    const tailorSpy = vi
      .spyOn(ctx.tailorService, 'tailorForJob')
      .mockImplementation(async ({ resume }) => {
        const doc = ctx.repos.jobs.createTailoredDocument({
          jobId: job.id,
          resumeId: resume.id,
          content: makeTailoredContent(),
          factIds: ['f1', 'f2'],
          validationStatus: 'passed',
          status: 'ready',
        });
        return { document: doc, violations: [] };
      });

    const edited = await applyProposalEdit(ctx, {
      proposalId: proposal.id,
      instruction: 'use the ML one and make it shorter',
      baseUrl: 'http://127.0.0.1:4310',
    });

    expect(tailorSpy).toHaveBeenCalledTimes(1);
    expect(tailorSpy.mock.calls[0]?.[0].resume.id).toBe(mlResume.id);
    expect(edited.proposal.status).toBe('open');
    expect(edited.proposal.resumeId).toBe(mlResume.id);
    expect(edited.askToProceed).toBe(true);
    expect(edited.previewUrl).toBe(`http://127.0.0.1:4310/jobs/${job.id}#tailored-preview`);
    expect(edited.replyText).toContain('ML Specialist Resume');
    expect(edited.replyText).toContain(edited.previewUrl);
    expect(edited.message.topic).toBe('modify_confirm');

    const storedDoc = ctx.repos.jobs.getLatestTailoredDocument(job.id);
    expect(storedDoc?.content.summary).toHaveLength(2);

    // Follow-up bare "yes" right after modify_confirm should resolve to this proposal
    const state = ctx.repos.conversation.getState('imessage:p5');
    const open = ctx.repos.conversation.listOpenProposals('imessage:p5');
    const cls = await classifyUserMessageIntents({
      message: 'yes',
      openProposals: open,
      lastAssistantTopic: state.lastAssistantTopic,
      lastShownItems: state.lastShownItems,
      recentMessages: ctx.repos.conversation.getRecentMessages('imessage:p5', 5),
      llm: null,
    });
    const resolved = resolveProposalReferences({
      message: 'yes',
      intent: cls.intents[0]!,
      openProposals: open,
      lastShownItems: state.lastShownItems,
      lastAssistantTopic: state.lastAssistantTopic,
      lastAssistantProposalIds: state.activeProposalIds,
    });
    expect(resolved.status).toBe('resolved');
    expect(resolved.proposalIds).toEqual([proposal.id]);
  });

  it('adds cover letter with cached company facts, promotes RAG bullets, and saves answer overrides', async () => {
    const { job, proposal } = seedBase();
    ctx.repos.contacts.upsertCompany({
      name: 'Swiggy',
      contextFacts: [
        {
          id: 'cf1',
          text: 'Swiggy operates food delivery and Instamart quick commerce in India.',
          sourceUrl: 'https://www.swiggy.com/corporate/',
          fetchedAt: new Date().toISOString(),
        },
      ],
      ttlDays: 3,
    });

    vi.spyOn(ctx.tailorService, 'tailorForJob').mockImplementation(async ({ resume }) => {
      const doc = ctx.repos.jobs.createTailoredDocument({
        jobId: job.id,
        resumeId: resume.id,
        content: makeTailoredContent(),
        factIds: ['f1', 'f2'],
        validationStatus: 'passed',
        status: 'ready',
      });
      return { document: doc, violations: [] };
    });

    const clSpy = vi.spyOn(ctx.tailorService, 'generateCoverLetter').mockResolvedValue({
      paragraphs: [{ text: 'I built RAG pipelines.', factIds: ['f1'], companyFactIds: ['cf1'] }],
      plainText: 'I built RAG pipelines.',
      coverLetterPdfPath: path.join(tmpHome, 'swiggy-cl.pdf'),
      document: null,
      validationStatus: 'passed',
      violations: [],
    });

    const edited = await applyProposalEdit(ctx, {
      proposalId: proposal.id,
      instruction: 'emphasize RAG and write a cover letter first',
      answerOverrides: { 'Notice Period': '30 days' },
      saveAnswersToBank: true,
      alreadyAuthorized: true,
    });

    expect(clSpy).toHaveBeenCalledTimes(1);
    expect(clSpy.mock.calls[0]?.[0].companyContext?.[0]?.id).toBe('cf1');
    expect(edited.coverLetterAdded).toBe(true);
    expect(edited.askToProceed).toBe(false);
    expect(edited.message.topic).toBe('applying');
    expect(edited.proposal.answers['Notice Period']).toBe('30 days');
    expect(ctx.repos.answers.findExact('Notice Period')?.answerText).toBe('30 days');

    const updatedDoc = ctx.repos.jobs.getLatestTailoredDocument(job.id);
    expect(updatedDoc?.content.experience[0]?.bullets[0]?.text).toContain('RAG');
  });

  it('answers company questions with web sources and marks topic=question so bare "yes" clarifies', async () => {
    const { proposal } = seedBase();

    vi.spyOn(ctx.hybridSearch, 'search').mockResolvedValue({
      question: 'what does Swiggy actually do?',
      scope: 'company',
      sanitizedWebQuery: 'what does Swiggy actually do?',
      fromJobsData: ['AI Engineer at Swiggy (Bengaluru, posted today) - https://www.linkedin.com/jobs/view/777111'],
      fromWeb: [
        {
          title: 'Swiggy Corporate',
          url: 'https://www.swiggy.com/corporate/',
          snippet: 'On-demand food delivery and quick commerce platform.',
        },
      ],
      webStatus: 'ok',
      webProviderId: 'duckduckgo',
      companySaved: 'Swiggy',
      formattedText: '...',
      untrustedWebWrapped: null,
      groundedData: { urls: ['https://www.swiggy.com/corporate/'], titles: ['Swiggy Corporate'], numbers: [] },
    });

    const ans = await answerJobOrCompanyQuestion(ctx, {
      question: 'what does Swiggy actually do?',
      threadKey: 'imessage:p5',
      proposalId: proposal.id,
    });

    expect(ans.replyText).toContain('From your jobs data:');
    expect(ans.replyText).toContain('From the web:');
    expect(ans.replyText).toContain('https://www.swiggy.com/corporate/');
    expect(ans.webSources).toEqual(['https://www.swiggy.com/corporate/']);
    expect(ans.message.topic).toBe('question');

    // A bare "yes" right after a question must NOT auto-approve the open proposal!
    const state = ctx.repos.conversation.getState('imessage:p5');
    const open = ctx.repos.conversation.listOpenProposals('imessage:p5');
    const cls = await classifyUserMessageIntents({
      message: 'yes',
      openProposals: open,
      lastAssistantTopic: state.lastAssistantTopic,
      lastShownItems: state.lastShownItems,
      recentMessages: ctx.repos.conversation.getRecentMessages('imessage:p5', 5),
      llm: null,
    });
    const resolved = resolveProposalReferences({
      message: 'yes',
      intent: cls.intents[0]!,
      openProposals: open,
      lastShownItems: state.lastShownItems,
      lastAssistantTopic: state.lastAssistantTopic,
      lastAssistantProposalIds: state.activeProposalIds,
    });
    expect(resolved.status).toBe('clarify');
    expect(resolved.clarifyingQuestion).toBeTruthy();
  });

  it('exposes /conversation/proposals/:id/edit (write scope) and /conversation/ask (read scope) routes', async () => {
    const { proposal } = seedBase();

    const forbidden = await request(app)
      .post(`/api/agent/conversation/proposals/${proposal.id}/edit`)
      .set('Authorization', `Bearer ${readToken}`)
      .send({ instruction: 'make it shorter' });
    expect(forbidden.status).toBe(403);

    vi.spyOn(ctx.tailorService, 'tailorForJob').mockImplementation(async ({ job, resume }) => {
      const doc = ctx.repos.jobs.createTailoredDocument({
        jobId: job.id,
        resumeId: resume.id,
        content: makeTailoredContent(),
        factIds: ['f1'],
        validationStatus: 'passed',
        status: 'ready',
      });
      return { document: doc, violations: [] };
    });

    const editRes = await request(app)
      .post(`/api/agent/conversation/proposals/${proposal.id}/edit`)
      .set('Authorization', `Bearer ${writeToken}`)
      .send({ instruction: 'make it shorter' });
    expect(editRes.status).toBe(200);
    expect(editRes.body.proposal.id).toBe(proposal.id);
    expect(editRes.body.previewUrl).toContain('#tailored-preview');

    vi.spyOn(ctx.hybridSearch, 'search').mockResolvedValue({
      question: 'Swiggy engineering stack',
      scope: 'company',
      sanitizedWebQuery: 'Swiggy engineering stack',
      fromJobsData: ['AI Engineer at Swiggy'],
      fromWeb: [],
      webStatus: 'unavailable',
      webProviderId: null,
      webWarning: "I couldn't check the web right now.",
      companySaved: null,
      formattedText: '...',
      untrustedWebWrapped: null,
      groundedData: { urls: [], titles: [], numbers: [] },
    });

    const askRes = await request(app)
      .post('/api/agent/conversation/ask')
      .set('Authorization', `Bearer ${readToken}`)
      .send({ question: 'Swiggy engineering stack', threadKey: 'imessage:p5', proposalId: proposal.id });
    expect(askRes.status).toBe(200);
    expect(askRes.body.message.topic).toBe('question');
    expect(askRes.body.replyText).toContain('From your jobs data:');
  });
});
