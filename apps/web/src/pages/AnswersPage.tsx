import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { apiClient } from '../api/client.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input, Textarea } from '../components/ui/Input.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function AnswersPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [questionText, setQuestionText] = useState('');
  const [answerText, setAnswerText] = useState('');

  const answersQuery = useQuery({
    queryKey: ['answers'],
    queryFn: apiClient.getAnswers,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiClient.createAnswer({
        questionText: questionText.trim(),
        answerText: answerText.trim(),
        factIds: [],
      }),
    onSuccess: () => {
      setQuestionText('');
      setAnswerText('');
      void queryClient.invalidateQueries({ queryKey: ['answers'] });
      pushToast({ title: 'Saved to Answer Bank', variant: 'success' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: apiClient.deleteAnswer,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['answers'] }),
  });

  if (answersQuery.isLoading) return <Skeleton className="h-64" />;
  if (answersQuery.isError) {
    return (
      <ErrorState
        message={answersQuery.error.message}
        onRetry={() => void answersQuery.refetch()}
      />
    );
  }

  const answers = answersQuery.data?.answers ?? [];

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-fg">Answer Bank</h1>

      <Card
        title="Add Reusable Form Answer"
        description="Answers stored here (or collected via Telegram during applications) are reused automatically across ATS forms."
      >
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
        >
          <Input
            label="Form Question"
            value={questionText}
            onChange={(e) => setQuestionText(e.target.value)}
            placeholder="e.g. Are you legally authorized to work in the United States?"
          />
          <Textarea
            label="Saved Answer"
            rows={2}
            value={answerText}
            onChange={(e) => setAnswerText(e.target.value)}
            placeholder="e.g. Yes, authorized to work without sponsorship."
          />
          <Button
            type="submit"
            size="sm"
            disabled={!questionText.trim() || !answerText.trim()}
            loading={createMutation.isPending}
          >
            <Plus className="h-3.5 w-3.5" />
            Save Answer
          </Button>
        </form>
      </Card>

      <Card title={`Stored Answers (${answers.length})`}>
        {answers.length === 0 ? (
          <EmptyState
            title="Answer Bank is empty"
            description="When the applier encounters an unknown ATS question, it asks you once and stores the answer here."
          />
        ) : (
          <div className="space-y-2">
            {answers.map((a) => (
              <div
                key={a.id}
                className="flex items-start justify-between gap-3 rounded-sm border border-border p-3 text-sm"
              >
                <div>
                  <p className="font-medium text-fg">{a.questionText}</p>
                  <p className="mt-1 text-xs text-fg-muted">{a.answerText}</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Delete answer"
                  onClick={() => deleteMutation.mutate(a.id)}
                >
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
