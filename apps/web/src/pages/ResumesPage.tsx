import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, RefreshCw, Star, Trash2 } from 'lucide-react';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { FileDropzone } from '../components/ui/FileDropzone.js';
import { Input } from '../components/ui/Input.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function ResumesPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [file, setFile] = useState<File | null>(null);
  const [roleTag, setRoleTag] = useState('AI Engineer');
  const [label, setLabel] = useState('');

  const resumesQuery = useQuery({
    queryKey: ['resumes'],
    queryFn: apiClient.getResumes,
  });

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Select a resume file first');
      const fd = new FormData();
      fd.append('file', file);
      fd.append('roleTag', roleTag);
      if (label.trim()) fd.append('label', label.trim());
      return apiClient.uploadResume(fd);
    },
    onSuccess: (res) => {
      setFile(null);
      setLabel('');
      void queryClient.invalidateQueries({ queryKey: ['resumes'] });
      void queryClient.invalidateQueries({ queryKey: ['facts'] });
      void queryClient.invalidateQueries({ queryKey: ['setupStatus'] });
      pushToast({
        title: `Uploaded ${res.resume.filename}`,
        description: `Extracted ${res.factsExtracted} facts${res.usedFallbackParser ? ' (heuristic fallback — reparse when LLM is running)' : ''}.`,
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Resume upload failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, isDefault }: { id: string; isDefault: boolean }) =>
      apiClient.updateResume(id, { isDefault }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['resumes'] }),
  });

  const reparseMutation = useMutation({
    mutationFn: apiClient.reparseResume,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['resumes'] });
      void queryClient.invalidateQueries({ queryKey: ['facts'] });
      pushToast({
        title: 'Resume reparsed',
        description: `Extracted ${res.factsExtracted} facts.`,
        variant: 'success',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: apiClient.deleteResume,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['resumes'] });
      void queryClient.invalidateQueries({ queryKey: ['facts'] });
    },
  });

  if (resumesQuery.isLoading) return <Skeleton className="h-64" />;
  if (resumesQuery.isError) {
    return (
      <ErrorState
        message={resumesQuery.error.message}
        onRetry={() => void resumesQuery.refetch()}
      />
    );
  }

  const resumes = resumesQuery.data?.resumes ?? [];

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-fg">Resume Vault</h1>

      <Card
        title="Upload Base Resume"
        description="Upload 1–4 role-specific base resumes. jobpilot extracts verified facts and picks the best base resume per job."
      >
        <div className="space-y-4">
          <FileDropzone selectedFile={file} onFileSelected={setFile} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Role Tag"
              value={roleTag}
              onChange={(e) => setRoleTag(e.target.value)}
              placeholder="e.g. AI Engineer, ML Engineer, Backend"
            />
            <Input
              label="Label (optional)"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. AI Systems v3"
            />
          </div>
          <Button
            disabled={!file || !roleTag.trim()}
            loading={uploadMutation.isPending}
            onClick={() => uploadMutation.mutate()}
          >
            Upload & Extract Facts
          </Button>
        </div>
      </Card>

      <Card title="Stored Resumes">
        {resumes.length === 0 ? (
          <EmptyState
            title="No resumes uploaded yet"
            description="Upload a PDF or DOCX resume above to populate your verified facts store."
          />
        ) : (
          <div className="space-y-3">
            {resumes.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border p-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-accent" />
                    <span className="text-sm font-semibold">{r.label}</span>
                    <Badge variant="info">{r.roleTag}</Badge>
                    {r.isDefault && <Badge variant="success">Default</Badge>}
                  </div>
                  <p className="text-xs text-fg-muted">
                    {r.filename} · Skills parsed: {r.parsed?.skills.length ?? 0} · Experiences:{' '}
                    {r.parsed?.experiences.length ?? 0}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {!r.isDefault && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => updateMutation.mutate({ id: r.id, isDefault: true })}
                    >
                      <Star className="h-3.5 w-3.5" />
                      Set Default
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={reparseMutation.isPending}
                    onClick={() => reparseMutation.mutate(r.id)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Reparse
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${r.label}`}
                    onClick={() => deleteMutation.mutate(r.id)}
                  >
                    <Trash2 className="h-4 w-4 text-danger" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
