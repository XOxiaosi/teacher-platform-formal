import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { getWechatMessages, type WechatMessageActivity as Activity } from '../api/wechat';

const processing = { pending: '等待处理', processed: '教学请求已处理', failed: '教学请求处理失败' };
const delivery = { not_confirmed: '回复尚未确认发送', sending: '回复发送结果待确认', sent: '微信已确认发送', failed: '回复发送失败或结果不确定' };

export function WechatMessageActivity() {
  const [items, setItems] = useState<Activity[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try { const result = await getWechatMessages(); if (!cancelled) { setItems(result.items); setError(''); } }
      catch { if (!cancelled) setError('微信消息状态暂时无法读取，请稍后刷新。'); }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 10_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [revision]);
  return <Card className="white-card settings-form"><CardContent>
    <div className="settings-card-heading"><h2>最近的微信教学请求</h2><Button variant="outline" onClick={() => setRevision(value => value + 1)}>刷新消息状态</Button></div>
    <p>消息接收、教学处理与微信回复分别记录。已处理的请求可能仍有待核对内容，请在助手中查看实际结果。</p>
    <Button asChild variant="outline"><a href="#/agent">打开助手查看结果</a></Button>
    {error && <p role="alert">{error}</p>}
    {!items && !error && <p role="status">正在读取消息状态…</p>}
    {items?.length === 0 && <p>还没有收到微信教学请求。连接后可在微信私聊中开始。</p>}
    {items?.map(item => <article key={item.id} aria-label="微信教学请求" style={{ marginTop: 20, overflowWrap: 'anywhere' }}>
      <p><time dateTime={item.receivedAt}>{new Date(item.receivedAt).toLocaleString('zh-CN')}</time> · 已接收{item.contentType === 'media' ? '材料' : '文字'}</p>
      <details><summary>查看完整原话</summary><p style={{ whiteSpace: 'pre-wrap' }}>{item.text}</p></details>
      <p>{processing[item.processing]} · {delivery[item.delivery]}</p>
      {item.delivery === 'failed' && <p>教学结果会保留在工作空间；请先查看结果，避免重复提交同一项变更。</p>}
    </article>)}
  </CardContent></Card>;
}
