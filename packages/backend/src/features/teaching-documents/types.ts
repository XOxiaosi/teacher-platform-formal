/** Local document I/O shared by the workbench and DSH; never stores original bytes. */
export type TeachingDocumentFormat = 'pdf' | 'docx' | 'pptx' | 'text' | 'image';

export interface TeachingDocumentSection {
  /** Stable physical page/slide or logical paragraph/table number; never an invented PDF page. */
  location: string;
  label: string;
  text: string;
}

export interface ParsedTeachingDocument {
  format: TeachingDocumentFormat;
  status: 'parsed' | 'partial' | 'needs_ocr';
  text: string;
  sections: TeachingDocumentSection[];
  warnings: string[];
  source: { filename: string; mimeType: string; bytes: number };
  pageCount?: number;
  truncated: boolean;
}

export interface TeachingDocumentParseOptions {
  maxCharacters?: number;
  /** Explicit caller-owned OCR seam; caller must enforce tenant, confirmation and usage budget. */
  ocrPage?: (input: { content: Buffer; mimeType: 'image/png' | 'image/jpeg'; pageNumber: number }) => Promise<{ text: string }>;
}

export interface TeachingDocumentExportInput { title: string; markdown: string }
export type TeachingDocumentExportFormat = 'md' | 'docx' | 'pdf';
export interface ExportedTeachingDocument {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  warnings: string[];
}

export class TeachingDocumentError extends Error {
  constructor(readonly code: 'invalid_file' | 'unsupported_format' | 'limit_exceeded' | 'export_failed', message: string) {
    super(message);
    this.name = 'TeachingDocumentError';
  }
}

export const DOCUMENT_LIMITS = Object.freeze({
  maxFileBytes: 25 * 1024 * 1024,
  maxArchiveBytes: 80 * 1024 * 1024,
  maxArchiveEntryBytes: 12 * 1024 * 1024,
  maxArchiveEntries: 2000,
  maxCharacters: 250_000,
  maxPages: 100,
  maxImagePixels: 32_000_000,
});
