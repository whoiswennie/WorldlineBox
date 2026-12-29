import type { BotMemoryRecallReport } from '../../shared/companion-bot-memory';

/** The current graph may be newer than the inspection being displayed. */
export function BotMemoryRecallStatus({ result, locale }: { result: BotMemoryRecallReport; locale: 'zh-CN' | 'en' }) {
  if (result.mode !== 'passive' && result.mode !== 'semantic') return null;
  const zh = locale === 'zh-CN', read = result.retrieval;
  const engine = read?.engine === 'rivermemo'
    ? result.mode === 'passive' ? (zh ? 'RiverMemo 联合检索' : 'RiverMemo joint retrieval') : 'LightMemo · RiverMemo'
    : read?.engine === 'knn' ? (zh ? '双曲向量检索' : 'Hyperbolic vector search')
    : read?.engine === 'mixed' ? (zh ? '多个检索通道' : 'Multiple retrieval paths')
    : read?.engine === 'none' ? read.fallbackReason === 'empty-permission-scope'
      ? (zh ? '当前范围没有可检索的片段' : 'No searchable passages in scope')
      : (zh ? '联合查询失败' : 'Joint query failed')
    : (zh ? '本次未记录实际检索引擎' : 'Retrieval engine unreported for this query');
  const reason = read?.fallbackReason === 'insufficient-joint-coverage'
    ? (zh ? '可联合检索的标签不足' : 'Insufficient tag coverage')
    : read?.fallbackReason === 'river-query-failed' ? (zh ? '联合查询失败' : 'Joint query failed')
    : (zh ? '联合检索暂不可用' : 'Joint retrieval unavailable');
  return <p className="bot-memory-hint bot-memory-result-notice" role="status">
    {engine}{read?.graph && <> · <code>{read.graph}</code></>}
    {read?.degraded && <strong>{zh ? ' · 已降级，' : ' · Fallback in use · '}{reason}</strong>}
  </p>;
}
