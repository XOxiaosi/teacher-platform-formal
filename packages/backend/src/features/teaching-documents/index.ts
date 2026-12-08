export { parseTeachingDocument } from './parse.js';
export { exportTeachingDocument } from './export.js';
export { exportTeachingPresentation } from './export-pptx.js';
export { prepareDocumentRecognition, collectDocumentRecognition } from './recognition.js';
export type { DocumentRecognitionMediaPort, DocumentRecognitionPage, PreparedDocumentRecognition, CollectedDocumentRecognition } from './recognition.js';
export { DOCUMENT_LIMITS, TeachingDocumentError } from './types.js';
export type {
  ParsedTeachingDocument, TeachingDocumentFormat, TeachingDocumentSection,
  TeachingDocumentParseOptions, TeachingDocumentExportInput, TeachingDocumentExportFormat,
  ExportedTeachingDocument,
} from './types.js';
