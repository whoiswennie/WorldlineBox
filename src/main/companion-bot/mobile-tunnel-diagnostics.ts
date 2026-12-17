import type { RemoteStage } from '../../shared/mobile-access';
import type { watchRelayConnect } from '../child-network-relay';

export type TunnelProgress = (stage: RemoteStage, problem?: string) => void;

// Only deliberately constructed messages may be sent to settings. Errors from
// Node, cloudflared or proxies can contain local paths or temporary credentials.
export class TunnelFault extends Error {
  constructor(message: string, readonly retryAfterMs?: number) { super(message); }
}

export function tunnelFailure(error: unknown, hop?: ReturnType<typeof watchRelayConnect>['failure']): string {
  if (error instanceof TunnelFault) return error.message;
  if (hop?.hop === 'policy') return '无法取得全局网络的线路，请检查代理设置后重试。';
  if (hop?.status === 407) return '代理要求身份验证（HTTP 407），请检查全局网络使用的代理。';
  if (hop?.status) return '代理未能建立连接（HTTP ' + hop.status + '），请检查代理线路。';
  const proxy = hop?.hop === 'proxy';
  const { code, message } = (error ?? {}) as NodeJS.ErrnoException;
  const status = typeof message === 'string' && message.match(/^Unexpected server response: (\d{3})$/u)?.[1];
  if (status) return '远程入口返回 HTTP ' + status + '，未能升级为 WebSocket 连接。';
  const reason = hop?.code ?? code;
  switch (reason) {
    case 'EADDRINUSE': return '本机端口已被占用，请检查是否运行了多个盒子实例。';
    case 'ENOENT': return '找不到远程连接组件，请检查安装是否完整。';
    case 'EACCES': case 'EPERM': return '系统拒绝访问远程连接组件或本机端口，请检查应用权限。';
    case 'ENOTFOUND': case 'EAI_AGAIN':
      return (proxy ? '无法解析代理服务器地址' : '域名解析失败') + '（' + reason + '），请检查全局网络和 DNS。';
    case 'ECONNREFUSED':
      return proxy ? '代理端口拒绝连接（ECONNREFUSED），请确认本机代理已启动且端口正确。'
        : '目标拒绝连接（ECONNREFUSED），请检查网络线路和目标端口。';
    case 'ENETUNREACH': case 'EHOSTUNREACH': return '网络无法到达目标（' + reason + '），请检查网络线路。';
    case 'ETIMEDOUT': return '连接超时（ETIMEDOUT），请检查网络和代理线路。';
    case 'ECONNRESET': case 'EPIPE': return '连接被提前关闭（' + reason + '），请检查网络和代理线路。';
  }
  if (typeof reason === 'string' && /CERT|X509|SSL|TLS|VERIFY_LEAF_SIGNATURE/u.test(reason)) {
    return 'TLS 证书或加密握手校验失败，请检查系统时间和代理设置。';
  }
  if (message === 'Opening handshake has timed out') return 'WebSocket 握手超时，请检查全局网络线路。';
  if (proxy || (typeof reason === 'string' && reason.includes('PROXY'))) return '代理无法建立连接，请检查全局网络中的代理地址及端口。';
  return '未收到有效响应，请检查全局网络设置后重试。';
}
