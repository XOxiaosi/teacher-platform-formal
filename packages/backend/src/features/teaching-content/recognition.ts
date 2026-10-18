import { notFound, permissionDenied, versionConflict } from '@teacher-platform/contracts';
import { fail, requireValue, type ContentRuntime } from './runtime.js';
import { readable } from './access.js';
import { object } from './validation.js';

/** Internal IO port only. Its asset map is never a document payload, DSH tool
 * argument or public JSON mutation field. Retries can add missing pages only. */
export function createRecognitionOperations(runtime: ContentRuntime) {
  async function getRecognition(input: { teacherId: string; id: string }) {
    return runtime.read(async tx => {
      const document = await readable(runtime, tx, input.teacherId, input.id);
      if (document.teacherId !== input.teacherId) fail(permissionDenied('只有资料所有者可以管理识别任务'));
      const row = await tx.teachingContentOriginal.findUnique({ where: { documentId: document.id } });
      if (!row) fail(notFound('资料原件不存在'));
      return row.recognitionCiphertext ? runtime.decrypt<Record<string, unknown>>(row.recognitionCiphertext) : null;
    });
  }
  async function saveRecognition(input: { teacherId: string; id: string; manifest: Record<string, unknown> }) {
    return runtime.read(async () => {
      requireValue(object(input.manifest) && JSON.stringify(input.manifest).length <= 1024 * 1024, '识别清单无效或过大');
      requireValue(Array.isArray(input.manifest.pages) && input.manifest.pages.length <= 500, '识别页清单无效');
      requireValue(Number.isInteger(input.manifest.expectedPageCount) && Number(input.manifest.expectedPageCount) >= 0 && Number(input.manifest.expectedPageCount) <= 500, '原件页数无效');
      const db = await runtime.getClient();
      return db.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "TeachingContentDocument" WHERE "id"=${input.id} AND "teacherId"=${input.teacherId} FOR UPDATE`;
        const document = await readable(runtime, tx, input.teacherId, input.id);
        if (document.teacherId !== input.teacherId) fail(permissionDenied('只有资料所有者可以管理识别任务'));
        const row = await tx.teachingContentOriginal.findUnique({ where: { documentId: document.id } });
        if (!row) fail(notFound('资料原件不存在'));
        const previous = row.recognitionCiphertext ? runtime.decrypt<Record<string, unknown>>(row.recognitionCiphertext) : null;
        if (previous && previous.expectedPageCount !== input.manifest.expectedPageCount) fail(versionConflict());
        const pages = new Map<number, { assetId: string; pageNumber: number }>();
        for (const page of (previous?.pages ?? []) as Array<{ assetId: string; pageNumber: number }>) pages.set(page.pageNumber, page);
        for (const page of input.manifest.pages as unknown[]) {
          requireValue(object(page) && typeof page.assetId === 'string' && Number.isInteger(page.pageNumber) && Number(page.pageNumber) > 0, '识别页资产无效');
          if (!await tx.mediaAsset.findFirst({ where: { id: page.assetId, teacherId: input.teacherId, orphanStatus: { not: 'redacted' } }, select: { id: true } })) fail(notFound('识别资产不存在或不属于当前老师'));
          const existing = pages.get(Number(page.pageNumber));
          if (existing && existing.assetId !== page.assetId) fail(versionConflict());
          pages.set(Number(page.pageNumber), { assetId: page.assetId, pageNumber: Number(page.pageNumber) });
        }
        const merged = { ...previous, ...input.manifest, pages: [...pages.values()].sort((a, b) => a.pageNumber - b.pageNumber) };
        for (const page of merged.pages) if (!await tx.mediaAsset.findFirst({ where: { id: page.assetId, teacherId: input.teacherId, orphanStatus: { not: 'redacted' } }, select: { id: true } })) fail(notFound('已登记识别资产不再可用'));
        await tx.teachingContentOriginal.update({ where: { documentId: document.id }, data: { recognitionCiphertext: runtime.encrypt(merged) } });
        return merged as Record<string, unknown>;
      });
    });
  }
  return { getRecognition, saveRecognition };
}
