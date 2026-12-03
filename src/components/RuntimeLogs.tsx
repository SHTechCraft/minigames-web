import { useEffect, useRef } from "react";
import { useApi } from "../api.ts";
import { Alert, Badge, Dialog } from "./ui/index.tsx";
import { LoaderIcon } from "./ui/icons.tsx";

export type ArchivedStatus = {
  captured_at: string;
  revision?: string | null;
  player_count: number | null;
  servers: { server_id: string; state: string }[];
};
type LogResult = { output?: string; logs?: string; lines?: string[]; archived?: boolean; captured_at?: string };

function CaptureTime({ value }: { value: string }) {
  return (
    <time className="font-mono" dateTime={value}>
      {new Date(value).toLocaleString("zh-CN")}
    </time>
  );
}

export function ArchiveBadge({ value }: { value: string }) {
  return (
    <Badge tone="neutral">
      离线快照 · <CaptureTime value={value} />
    </Badge>
  );
}

export function RuntimeLogs({ server, close }: { server: string; close: () => void }) {
  const result = useApi<LogResult>(`/api/runtime/prod/servers/${encodeURIComponent(server)}/logs?lines=200`, 10000);
  const text = result.data?.lines?.join("\n") ?? result.data?.logs ?? result.data?.output ?? "";
  const output = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);

  useEffect(() => {
    const node = output.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  }, [text]);

  return (
    <Dialog title={`${server} 日志`} size="lg" onClose={close}>
      <div className="space-y-3">
        {result.data?.archived && result.data.captured_at && <ArchiveBadge value={result.data.captured_at} />}
        {result.loading && (
          <div role="status" className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <LoaderIcon className="size-3.5" />
          </div>
        )}
        {result.error && <Alert tone="neutral">{result.error}</Alert>}
        {text ? (
          <pre
            ref={output}
            onScroll={(event) => {
              const node = event.currentTarget;
              pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
            }}
            className="max-h-[65dvh] overflow-auto rounded-lg border border-border bg-[#09090b] p-4 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-[#e4e4e7]"
          >
            {text}
          </pre>
        ) : (
          result.data && <Alert tone="neutral">暂无输出</Alert>
        )}
      </div>
    </Dialog>
  );
}
