import fs from 'node:fs';
import path from 'node:path';
import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
  type TextContent,
} from '@earendil-works/pi-ai';
import type { AuditLogger, PolicyGuard } from '@jobpilot/core';
import type { ChatMessage, LlmService } from '@jobpilot/llm';

export interface AgentRunInput {
  systemPrompt: string;
  userPrompt: string;
  tools?: AgentTool[];
  localOnlyMode?: boolean;
  allowedToolNames?: readonly string[];
}

export interface AgentRunOutput {
  text: string;
  model: string;
  tokensUsed: number;
}

export interface AgentRuntime {
  readonly name: string;
  run(input: AgentRunInput): Promise<AgentRunOutput>;
}

const DEFAULT_ZERO_COST = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
};

function createSyntheticModel(modelId = 'jobpilot-router'): Model<Api> {
  return {
    id: modelId,
    name: modelId,
    api: 'openai-completions',
    provider: 'jobpilot',
    baseUrl: 'http://127.0.0.1:11434/v1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768,
    maxTokens: 4096,
  } as Model<Api>;
}

function contentToString(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text: unknown }).text ?? '');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return String(content ?? '');
}

export class PiAgentRuntime implements AgentRuntime {
  readonly name = 'pi-agent-core';

  constructor(
    private readonly llm: LlmService,
    private readonly policyGuard: PolicyGuard,
    private readonly auditLogger: AuditLogger,
  ) {}

  async run(input: AgentRunInput): Promise<AgentRunOutput> {
    let lastModel = 'unknown';
    let totalTokens = 0;

    const agent = new Agent({
      initialState: {
        systemPrompt: input.systemPrompt,
        model: createSyntheticModel(),
        tools: input.tools ?? [],
      },
      beforeToolCall: async ({ toolCall }) => {
        if (input.allowedToolNames && !input.allowedToolNames.includes(toolCall.name)) {
          await this.auditLogger.log({
            actor: 'agent',
            action: 'tool.blocked',
            target: toolCall.name,
            payload: { reason: 'Tool not in agent allowlist' },
          });
          return { block: true, reason: `Tool ${toolCall.name} is not permitted for this agent.` };
        }
        this.policyGuard.assertToolRateLimit(toolCall.name, 60);
        await this.auditLogger.log({
          actor: 'agent',
          action: 'tool.invoke',
          target: toolCall.name,
          payload: { args: toolCall.arguments },
        });
        return undefined;
      },
      streamFn: (_model, context) => {
        const stream = createAssistantMessageEventStream();

        void (async () => {
          try {
            const messages: ChatMessage[] = context.messages
              .filter((m) => m.role === 'system' || m.role === 'user' || m.role === 'assistant')
              .map((m) => ({
                role: m.role as 'system' | 'user' | 'assistant',
                content: contentToString(m.content),
              }));

            const result = await this.llm.complete({
              messages,
              localOnlyMode: input.localOnlyMode,
            });
            lastModel = result.model;
            totalTokens += result.tokensUsed;

            const assistantMsg: AssistantMessage = {
              role: 'assistant',
              content: [{ type: 'text', text: result.content }],
              api: 'openai-completions',
              provider: result.providerId,
              model: result.model,
              usage: {
                input: 0,
                output: result.tokensUsed,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: result.tokensUsed,
                cost: DEFAULT_ZERO_COST,
              },
              stopReason: 'stop',
              timestamp: Date.now(),
            };

            stream.push({ type: 'start', partial: assistantMsg });
            stream.push({
              type: 'text_delta',
              contentIndex: 0,
              delta: result.content,
              partial: assistantMsg,
            });
            stream.push({ type: 'done', reason: 'stop', message: assistantMsg });
            stream.end(assistantMsg);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const errorMsg: AssistantMessage = {
              role: 'assistant',
              content: [],
              api: 'openai-completions',
              provider: 'jobpilot',
              model: lastModel,
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: DEFAULT_ZERO_COST,
              },
              stopReason: 'error',
              errorMessage: msg,
              timestamp: Date.now(),
            };
            stream.push({ type: 'error', reason: 'error', error: errorMsg });
            stream.end(errorMsg);
          }
        })();

        return stream;
      },
    });

    await agent.prompt(input.userPrompt);

    const lastAssistant = [...agent.state.messages]
      .reverse()
      .find((m): m is AssistantMessage => m.role === 'assistant');

    if (lastAssistant?.stopReason === 'error') {
      throw new Error(lastAssistant.errorMessage ?? 'Pi agent execution failed');
    }

    const text = (lastAssistant?.content ?? [])
      .filter((c): c is TextContent => c.type === 'text')
      .map((c) => c.text)
      .join('\n');

    return {
      text,
      model: lastModel,
      tokensUsed: totalTokens,
    };
  }
}

export function loadSkillPlaybook(skillsDir: string, skillName: string): string {
  const filePath = path.join(skillsDir, `${skillName}.md`);
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, 'utf8');
  }
  return `Playbook for ${skillName}`;
}
