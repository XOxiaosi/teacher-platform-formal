import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { createTeachingContentService } from '../../features/teaching-content/index.js';
import { createClientProvider } from '../../shared/database-pool/index.js';
import type { MediaAssetService } from '../../features/media/index.js';
import { createTeachingContentRouter } from '../routes/teaching-content.routes.js';
import { createTeachingDocumentIoRouter } from '../routes/teaching-document-io.routes.js';
import { createTeachingDocumentRecognitionRouter } from '../routes/teaching-document-recognition.routes.js';
import { createTeachingContentAccess } from './teaching-content-access.js';
import type { CoreRouterOptions } from './types.js';

/** Core routing mounts this result; service construction belongs to composition. */
export function createTeachingContentRoutes(prisma: PrismaClient, options: CoreRouterOptions | undefined, media: MediaAssetService) {
  const content = createTeachingContentService({ getClient: createClientProvider(prisma).getClient, ...createTeachingContentAccess(prisma, options) });
  return Router().use(createTeachingContentRouter(content), createTeachingDocumentIoRouter(content), createTeachingDocumentRecognitionRouter(content, media));
}
