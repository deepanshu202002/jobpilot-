import { useState } from 'react';
import { Download, ExternalLink, FileText, RefreshCw } from 'lucide-react';
import { Badge } from './Badge.js';
import { Button } from './Button.js';

function fileUrlFromPath(fullPath: string | null | undefined): string | null {
  if (!fullPath) return null;
  const parts = fullPath.split(/[\\/]/);
  const name = parts[parts.length - 1];
  if (!name) return null;
  return `/api/outputs/pdfs/${encodeURIComponent(name)}`;
}

export function PdfPreview({
  title,
  filePath,
  documentId,
  docKind = 'resume',
  status,
  validationStatus,
  errorMessage,
  violations,
  isStale,
  onRegenerate,
}: {
  title: string;
  filePath: string | null | undefined;
  documentId?: string;
  docKind?: 'resume' | 'cover_letter';
  status?: 'generating' | 'ready' | 'failed';
  validationStatus?: 'passed' | 'failed';
  errorMessage?: string | null;
  violations?: string[];
  isStale?: boolean;
  onRegenerate?: () => void;
}) {
  const [viewMode, setViewMode] = useState<'html' | 'pdf'>('html');

  const pdfUrl = documentId
    ? `/api/documents/${encodeURIComponent(documentId)}/preview?doc=${docKind}`
    : fileUrlFromPath(filePath);
  const htmlUrl = documentId
    ? `/api/documents/${encodeURIComponent(documentId)}/preview?doc=${docKind}&format=html`
    : null;
  const downloadUrl = documentId
    ? `/api/documents/${encodeURIComponent(documentId)}/download?doc=${docKind}`
    : fileUrlFromPath(filePath);

  if (status === 'generating') {
    return (
      <div className="rounded-sm border border-border bg-surface-muted/30 p-4 text-xs text-fg-muted">
        Generating {title}...
      </div>
    );
  }

  if (validationStatus === 'failed' || status === 'failed') {
    return (
      <div className="space-y-2 rounded-sm border border-danger/40 bg-danger/10 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-danger">{title}: Generation / Grounding Failed</span>
          {onRegenerate && (
            <Button type="button" size="sm" variant="secondary" onClick={onRegenerate}>
              <RefreshCw className="h-3 w-3" />
              Regenerate
            </Button>
          )}
        </div>
        {errorMessage && <p className="text-danger">{errorMessage}</p>}
        {violations && violations.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4 text-danger">
            {violations.slice(0, 4).map((v, i) => (
              <li key={i}>{v}</li>
            ))}
          </ul>
        )}
        {htmlUrl && (
          <iframe
            title={`${title} HTML`}
            src={htmlUrl}
            className="h-72 w-full rounded-sm border border-border bg-white"
          />
        )}
      </div>
    );
  }

  if (!pdfUrl && !htmlUrl) {
    return (
      <div className="rounded-sm border border-dashed border-border p-4 text-xs text-fg-muted">
        {title}: PDF not rendered yet (HTML/JSON content is saved).
      </div>
    );
  }

  const activeSrc = viewMode === 'html' && htmlUrl ? htmlUrl : pdfUrl!;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-fg">{title}</span>
          {isStale && <Badge variant="warning">Stale</Badge>}
        </div>
        <div className="flex items-center gap-2">
          {htmlUrl && filePath && (
            <button
              type="button"
              onClick={() => setViewMode((m) => (m === 'html' ? 'pdf' : 'html'))}
              className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg"
            >
              <FileText className="h-3 w-3" />
              {viewMode === 'html' ? 'PDF View' : 'HTML View'}
            </button>
          )}
          <a
            href={activeSrc}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open
          </a>
          {downloadUrl && filePath && (
            <a
              href={downloadUrl}
              download
              className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
            >
              <Download className="h-3.5 w-3.5" />
              Download PDF
            </a>
          )}
        </div>
      </div>
      <iframe
        title={title}
        src={activeSrc}
        className="h-96 w-full rounded-sm border border-border bg-white"
      />
    </div>
  );
}
