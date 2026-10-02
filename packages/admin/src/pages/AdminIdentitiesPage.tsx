import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createAdminInvitation, listAdminIdentities, listAdminInvitations, revokeAdminInvitation, updateAdminIdentity, type AdminIdentity, type AdminInvitation } from '../api/adminIdentities';
import type { AdminRole } from '../api/adminAuth';
import { useAdminAuth } from '../app/admin-auth-context';

type ManagedRole = Exclude<AdminRole, 'bootstrap'>;

export function AdminIdentitiesPage() {
  const { email: signedInEmail, logout } = useAdminAuth();
  const [identities, setIdentities] = useState<AdminIdentity[]>([]);
  const [invitations, setInvitations] = useState<AdminInvitation[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<ManagedRole>('operations_admin');
  const [hours, setHours] = useState('24');
  const [confirmed, setConfirmed] = useState(false);
  const [createdLink, setCreatedLink] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refresh = useCallback(async () => {
    const [accounts, invites] = await Promise.all([listAdminIdentities(), listAdminInvitations()]);
    setIdentities(accounts.items); setInvitations(invites.items);
  }, []);

  useEffect(() => { void refresh().catch(failure => setError(messageOf(failure))); }, [refresh]);

  async function createInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || pending) return;
    setPending(true); setError(''); setNotice(''); setCreatedLink('');
    try {
      const result = await createAdminInvitation({ email: email.trim(), role, expiresInHours: Number(hours) });
      const link = `${window.location.origin}${window.location.pathname}#invite=${encodeURIComponent(result.token)}`;
      setCreatedLink(link); setNotice('邀请已创建。请通过已获准的安全渠道把此链接交给受邀人；令牌只在本次响应中显示。');
      setEmail(''); setConfirmed(false); await refresh();
    } catch (failure) { setError(messageOf(failure)); }
    finally { setPending(false); }
  }

  async function changeIdentity(item: AdminIdentity, nextRole: ManagedRole | null, nextStatus: 'active' | 'disabled') {
    setPending(true); setError(''); setNotice('');
    try {
      const result = await updateAdminIdentity(item.id, item.updatedAtTs, {
        ...(nextRole !== item.role && nextRole ? { role: nextRole } : {}),
        ...(nextStatus !== item.status ? { status: nextStatus } : {}),
      });
      if (result.email === signedInEmail) {
        await logout();
        return;
      }
      setNotice(`${result.email} 的身份已更新。旧管理会话已失效，需要重新登录。`); await refresh();
    } catch (failure) { setError(messageOf(failure)); }
    finally { setPending(false); }
  }

  async function revoke(invitation: AdminInvitation) {
    if (!window.confirm(`确认撤销发给 ${invitation.email} 的邀请？`)) return;
    setPending(true); setError(''); setNotice('');
    try { await revokeAdminInvitation(invitation.id, invitation.updatedAtTs); setNotice('邀请已撤销。'); await refresh(); }
    catch (failure) { setError(messageOf(failure)); }
    finally { setPending(false); }
  }

  return <section className="admin-page" aria-label="管理员身份管理">
    <header className="admin-page-header"><div><p className="eyebrow">访问控制</p><h2>管理员身份</h2><p>平台负责人管理角色和邀请。角色或状态变化会撤销该账号的现有管理会话并写入审计。</p></div></header>
    {error && <p role="alert" className="admin-error">{error}</p>}{notice && <p role="status">{notice}</p>}
    <section className="page-card" aria-label="现有管理员"><h3>现有管理员</h3>
      {identities.length === 0 ? <p>当前没有已建立的管理员账号。</p> : <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>邮箱</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>
        {identities.map(item => <IdentityRow key={item.id} item={item} disabled={pending} onSave={changeIdentity} />)}
      </tbody></table></div>}
    </section>
    <section className="page-card" aria-label="创建管理员邀请"><h3>创建一次性邀请</h3><p>邀请令牌只在创建时显示一次，有效期最长 7 天。若需发送邀请，请复制生成的链接并通过已获准的安全渠道交付。</p>
      <form className="admin-form" onSubmit={event => void createInvitation(event)}>
        <label>受邀邮箱<input type="email" autoComplete="off" value={email} onChange={event => { setEmail(event.target.value); setConfirmed(false); }} required /></label>
        <label>角色<select value={role} onChange={event => { setRole(event.target.value as ManagedRole); setConfirmed(false); }}><option value="operations_admin">运营管理员</option><option value="platform_owner">平台负责人</option></select></label>
        <label>有效小时数（1–168）<input type="number" min="1" max="168" step="1" value={hours} onChange={event => { setHours(event.target.value); setConfirmed(false); }} required /></label>
        <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我已核对受邀邮箱、角色和有效期，确认创建</label>
        <button className="primary-action" type="submit" disabled={!confirmed || pending}>{pending ? '正在保存…' : '创建管理员邀请'}</button>
      </form>
      {createdLink && <label>一次性邀请链接<input readOnly value={createdLink} onFocus={event => event.currentTarget.select()} /></label>}
    </section>
    <section className="page-card" aria-label="管理员邀请列表"><h3>邀请记录</h3>
      {invitations.length === 0 ? <p>暂无管理员邀请。</p> : <ul className="admin-identity-list">{invitations.map(invite => <li key={invite.id}>
        <span><strong>{invite.email}</strong> · {roleLabel(invite.role)} · {invite.status} · 到期 {new Date(invite.expiresAtTs).toLocaleString('zh-CN')}</span>
        {invite.status === 'pending' && <button type="button" className="secondary-action" disabled={pending} onClick={() => void revoke(invite)}>撤销邀请</button>}
      </li>)}</ul>}
    </section>
  </section>;
}

function IdentityRow({ item, disabled, onSave }: { item: AdminIdentity; disabled: boolean; onSave: (item: AdminIdentity, role: ManagedRole | null, status: 'active' | 'disabled') => Promise<void> }) {
  const [role, setRole] = useState<ManagedRole | null>(item.role);
  const [status, setStatus] = useState<'active' | 'disabled'>(item.status === 'disabled' ? 'disabled' : 'active');
  const [confirmed, setConfirmed] = useState(false);
  const changed = role !== item.role || status !== item.status;
  return <tr>
    <td>{item.email}</td>
    <td><select aria-label={`${item.email} 角色`} value={role ?? ''} disabled={disabled} onChange={event => { setRole(event.target.value as ManagedRole); setConfirmed(false); }}>
      {role === null && <option value="">未分配</option>}<option value="platform_owner">平台负责人</option><option value="operations_admin">运营管理员</option>
    </select></td>
    <td><select aria-label={`${item.email} 状态`} value={status} disabled={disabled} onChange={event => { setStatus(event.target.value as 'active' | 'disabled'); setConfirmed(false); }}><option value="active">启用</option><option value="disabled">停用</option></select></td>
    <td><label><input type="checkbox" checked={confirmed} disabled={disabled || !changed} onChange={event => setConfirmed(event.target.checked)} />确认</label>
      <button type="button" disabled={disabled || !changed || !confirmed} onClick={() => void onSave(item, role, status)}>保存</button></td>
  </tr>;
}

function roleLabel(role: ManagedRole): string { return role === 'platform_owner' ? '平台负责人' : '运营管理员'; }
function messageOf(error: unknown): string { return error instanceof Error ? error.message : String(error); }
