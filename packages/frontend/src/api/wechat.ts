import { authRequest } from './client';

export type WechatStatus = 'unavailable' | 'disconnected' | 'pending' | 'scanned' | 'verification_required' | 'expired' | 'failed' | 'connecting' | 'connected';
export interface WechatConnection { available: boolean; status: WechatStatus; bound: boolean; }
export interface WechatLoginAttempt { state: string; qrContent: string; expiresInMs: number; }
export interface WechatMessageActivity { id: string; receivedAt: string; text: string; contentType: string;
  processing: 'pending' | 'processed' | 'failed'; delivery: 'not_confirmed' | 'sending' | 'sent' | 'failed'; }
export const getWechatMessages = () => authRequest<{ items: WechatMessageActivity[] }>('/auth/wechat/messages');
export const getWechatConnection = () => authRequest<WechatConnection>('/auth/wechat/connection');
export const beginWechatConnection = () => authRequest<WechatLoginAttempt>('/auth/wechat/qrcode', { method: 'POST' });
export const pollWechatConnection = (state: string, verificationCode?: string) => authRequest<Omit<WechatConnection, 'available'>>('/auth/wechat/login/status', { method: 'POST', body: { state, ...(verificationCode && { verificationCode }) } });
export const cancelWechatConnection = (state: string) => authRequest('/auth/wechat/cancel', { method: 'POST', body: { state } });
export const unbindWechatConnection = () => authRequest('/auth/wechat/unbind', { method: 'POST' });
