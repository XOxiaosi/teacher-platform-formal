import { FormEvent, useEffect, useState } from 'react';
import type { PreviewActions } from './PreviewApp';
import type { Student } from './data';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function priceInput(cents: number | null | undefined) { return cents == null ? '' : (cents / 100).toFixed(2).replace(/\.00$/, ''); }
export function parsePrice(value: string): number | null {
  const clean = value.trim();
  if (!clean) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(clean)) throw new Error('请输入不小于0的单价，最多两位小数。');
  const [whole, fraction = ''] = clean.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > 2_147_483_647) throw new Error('单价超出可填写范围。');
  return cents;
}
export const formatFee = (cents: number) => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(cents / 100);

export function StudentPriceEditor({ student, actions }: { student: Student; actions: PreviewActions }) {
  const [value, setValue] = useState(() => priceInput(student.unitPriceCents));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { setValue(priceInput(student.unitPriceCents)); }, [student.unitPriceCents]);
  const dirty = value !== priceInput(student.unitPriceCents);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(''); setSaved(false);
    try {
      const unitPriceCents = parsePrice(value);
      setBusy(true);
      if (actions.saveStudentPrice) await actions.saveStudentPrice(student.id, unitPriceCents);
      else actions.setData(old => ({ ...old, students: old.students.map(item => item.id === student.id ? { ...item, unitPriceCents } : item) }));
      setValue(priceInput(unitPriceCents)); setSaved(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '单价未保存，请重试。'); }
    finally { setBusy(false); }
  }
  return <form className="student-price-editor" aria-busy={busy} data-saving={busy || undefined} onSubmit={event => void submit(event)}>
    <label htmlFor={`student-price-${student.id}`}>单价 <small>元 / 节</small></label>
    <div className="student-price-input"><span aria-hidden="true">¥</span><Input id={`student-price-${student.id}`} inputMode="decimal" value={value} onChange={event => { setValue(event.target.value); setSaved(false); setError(''); }} disabled={busy} placeholder="未设置" /><Button size="sm" variant="outline" disabled={busy || !dirty}>{busy ? '保存中' : '保存'}</Button></div>
    {error ? <p className="student-price-error" role="alert">{error}</p> : busy ? <p className="student-price-status" role="status">正在保存单价…</p> : saved ? <p className="student-price-status is-saved" role="status">单价已保存</p> : dirty ? <p className="student-price-status" role="status">单价尚未保存</p> : student.unitPriceCents == null ? <p className="student-price-status is-unset" role="status">未设置单价</p> : null}
  </form>;
}
