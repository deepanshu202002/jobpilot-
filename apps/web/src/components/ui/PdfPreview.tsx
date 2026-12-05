import { Download } from 'lucide-react';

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
}: {
  title: string;
  filePath: string | null | undefined;
}) {
  const url = fileUrlFromPath(filePath);
  if (!url) {
    return (
      <div className="rounded-sm border border-dashed border-border p-4 text-xs text-fg-muted">
        {title}: PDF not rendered yet (HTML/JSON content is saved).
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-fg">{title}</span>
        <a
          href={url}
          download
          className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
        >
          <Download className="h-3.5 w-3.5" />
          Download PDF
        </a>
      </div>
      <iframe
        title={title}
        src={url}
        className="h-96 w-full rounded-sm border border-border bg-white"
      />
    </div>
  );
}
