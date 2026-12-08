import { Check, CircleAlert, LoaderCircle } from 'lucide-react';
import type { AssistantTaskEvent } from './transport';

type Step = NonNullable<AssistantTaskEvent['step']>;

export function assistantProgressByExecution(events: AssistantTaskEvent[]): Map<string, Step[]> {
  const executions = new Map<string, Map<string, Step>>();
  for (const event of events) {
    if (!event.executionId || !event.step) continue;
    const steps = executions.get(event.executionId) ?? new Map<string, Step>();
    steps.set(event.step.id, event.step);
    executions.set(event.executionId, steps);
  }
  return new Map([...executions].map(([id, steps]) => [id, [...steps.values()]]));
}

export function AssistantProgress({ steps, running }: { steps: Step[]; running: boolean }) {
  if (!steps.length) return null;
  const active = [...steps].reverse().find(step => step.status === 'running');
  const failed = steps.some(step => step.status !== 'succeeded');
  return <details className="assistant-progress">
    <summary>
      <span>处理过程</span>
      <span role={running ? 'status' : undefined}>{running
        ? active ? `正在处理 · ${active.label}` : '正在整理结果'
        : failed ? '有步骤未完成' : `已完成 ${steps.length} 步`}</span>
    </summary>
    <ol>{steps.map(step => <li key={step.id}>
      {step.status === 'succeeded' ? <Check size={14} aria-hidden="true" />
        : step.status === 'running' && running ? <LoaderCircle size={14} className="assistant-spin" aria-hidden="true" />
          : <CircleAlert size={14} aria-hidden="true" />}
      <span>{step.label}</span>
      <span>{step.status === 'succeeded' ? '完成' : step.status === 'running' && running ? '处理中' : '未完成'}</span>
    </li>)}</ol>
  </details>;
}
