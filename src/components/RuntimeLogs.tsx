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
      云端快照 · <CaptureTime value={value} />
    </Badge>
  );
}

export function RuntimeLogs({ server, close }: { server: string; close: () => void }) {
  const result = useApi<LogResult>(`/api/runtime/prod/servers/${encodeURIComponent(server)}/logs?lines=150`, 10000);
  const text = result.data?.lines?.join("\n") ?? result.data?.logs ?? result.data?.output ?? "";

  return (
    <Dialog title={`${server} 运行日志`} description="最近 150 行生产环境控制台输出，每 10 秒自动刷新" size="lg" onClose={close}>
      <div className="space-y-3">
        {result.data?.archived && result.data.captured_at && <ArchiveBadge value={result.data.captured_at} />}
        {result.loading && (
          <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderIcon className="size-3.5 text-foreground" />
            <span>正在读取日志…</span>
          </div>
        )}
        {result.error && <Alert tone="neutral">{result.error}</Alert>}
        {text ? (
          <pre className="max-h-[60dvh] overflow-auto rounded-lg border border-border bg-[#09090b] p-4 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-[#e4e4e7]">
            {text}
          </pre>
        ) : (
          result.data && <Alert tone="neutral">暂无日志输出</Alert>
        )}
      </div>
    </Dialog>
  );
}
