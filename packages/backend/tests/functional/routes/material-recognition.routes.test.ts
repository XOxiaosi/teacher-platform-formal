import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthService } from '../../../src/features/auth/index.js';
import type { CaptureService } from '../../../src/features/capture/types.js';
import type { MediaAssetService } from '../../../src/features/media/types.js';
import { createMaterialsRouter } from '../../../src/app/routes/materials.routes.js';

let mediaType: 'image' | 'audio';
const media = {
  getOwned: vi.fn(async (_teacherId: string, assetId: string) => ({
    ok: true as const,
    value: { id: assetId, mediaType, originalRetentionStatus: 'available' as const, originalPath: 'must-not-leak' },
  })),
  getOcr: vi.fn(async (_teacherId: string, assetId: string) => ({
    ok: true as const,
    value: {
      assetId, ocrStatus: 'completed', ocrText: '核对后再使用', ocrConfidence: 0.92,
      ocrLayoutBlocks: [{ text: '核对后再使用', bbox: null }],
      job: { jobId: 'job-private', status: 'failed', error: 'internal-provider-detail' },
    },
  })),
  submitOcr: vi.fn(async (teacherId: string, assetId: string, _channel?: string) => ({
    ok: true as const, value: { jobId: 'job-1', assetId, ocrStatus: 'pending', teacherId },
  })),
};
const auth = {
  validateToken: vi.fn(async (token: string) => token === 'valid-session'
    ? { ok: true as const, value: { teacherId: 'teacher-owner' } }
    : { ok: false as const, error: { code: 'PERMISSION_DENIED' as const, message: '会话无效' } }),
} as unknown as AuthService;
const app = express();
app.use(createMaterialsRouter(media as unknown as MediaAssetService, {} as CaptureService, auth));

beforeEach(() => {
  mediaType = 'image';
  vi.clearAllMocks();
});

describe('formal material recognition routes', () => {
  it('requires the session cookie and ignores a spoofed teacher header', async () => {
    await request(app).get('/materials/asset-1/recognition').set('x-teacher-id', 'teacher-owner').expect(401);
    await request(app).post('/materials/asset-1/recognition').set('x-teacher-id', 'teacher-owner').expect(401);
    expect(media.getOwned).not.toHaveBeenCalled();
    expect(media.submitOcr).not.toHaveBeenCalled();
  });

  it('returns only the owner-scoped image status and safe OCR fields', async () => {
    const response = await request(app).get('/materials/asset-1/recognition')
      .set('Cookie', 'sessionToken=valid-session').set('x-teacher-id', 'another-teacher').expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(media.getOwned).toHaveBeenCalledWith('teacher-owner', 'asset-1');
    expect(media.getOcr).toHaveBeenCalledWith('teacher-owner', 'asset-1');
    expect(response.body.data).toEqual({
      assetId: 'asset-1', mediaType: 'image', originalRetentionStatus: 'available',
      ocrStatus: 'completed', ocrText: '核对后再使用', ocrConfidence: 0.92,
    });
    expect(JSON.stringify(response.body)).not.toContain('must-not-leak');
    expect(JSON.stringify(response.body)).not.toContain('internal-provider-detail');
    expect(JSON.stringify(response.body)).not.toContain('job-private');
  });

  it('submits only through the authenticated media service and returns 202', async () => {
    const response = await request(app).post('/materials/asset-1/recognition')
      .set('Cookie', 'sessionToken=valid-session').set('x-teacher-id', 'another-teacher').expect(202);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(media.submitOcr).toHaveBeenCalledWith('teacher-owner', 'asset-1', 'web');
    expect(response.body.data).toMatchObject({ assetId: 'asset-1', ocrStatus: 'pending' });
  });

  it('does not expose an OCR read path for audio assets', async () => {
    mediaType = 'audio';
    const response = await request(app).get('/materials/audio-1/recognition')
      .set('Cookie', 'sessionToken=valid-session').expect(400);
    expect(response.body.ok).toBe(false);
    expect(media.getOcr).not.toHaveBeenCalled();
  });
});