import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { me, updateDisplayName, type MeData } from '../api/auth';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

const MAX_DISPLAY_NAME_LENGTH = 80;

export function AccountProfile({ onSaved }: { onSaved?: (profile: MeData) => void }) {
  const [profile, setProfile] = useState<MeData | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadProfile() {
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const current = await me();
      if (!current) {
        setProfile(null);
        setError('登录状态已失效，请重新登录后再编辑资料。');
        return;
      }
      setProfile(current);
      setDisplayName(current.displayName);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    void me().then((current) => {
      if (!active) return;
      if (!current) {
        setError('登录状态已失效，请重新登录后再编辑资料。');
        return;
      }
      setProfile(current);
      setDisplayName(current.displayName);
    }).catch((failure: unknown) => {
      if (active) setError(messageOf(failure));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile || saving) return;
    const name = displayName.trim();
    if (!name) {
      setError('姓名不能为空。');
      setNotice('');
      return;
    }
    if (Array.from(name).length > MAX_DISPLAY_NAME_LENGTH) {
      setError(`姓名不能超过 ${MAX_DISPLAY_NAME_LENGTH} 个字符。`);
      setNotice('');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const saved = await updateDisplayName({ displayName: name, expectedUpdatedAt: profile.updatedAtTs });
      setProfile(saved);
      setDisplayName(saved.displayName);
      setNotice('姓名已保存，并已读取保存结果。');
      try { onSaved?.(saved); } catch { /* 保存回执已确认，页面仍保留回读结果。 */ }
    } catch (failure) {
      if (failure instanceof ApiError && failure.error.code === 'VERSION_CONFLICT') {
        setError('资料已在其他位置更新。您输入的姓名已保留；重新读取最新资料后再保存。');
      } else {
        setError(messageOf(failure));
      }
    } finally {
      setSaving(false);
    }
  }

  return <Card className="white-card settings-form"><CardContent>
    <h2>账号资料</h2>
    {loading ? <p role="status">正在读取账号资料…</p> : <>
      {profile ? <>
        <dl>
          <div><dt>登录邮箱</dt><dd>{profile.email}</dd></div>
        </dl>
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="account-display-name">显示姓名</label>
          <Input id="account-display-name" value={displayName} maxLength={MAX_DISPLAY_NAME_LENGTH}
            autoComplete="name" disabled={saving} onChange={(event) => { setDisplayName(event.target.value); setError(''); setNotice(''); }} />
          <p>仅修改页面中显示的姓名；登录邮箱和账号身份保持不变。</p>
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          <Button type="submit" disabled={saving}>{saving ? '正在保存…' : '保存姓名'}</Button>
        </form>
      </> : <>
        {error && <p role="alert">{error}</p>}
        <Button type="button" variant="outline" onClick={() => void loadProfile()}>重新读取</Button>
      </>}
      {error && profile && error.includes('重新读取最新资料') &&
        <Button type="button" variant="outline" onClick={() => void loadProfile()}>重新读取最新资料</Button>}
    </>}
  </CardContent></Card>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '资料暂时无法读取或保存，请重试。';
}
