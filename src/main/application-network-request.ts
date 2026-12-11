import { applicationNetworkRequestSchema, type ApplicationNetworkResponse } from '../shared/application-network';
import { applicationNetworkState, clearApplicationNetworkDiagnostics, testApplicationPixivNetwork } from './application-network';
import type { LauncherNetwork } from './dsh/launcher-network';

/** Both the desktop page and companion tools operate on the same live policy. */
export async function runApplicationNetworkRequest(network: LauncherNetwork, input: unknown, signal?: AbortSignal): Promise<ApplicationNetworkResponse> {
  const parsed = applicationNetworkRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: '无效的全局网络请求。' };
  try {
    signal?.throwIfAborted();
    let text: string | undefined;
    const request = parsed.data;
    switch (request.type) {
      case 'state': break;
      case 'network.inspect': await network.inspect(); break;
      case 'network.save': await network.save(request.settings); await network.inspect(); break;
      case 'network.patch':
        await network.patch(request.patch, request.expectedRevision);
        await network.inspect();
        break;
      case 'network.proxy.toggle': await network.setProxyEnabled(request.enabled); await network.inspect(); break;
      case 'network.test': text = await network.test(signal); break;
      case 'network.pixiv.test': await testApplicationPixivNetwork(network, signal); break;
      case 'network.diagnostics.clear': clearApplicationNetworkDiagnostics(); break;
    }
    return { ok: true, state: applicationNetworkState(network), ...(text === undefined ? {} : { text }) };
  } catch (error) { return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 2000) }; }
}
