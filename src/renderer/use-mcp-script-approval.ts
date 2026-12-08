import { useCallback, useEffect, useRef, useState } from "react";

import type { WorldlineBoxShellApi } from "../shared/external-url";
import type {
  McpScriptApprovalDecision,
  McpScriptApprovalPrompt,
} from "../shared/mcp-script-approval";

export function useMcpScriptApproval(
  shell: WorldlineBoxShellApi | undefined,
): {
  request: McpScriptApprovalPrompt | null;
  decide: (decision: McpScriptApprovalDecision) => void;
} {
  const [request, setRequest] = useState<McpScriptApprovalPrompt | null>(null);
  const submittedId = useRef<string | null>(null);

  useEffect(() => {
    if (!shell) return;
    const offPrompt = shell.onMcpScriptApprovalPrompt?.((payload) => {
      submittedId.current = null;
      setRequest(payload);
    });
    const offDismissed = shell.onMcpScriptApprovalDismissed?.((requestId) => {
      setRequest((current) => current?.requestId === requestId ? null : current);
    });
    return () => {
      offPrompt?.();
      offDismissed?.();
    };
  }, [shell]);

  const decide = useCallback(
    (decision: McpScriptApprovalDecision) => {
      if (!request || !shell || submittedId.current === request.requestId) return;
      submittedId.current = request.requestId;
      setRequest(null);
      void shell.respondMcpScriptApproval?.(request.requestId, decision);
    },
    [request, shell],
  );

  return { request, decide };
}
