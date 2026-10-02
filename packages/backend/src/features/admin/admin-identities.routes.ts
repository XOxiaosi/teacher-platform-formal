import { Router, type RequestHandler, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { validationError, type CommonError } from '@teacher-platform/contracts';
import type { AdminRequest } from '../../shared/http-admin-auth/index.js';
import { isAdminRole, type AdminRole } from './admin-auth-service.js';
import { createAdminIdentityService } from './admin-identity-service.js';

function statusFromAdminError(error: CommonError): number {
  if (error.code === 'PERMISSION_DENIED') return 401;
  if (error.code === 'VALIDATION_ERROR') return 400;
  if (error.code === 'NOT_FOUND') return 404;
  if (error.code === 'ALREADY_CONSUMED' || error.code === 'VERSION_CONFLICT') return 409;
  return 500;
}

function sendAdminError(res: Response, error: CommonError): void {
  res.status(statusFromAdminError(error)).json({ ok: false, error });
}

function stringField(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function hasOnlyKeys(body: unknown, allowed: readonly string[]): boolean {
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    && Object.keys(body).every(key => allowed.includes(key));
}

export function createAdminIdentitiesRouter(prisma: PrismaClient, requireOwner: RequestHandler) {
  const router = Router();
  const service = createAdminIdentityService(prisma);

  router.get('/identities', requireOwner, async (_req, res) => {
    const result = await service.listIdentities();
    if (!result.ok) { sendAdminError(res, result.error); return; }
    res.status(200).json({ ok: true, data: result.value });
  });

  router.get('/identities/invitations', requireOwner, async (_req, res) => {
    const result = await service.listInvitations();
    if (!result.ok) { sendAdminError(res, result.error); return; }
    res.status(200).json({ ok: true, data: result.value });
  });

  router.post('/identities/invitations', requireOwner, async (req: AdminRequest, res) => {
    const actor = req.admin?.email;
    const email = stringField(req.body, 'email');
    const role = stringField(req.body, 'role');
    const rawHours = (req.body as Record<string, unknown> | null | undefined)?.expiresInHours;
    const expiresInHours = rawHours === undefined ? undefined : rawHours;
    if (!actor || !hasOnlyKeys(req.body, ['confirm', 'email', 'role', 'expiresInHours']) || req.body.confirm !== true
      || !email || !role || !isAdminRole(role)
      || (expiresInHours !== undefined && typeof expiresInHours !== 'number')) {
      sendAdminError(res, validationError('请核对邮箱、角色和有效期，并明确确认创建邀请', 'body'));
      return;
    }
    const result = await service.createInvitation({
      email,
      role: role as AdminRole,
      ...(typeof expiresInHours === 'number' ? { expiresInHours } : {}),
      actorEmail: actor,
      ip: req.ip,
    });
    if (!result.ok) { sendAdminError(res, result.error); return; }
    res.status(201).json({ ok: true, data: result.value });
  });

  router.post('/identities/invitations/:id/revoke', requireOwner, async (req: AdminRequest, res) => {
    const actor = req.admin?.email;
    const expectedUpdatedAt = stringField(req.body, 'expectedUpdatedAt');
    if (!actor || !hasOnlyKeys(req.body, ['confirm', 'expectedUpdatedAt']) || req.body.confirm !== true || !expectedUpdatedAt) {
      sendAdminError(res, validationError('请提供邀请版本并明确确认撤销', 'body'));
      return;
    }
    const result = await service.revokeInvitation({ id: String(req.params.id), expectedUpdatedAt, actorEmail: actor, ip: req.ip });
    if (!result.ok) { sendAdminError(res, result.error); return; }
    res.status(200).json({ ok: true, data: result.value });
  });

  router.patch('/identities/:id', requireOwner, async (req: AdminRequest, res) => {
    const actor = req.admin?.email;
    const expectedUpdatedAt = stringField(req.body, 'expectedUpdatedAt');
    const role = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).role : undefined;
    const status = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).status : undefined;
    if (!actor || !hasOnlyKeys(req.body, ['confirm', 'expectedUpdatedAt', 'role', 'status']) || req.body.confirm !== true
      || !expectedUpdatedAt || (role !== undefined && (typeof role !== 'string' || !isAdminRole(role)))
      || (status !== undefined && status !== 'active' && status !== 'disabled') || (role === undefined && status === undefined)) {
      sendAdminError(res, validationError('请核对角色或状态，并明确确认身份变更', 'body'));
      return;
    }
    const result = await service.updateIdentity({
      id: String(req.params.id),
      expectedUpdatedAt,
      ...(typeof role === 'string' ? { role: role as AdminRole } : {}),
      ...(status === 'active' || status === 'disabled' ? { status } : {}),
      actorEmail: actor,
      ip: req.ip,
    });
    if (!result.ok) { sendAdminError(res, result.error); return; }
    res.status(200).json({ ok: true, data: result.value });
  });

  return router;
}
