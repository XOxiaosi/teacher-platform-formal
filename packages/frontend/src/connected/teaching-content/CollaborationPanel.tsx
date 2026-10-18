import { useCallback, useEffect, useState } from 'react';
import { contentApi } from './api';
import type { ContentStudent } from './ContentWorkbench';

interface Grant { id: string; ownerTeacherId: string; collaboratorTeacherId: string; collaboratorEmail?: string; collaboratorName?: string; ownerEmail?: string; scopes?: string[]; status: string }
export function CollaborationPanel({ teacherId, students }: { teacherId: string; students: ContentStudent[] }) {
  const [account, setAccount] = useState('');
  const [scopes, setScopes] = useState<string[]>(['resources']);
  const [studentIds, setStudentIds] = useState<string[]>([]);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const data = await contentApi.grants(); setGrants(Array.isArray(data) ? data : (data as { items: Grant[] }).items || []); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '协作关系读取失败'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (action: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(''); try { await action(); await load(); } catch (failure) { setError(failure instanceof Error ? failure.message : '操作失败'); } finally { setBusy(false); } };
  return <section className="content-collaboration"><h3>助教协作</h3><p>每位教师最多授权两个助教；对方使用自己的教师账号登录，仅能读取明确授权范围和添加备注。</p>
    {error && <p role="alert">{error}</p>}
    <label>助教的教师账号邮箱<input type="email" value={account} onChange={event => setAccount(event.target.value)} /></label>
    <fieldset><legend>允许查看的内容</legend>{[['resources', '共享资料'], ['artifacts', '教学成果'], ['assessments', '测评与学情'], ['annotations', '备注']].map(([key, label]) => <label key={key}><input type="checkbox" checked={scopes.includes(key)} onChange={event => setScopes(old => event.target.checked ? [...old, key] : old.filter(value => value !== key))} />{label}</label>)}</fieldset>
    <fieldset><legend>授权学生（未选时不共享学生资料）</legend>{students.map(student => <label key={student.id}><input type="checkbox" checked={studentIds.includes(student.id)} onChange={event => setStudentIds(old => event.target.checked ? [...old, student.id] : old.filter(value => value !== student.id))} />{student.name}</label>)}</fieldset>
    <button type="button" disabled={busy || !account.trim() || !scopes.length} onClick={() => void run(() => contentApi.grant({ collaboratorEmail: account.trim(), scopes, studentIds, requestId: crypto.randomUUID() }))}>保存授权</button>
    {grants.map(grant => <p key={grant.id}>{grant.ownerTeacherId === teacherId ? grant.collaboratorName || grant.collaboratorEmail || '助教' : `来自 ${grant.ownerEmail || '主教师'} 的授权`} · {grant.status === 'active' ? '已授权' : '已撤销'} {grant.status === 'active' && grant.ownerTeacherId === teacherId && <button type="button" disabled={busy} onClick={() => void run(() => contentApi.revoke(grant.id))}>撤销授权</button>}</p>)}
  </section>;
}
