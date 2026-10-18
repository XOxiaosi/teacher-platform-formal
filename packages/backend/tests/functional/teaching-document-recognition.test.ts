import { describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { ok, err, notFound, validationError } from '@teacher-platform/contracts';
import { collectDocumentRecognition, prepareDocumentRecognition, type DocumentRecognitionMediaPort } from '../../src/features/teaching-documents/index.js';

async function blankPdf(count: number): Promise<Buffer> {
  const doc = new PDFDocument({ autoFirstPage: false });
  const chunks: Buffer[] = [];
  const complete = new Promise<Buffer>(resolve => { doc.on('data', chunk => chunks.push(chunk)); doc.on('end', () => resolve(Buffer.concat(chunks))); });
  for (let page = 0; page < count; page++) doc.addPage();
  doc.end();
  return complete;
}

function mediaFixture() {
  const rows = new Map<string, { owner: string; status: string; text: string | null }>();
  const requestAssets = new Map<string, string>();
  const uploadStream = vi.fn<DocumentRecognitionMediaPort['uploadStream']>(async input => {
    const chunks: Buffer[] = [];
    for await (const part of input.content) chunks.push(Buffer.from(part));
    expect((await sharp(Buffer.concat(chunks)).metadata()).format).toBe('png');
    const request = `${input.teacherId}:${input.clientRequestId}`;
    let id = requestAssets.get(request);
    if (!id) { id = `asset-${rows.size + 1}`; requestAssets.set(request, id); rows.set(id, { owner: input.teacherId, status: 'none', text: null }); }
    return ok({ id });
  });
  const getOcr = vi.fn<DocumentRecognitionMediaPort['getOcr']>(async (teacherId, assetId) => {
    const row = rows.get(assetId);
    if (!row || teacherId !== row.owner) return err(notFound('媒体资产不存在'));
    return ok({ assetId, ocrStatus: row.status, ocrText: row.text, ocrConfidence: null, ocrLayoutBlocks: null, job: null });
  });
  const submitOcr = vi.fn<DocumentRecognitionMediaPort['submitOcr']>(async (teacherId, assetId, channel) => {
    expect(channel).toBe('teaching_document');
    const row = rows.get(assetId);
    if (!row || teacherId !== row.owner) return err(notFound('媒体资产不存在'));
    if (row.status === 'pending' || row.status === 'completed') return err(validationError('状态不可提交'));
    row.status = 'pending';
    return ok({ assetId, jobId: `job-${assetId}`, ocrStatus: 'pending' });
  });
  return { rows, media: { uploadStream, getOcr, submitOcr } };
}

describe('document recognition bridge through existing media/OCR services', () => {
  it('queues actual page images, keeps tenant and request idempotency, and reads all completed pages', async () => {
    const { media, rows } = mediaFixture();
    const input = await blankPdf(2);
    const options = { teacherId: 'teacher-a', requestId: 'recognize-1', media };
    const queued = await prepareDocumentRecognition(input, '合成扫描件.pdf', options);
    expect(queued).toMatchObject({ status: 'queued', expectedPageCount: 2, baseSections: [] });
    expect(queued.pages).toEqual([{ assetId: 'asset-1', pageNumber: 1 }, { assetId: 'asset-2', pageNumber: 2 }]);
    expect(media.submitOcr).toHaveBeenCalledTimes(2);
    const pending = await collectDocumentRecognition(queued.pages, { teacherId: options.teacherId, media, expectedPageCount: 2 });
    expect(pending).toMatchObject({ status: 'pending', text: '' });
    await prepareDocumentRecognition(input, '合成扫描件.pdf', options);
    expect(media.submitOcr).toHaveBeenCalledTimes(2);
    rows.get('asset-1')!.status = 'completed'; rows.get('asset-1')!.text = '第1题：A';
    rows.get('asset-2')!.status = 'completed'; rows.get('asset-2')!.text = '第2题：B';
    const done = await collectDocumentRecognition(queued.pages, { teacherId: options.teacherId, media, expectedPageCount: 2 });
    expect(done.status).toBe('parsed');
    expect(done.text).toContain('第1题：A');
    expect(done.text).toContain('第2题：B');
    expect(done.sections.map(section => section.location)).toEqual(['page:1', 'page:2']);
    await prepareDocumentRecognition(input, '合成扫描件.pdf', options);
    expect(media.submitOcr).toHaveBeenCalledTimes(2);
  });

  it('rejects more than five pages before uploading or reserving any OCR', async () => {
    const { media } = mediaFixture();
    await expect(prepareDocumentRecognition(await blankPdf(6), '六页.pdf', { teacherId: 'teacher-a', requestId: 'large', media })).rejects.toThrow('本次未提交OCR');
    expect(media.uploadStream).not.toHaveBeenCalled();
    expect(media.submitOcr).not.toHaveBeenCalled();
  });

  it('does not turn failed or unauthorized page reads into complete recognition', async () => {
    const { media, rows } = mediaFixture();
    const queued = await prepareDocumentRecognition(await blankPdf(2), '扫描.pdf', { teacherId: 'teacher-a', requestId: 'recognize-2', media });
    rows.get('asset-1')!.status = 'completed'; rows.get('asset-1')!.text = '已识别的第一页';
    rows.get('asset-2')!.status = 'failed';
    const failed = await collectDocumentRecognition(queued.pages, { teacherId: 'teacher-a', media, expectedPageCount: 2 });
    expect(failed).toMatchObject({ status: 'failed' });
    expect(failed.text).toContain('已识别的第一页');
    const other = await collectDocumentRecognition(queued.pages, { teacherId: 'teacher-b', media, expectedPageCount: 2 });
    expect(other).toMatchObject({ status: 'failed', text: '', sections: [] });
    expect(other.warnings.join('')).toContain('无访问权限');
  });

  it('keeps the page manifest and incomplete whole-document state when submission fails', async () => {
    const { media } = mediaFixture();
    media.submitOcr.mockResolvedValue(err(validationError('额度服务不可用')));
    const queued = await prepareDocumentRecognition(await blankPdf(2), '扫描.pdf', { teacherId: 'teacher-a', requestId: 'recognize-3', media });
    expect(queued.status).toBe('partial');
    expect(queued.pages).toHaveLength(1);
    expect(media.uploadStream).toHaveBeenCalledTimes(1);
    const collected = await collectDocumentRecognition(queued.pages, { teacherId: 'teacher-a', media, expectedPageCount: 2 });
    expect(collected.status).toBe('failed');
    expect(collected.warnings.join('')).toContain('尚未完整登记');
  });

  it('recognizes a single image and never accepts client-invented page shapes', async () => {
    const { media } = mediaFixture();
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const result = await prepareDocumentRecognition(png, '答题卡.png', { teacherId: 'teacher-a', requestId: 'image-1', media });
    expect(result).toMatchObject({ status: 'queued', expectedPageCount: 1 });
    await expect(collectDocumentRecognition([{ assetId: 'asset-1', pageNumber: 99 }], { teacherId: 'teacher-a', media })).rejects.toThrow('分页记录');
    await expect(collectDocumentRecognition([{ assetId: 'asset-1', pageNumber: 1 }, { assetId: 'asset-2', pageNumber: 1 }], { teacherId: 'teacher-a', media })).rejects.toThrow('分页记录');
  });
});
