import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Plus, Trash2 } from 'lucide-react';
import type { AnswerBankEntry } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.js';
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

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(answers, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'jobpilot-answer-bank.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns: DataTableColumn<AnswerBankEntry>[] = [
    {
      id: 'question',
      header: 'Question',
      sortValue: (r) => r.questionText,
      render: (r) => <span className="font-medium text-fg">{r.questionText}</span>,
    },
    {
      id: 'answer',
      header: 'Saved Answer',
      sortValue: (r) => r.answerText,
      render: (r) => <span className="text-xs text-fg-muted">{r.answerText}</span>,
    },
    {
      id: 'actions',
      header: '',
      className: 'w-14 text-right',
      render: (r) => (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Delete answer"
          onClick={() => deleteMutation.mutate(r.id)}
        >
          <Trash2 className="h-4 w-4 text-danger" />
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-fg">Answer Bank</h1>
        {answers.length > 0 && (
          <Button variant="secondary" size="sm" onClick={exportJson}>
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </Button>
        )}
      </div>

      <Card
        title="Add Reusable Form Answer"
        description="Answers stored here are reused automatically across ATS forms without inventing facts."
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
            placeholder="e.g. Are you legally authorized to work in India?"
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
            description="When the applier encounters an unknown ATS question, it asks once and stores the answer here."
          />
        ) : (
          <DataTable
            rows={answers}
            columns={columns}
            searchPlaceholder="Search questions or answers..."
            searchText={(r) => `${r.questionText} ${r.answerText}`}
          />
        )}
      </Card>
    </div>
  );
}
