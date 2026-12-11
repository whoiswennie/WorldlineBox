import { automationCommandInputSchemas, type AutomationCommandId } from '../automation/command-registry';
import type { AutomationCommandGatewayOptions } from '../automation/command-gateway';
import { createPublicError } from '../shared/protocol/errors';
import type { RendererRequest } from '../shared/protocol/requests';
import type { RendererResult } from '../shared/protocol/responses';

type Binding = { serverId: string; directoryName?: string; serverFingerprint: string };
type Preview = Extract<RendererResult, { type: 'sync.previewed' }>['report'];

export interface AssetManagerAutomationRuntime {
  request(input: RendererRequest): Promise<RendererResult>;
  readEmbeddingSelection(libraryId: string): string | null;
  readSyncBinding(libraryId: string): Binding | null;
  confirmSync(input: { libraryId: string; binding: Binding; report: Preview }): Promise<boolean>;
}

export function createAssetManagerAutomation(
  runtime: AssetManagerAutomationRuntime,
): NonNullable<AutomationCommandGatewayOptions['mainLibraryOperation']> {
  const fail = (...args: Parameters<typeof createPublicError>) => ({ ok: false as const, error: createPublicError(...args) });
  return async ({ commandId, libraryId, commandInput, signal }) => {
    signal?.throwIfAborted();
    if (commandId === 'asset.semantic-search' || commandId === 'asset.find-similar') {
      const modelId = runtime.readEmbeddingSelection(libraryId);
      if (modelId === null) return fail('EMBEDDING_MODEL_INVALID');
      const input = automationCommandInputSchemas[commandId].parse(commandInput);
      const common = { libraryId, modelId, ...(input.filters ? { filters: input.filters } : {}),
        ...(input.scope ? { scope: input.scope } : {}) };
      const response = await runtime.request('query' in input
        ? { type: 'embedding.search.request', ...common, query: input.query }
        : { type: 'embedding.similar.request', ...common, assetId: input.assetId });
      signal?.throwIfAborted();
      if (!response.ok) return response;
      if (response.type !== 'embedding.search' && response.type !== 'embedding.similar') return fail('INTERNAL_ERROR');
      if (response.type === 'embedding.search' && response.cancelled) return fail('CANCELLED');
      const scores = new Map(response.type === 'embedding.search'
        ? response.scores?.map(({ assetId, score }) => [assetId, score])
        : undefined);
      const { offset, limit } = input;
      const items = response.assetIds.slice(offset, offset + limit).map(assetId => {
        const score = scores.get(assetId);
        return { assetId, ...(score === undefined ? {} : { score }) };
      });
      return { ok: true, value: { items, offset, limit, total: response.assetIds.length,
        hasMore: offset + limit < response.assetIds.length, phase: response.phase,
        ...(response.type === 'embedding.similar' ? { status: response.status } : {}),
        indexed: response.done, indexTotal: response.total } };
    }

    if (!isBoundSyncOperation(commandId)) return fail('INTERNAL_ERROR');
    const binding = runtime.readSyncBinding(libraryId);
    if (binding === null) return fail('SYNC_CONNECTION_FAILED', 'SYNC_NOT_FOUND');
    const target = { libraryId, serverId: binding.serverId, directoryName: binding.directoryName };
    const preview = await runtime.request({ type: 'sync.preview.request', ...target });
    signal?.throwIfAborted();
    if (!preview.ok) return preview;
    if (preview.type !== 'sync.previewed') return fail('INTERNAL_ERROR');
    let report = preview.report;
    if (commandId === 'sync.run-bound') {
      if (!await runtime.confirmSync({ libraryId, binding, report })) return fail('CANCELLED');
      signal?.throwIfAborted();
      const current = runtime.readSyncBinding(libraryId);
      if (current === null || current.serverId !== binding.serverId
        || current.directoryName !== binding.directoryName
        || current.serverFingerprint !== binding.serverFingerprint) {
        return fail('CANCELLED');
      }
      const completed = await runtime.request({ type: 'sync.run.request', ...target });
      if (!completed.ok) return completed;
      if (completed.type !== 'sync.completed') return fail('INTERNAL_ERROR');
      report = completed.report;
    }
    const { uploads, downloads, conflicts, remoteDeletes, localRecycles } = report;
    return { ok: true, value: { uploads, downloads, conflicts, remoteDeletes, localRecycles } };
  };
}

function isBoundSyncOperation(commandId: AutomationCommandId): commandId is 'sync.preview-bound' | 'sync.run-bound' {
  return commandId === 'sync.preview-bound' || commandId === 'sync.run-bound';
}
