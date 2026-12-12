import type { RendererRequest } from "../../shared/protocol/requests";

// Only asset windows registered by the main process reach this check. The
// navigation shell, settings and library lifetime belong to the primary window.
export function allowsSecondaryRequest(request: RendererRequest): boolean {
  const { type } = request;
  if (type.startsWith("library.")) {
    return type === "library.list.request" || type === "library.navigation-summary.request";
  }
  if (type === "embedding.index.status.request") return !request.stop && !request.rebuild;
  if (type === "ai.analysis-enabled.request") return request.enabled === undefined;
  if (type === "ignore.gitignore.set.request") return false;
  if (type.startsWith("sync.")) {
    return type === "sync.asset-card-status.request" || type === "sync.library.binding.get.request";
  }
  if (type.startsWith("embedding.") || type.startsWith("device.")) {
    return /\.(get|list|status|search|similar)\.request$/.test(type);
  }
  if (type.startsWith("ai.")) {
    return /\.(get|status|pending-assets|list-models)\.request$/.test(type);
  }
  return true;
}
