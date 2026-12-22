import { CheckCheck, Send, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client.js';
import { Button } from './ui/Button.js';
import { IconButton } from './ui/IconButton.js';

const QUICK_REPLIES = [
  'Find new AI Engineer jobs posted today',
  'Show status of my applications',
  'What mode are you in?',
  'Only show remote jobs',
] as const;

function renderAssistantContent(text: string) {
  const lines = text.split('\n');
  const numbered = lines.filter((l) => /^\d+\.\s+/.test(l.trim()));
  if (numbered.length >= 2) {
    return (
      <div className="space-y-1.5">
        {lines.map((line, i) => {
          const trimmed = line.trim();
          if (!trimmed) return null;
          if (/^\d+\.\s+/.test(trimmed)) {
            return (
              <div
                key={i}
                className="rounded-sm border border-border bg-surface px-2.5 py-1.5 text-xs text-fg"
              >
                {trimmed}
              </div>
            );
          }
          return (
            <p key={i} className="leading-relaxed">
              {line}
            </p>
          );
        })}
      </div>
    );
  }
  return <div className="whitespace-pre-wrap leading-relaxed">{text}</div>;
}

export function AssistantChatPanel({
  thread = 'dashboard',
  headerActions,
  className = '',
}: {
  thread?: string;
  headerActions?: React.ReactNode;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const chatQuery = useQuery({
    queryKey: ['chatHistory', thread],
    queryFn: () => apiClient.getChatHistory(thread),
  });

  const sendMutation = useMutation({
    mutationFn: (msg: string) => apiClient.sendChatMessage(msg, thread),
    onSuccess: () => {
      setInput('');
      void queryClient.invalidateQueries({ queryKey: ['chatHistory', thread] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
    },
  });

  const clearMutation = useMutation({
    mutationFn: () => apiClient.clearChatHistory(thread),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['chatHistory', thread] });
    },
  });

  const history = chatQuery.data?.history ?? [];

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [history.length, sendMutation.isPending]);

  const submit = (text: string) => {
    const clean = text.trim();
    if (!clean || sendMutation.isPending) return;
    sendMutation.mutate(clean);
  };

  return (
    <div className={`flex flex-col ${className}`}>
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
          <div>
            <div className="text-sm font-semibold text-fg">AI Assistant</div>
            <div className="text-[11px] text-fg-muted">MyPiAgent · plain-text replies</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <IconButton
            label="Clear chat history"
            size="sm"
            onClick={() => clearMutation.mutate()}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </IconButton>
          {headerActions}
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5 text-xs">
        {history.length === 0 ? (
          <div className="space-y-3 rounded-md border border-border bg-bg p-3.5 text-fg-muted">
            <p className="font-medium text-fg">Ask in natural language:</p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REPLIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => submit(q)}
                  className="rounded-pill border border-border bg-surface px-3 py-1.5 text-left text-[11px] font-medium text-fg transition-colors hover:border-accent/50 hover:text-accent"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          history.map((turn, idx) => {
            const isUser = turn.role === 'user';
            const time = turn.ts
              ? new Date(turn.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : '';
            const isLastUser = isUser && idx === history.length - 1;
            const hasReplyAfter = !isUser || idx < history.length - 1;
            return (
              <div
                key={`${turn.ts}-${idx}`}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${
                    isUser
                      ? 'rounded-br-sm bg-accent text-accent-fg'
                      : 'rounded-bl-sm border border-border bg-surface-muted/60 text-fg'
                  }`}
                >
                  {isUser ? (
                    <div className="whitespace-pre-wrap leading-relaxed">{turn.content}</div>
                  ) : (
                    renderAssistantContent(turn.content)
                  )}
                </div>
                <div className="mt-0.5 flex items-center gap-1 px-1 text-[10px] text-fg-muted">
                  <span>{time}</span>
                  {isUser && (
                    <span className="inline-flex items-center gap-0.5">
                      <CheckCheck className="h-3 w-3 text-accent" aria-hidden="true" />
                      {hasReplyAfter ? 'Read' : isLastUser && sendMutation.isPending ? 'Delivered' : 'Sent'}
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}

        {sendMutation.isPending && (
          <div className="flex items-start">
            <div
              aria-label="Assistant is typing"
              className="inline-flex items-center gap-1 rounded-2xl rounded-bl-sm border border-border bg-surface-muted/60 px-3.5 py-2.5"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-fg-muted" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-fg-muted [animation-delay:150ms]" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-fg-muted [animation-delay:300ms]" />
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {history.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-t border-border/60 px-3 py-2">
          {QUICK_REPLIES.slice(0, 3).map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => submit(q)}
              className="rounded-pill border border-border bg-surface px-2.5 py-1 text-[11px] text-fg-muted transition-colors hover:border-accent/50 hover:text-fg"
            >
              {q}
            </button>
          ))}
        </div>
      )}

      <form
        className="flex items-center gap-2 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit(input);
        }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message JobPilot naturally..."
          className="h-9 flex-1 rounded-pill border border-border bg-bg px-3.5 text-xs text-fg placeholder:text-fg-muted focus:border-border-strong focus:outline-none"
        />
        <Button type="submit" size="sm" loading={sendMutation.isPending}>
          <Send className="h-3.5 w-3.5" />
          <span className="sr-only sm:not-sr-only">Send</span>
        </Button>
      </form>
    </div>
  );
}
