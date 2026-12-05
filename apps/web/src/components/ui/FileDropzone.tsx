import { useRef, useState } from 'react';
import { UploadCloud } from 'lucide-react';

export function FileDropzone({
  accept = '.pdf,.docx',
  onFileSelected,
  label = 'Drop PDF or DOCX resume here, or click to browse',
  selectedFile,
}: {
  accept?: string;
  onFileSelected: (file: File) => void;
  label?: string;
  selectedFile?: File | null;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer.files[0];
        if (f) onFileSelected(f);
      }}
      className={`flex cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed p-6 text-center transition-colors ${
        dragging
          ? 'border-accent bg-accent/10'
          : 'border-border bg-surface-muted/40 hover:border-accent/60'
      }`}
    >
      <UploadCloud className="mb-2 h-7 w-7 text-accent" />
      <p className="text-sm font-medium text-fg">{selectedFile ? selectedFile.name : label}</p>
      <p className="mt-1 text-xs text-fg-muted">
        {selectedFile
          ? `${(selectedFile.size / 1024).toFixed(1)} KB`
          : 'Max 10 MB · Text-based PDF or DOCX'}
      </p>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFileSelected(f);
        }}
      />
    </div>
  );
}
