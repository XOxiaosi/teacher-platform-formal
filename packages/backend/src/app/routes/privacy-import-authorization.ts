export class RestoreAuthorizationError extends Error {
  constructor() { super('此加密数据包尚未获得当前账号的恢复授权。'); }
}
/** A raw bundle digest must be approved by the server, including same-owner
 * imports: a ZIP's teacherId is unsigned and cannot authorize decryption. */
export function assertStoredRestoreAuthorization(sourceTeacherId: string, targetTeacherId: string, bundleDigest: string, raw = process.env.TEACHER_RESTORE_BINDINGS_JSON) {
  const deny = (): never => { throw new RestoreAuthorizationError(); };
  if (!raw) return deny();
  let config: unknown; try { config = JSON.parse(raw); } catch { return deny(); }
  const exact = (v: unknown, fields: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
  if (!exact(config, ['version', 'bindings']) || config.version !== 'teacher-restore/1' || !Array.isArray(config.bindings)) return deny();
  const owner = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f]/u.test(v);
  for (const binding of config.bindings) {
    if (!exact(binding, ['sourceTeacherId', 'targetTeacherId', 'bundleDigest', 'active']) || !owner(binding.sourceTeacherId) || !owner(binding.targetTeacherId) || typeof binding.bundleDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(binding.bundleDigest) || typeof binding.active !== 'boolean') return deny();
  }
  if (!config.bindings.some((binding: unknown) => {
    const value = binding as Record<string, unknown>;
    return value.active === true && value.sourceTeacherId === sourceTeacherId && value.targetTeacherId === targetTeacherId && value.bundleDigest === bundleDigest;
  })) return deny();
}
