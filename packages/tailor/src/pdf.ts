import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { inspectPdfBuffer } from '@jobpilot/rag';

export interface RenderedPdfMeta {
  outputPath: string;
  sizeBytes: number;
  pageCount: number;
  extractedTextLength: number;
  generationMs: number;
}

export async function renderPdfFromHtmlWithMeta(
  html: string,
  outputPath: string,
): Promise<RenderedPdfMeta> {
  const started = Date.now();
  const dir = path.dirname(outputPath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${outputPath}.${process.pid}.${Date.now()}.tmp`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.pdf({
      path: tmpPath,
      format: 'A4',
      printBackground: true,
      margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' },
    });
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  } finally {
    await browser.close();
  }

  const stat = fs.existsSync(tmpPath) ? fs.statSync(tmpPath) : null;
  if (!stat || stat.size < 100) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw new Error('Playwright generated an empty PDF file.');
  }

  const buf = fs.readFileSync(tmpPath);
  const header = buf.subarray(0, 5).toString('latin1');
  if (header !== '%PDF-') {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw new Error(`Generated output is not a valid PDF header ("${header}").`);
  }

  const inspected = await inspectPdfBuffer(buf);
  if (inspected.pageCount < 1) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw new Error('Generated PDF contains 0 pages.');
  }

  fs.renameSync(tmpPath, outputPath);
  return {
    outputPath,
    sizeBytes: stat.size,
    pageCount: inspected.pageCount,
    extractedTextLength: inspected.text.length,
    generationMs: Date.now() - started,
  };
}

export async function renderPdfFromHtml(html: string, outputPath: string): Promise<string> {
  const meta = await renderPdfFromHtmlWithMeta(html, outputPath);
  return meta.outputPath;
}

export function formatAtsFilename(
  candidateName: string | null | undefined,
  roleTitle: string | null | undefined,
  kind: 'resume' | 'cover_letter',
): string {
  const cleanPart = (val: string | null | undefined, fallback: string) =>
    (val || fallback)
      .trim()
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || fallback;
  const namePart = cleanPart(candidateName, 'Candidate');
  const rolePart = cleanPart(roleTitle, 'Application');
  const suffix = kind === 'cover_letter' ? 'Cover_Letter' : 'Resume';
  return `${namePart}_${rolePart}_${suffix}.pdf`;
}

export function resolveSafePdfPath(
  storedPath: string | null | undefined,
  pdfsDir: string,
): string | null {
  if (!storedPath) return null;
  const resolvedBase = path.resolve(pdfsDir);
  const directResolved = path.resolve(storedPath);
  if (directResolved.startsWith(resolvedBase + path.sep) && fs.existsSync(directResolved)) {
    return directResolved;
  }
  const baseName = path.basename(storedPath);
  if (!baseName || baseName === '.' || baseName === '..') return null;
  const fallback = path.resolve(resolvedBase, baseName);
  if (fallback.startsWith(resolvedBase + path.sep) && fs.existsSync(fallback)) {
    return fallback;
  }
  return null;
}

export async function verifyPdfAttachment(
  storedPath: string | null | undefined,
  pdfsDir: string,
): Promise<{
  ok: boolean;
  resolvedPath: string | null;
  sizeBytes: number;
  pageCount: number;
  error?: string;
}> {
  const resolvedPath = resolveSafePdfPath(storedPath, pdfsDir);
  if (!resolvedPath) {
    return {
      ok: false,
      resolvedPath: null,
      sizeBytes: 0,
      pageCount: 0,
      error: 'Attachment PDF file not found on disk.',
    };
  }
  try {
    const stat = fs.statSync(resolvedPath);
    if (stat.size < 100) {
      return {
        ok: false,
        resolvedPath,
        sizeBytes: stat.size,
        pageCount: 0,
        error: 'Attachment PDF file is empty or corrupted.',
      };
    }
    const buf = fs.readFileSync(resolvedPath);
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return {
        ok: false,
        resolvedPath,
        sizeBytes: stat.size,
        pageCount: 0,
        error: 'Attachment does not have a valid %PDF- header.',
      };
    }
    const inspected = await inspectPdfBuffer(buf);
    if (inspected.pageCount < 1) {
      return {
        ok: false,
        resolvedPath,
        sizeBytes: stat.size,
        pageCount: 0,
        error: 'Attachment PDF has 0 pages.',
      };
    }
    return {
      ok: true,
      resolvedPath,
      sizeBytes: stat.size,
      pageCount: inspected.pageCount,
    };
  } catch (err) {
    return {
      ok: false,
      resolvedPath,
      sizeBytes: 0,
      pageCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
