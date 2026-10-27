import type { PrivacyDeactivationRequest } from '../api/privacy';

const messages: Record<PrivacyDeactivationRequest['status'], string> = {
  pending: '注销请求已受理，等待维护处理；账号与数据尚未删除。',
  processing: '注销正在维护处理中，尚未确认删除完成。',
  failed: '本次维护处理失败，未确认删除完成。请保留凭据并查询原结果。',
  unknown: '当前无法确认删除结果。请保留凭据并查询原结果，避免重复操作。',
  completed: '注销已完成，账号及本次注销范围内的数据已删除。',
};
export function DeactivationReceipt({ request }: { request: PrivacyDeactivationRequest }) {
  return <div aria-live="polite"><p role="status">{messages[request.status]}</p>
    <p>请求编号：{request.requestId}</p><p>最后更新时间：{new Date(request.updatedAt).toLocaleString('zh-CN')}</p>
    <p>只读查询凭据有效至：{new Date(request.receiptExpiresAt).toLocaleString('zh-CN')}</p>
  </div>;
}
