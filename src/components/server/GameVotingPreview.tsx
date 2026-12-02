import type { GameVoting } from "../../../shared/schema.ts";
import { parseMinecraftText } from "../../../shared/mc-text.ts";
import { Badge, Card } from "../ui/index.tsx";

const Text = ({ value }: { value: string }) => (
  <>
    {parseMinecraftText(value).map((part, index) => (
      <span
        key={index}
        style={{
          color: part.style.color,
          fontWeight: part.style.bold ? 700 : undefined,
          fontStyle: part.style.italic ? "italic" : undefined,
          textDecoration: part.style.underlined ? "underline" : part.style.strikethrough ? "line-through" : undefined,
        }}
      >
        {part.text}
      </span>
    ))}
  </>
);

export default function GameVotingPreview({ game }: { game: GameVoting }) {
  return (
    <Card className="space-y-3" aria-label="大厅菜单即时预览">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-tight text-foreground">大厅菜单即时预览</span>
        <Badge tone="neutral" className="font-mono">
          {game.material.replaceAll("_", " ")}
        </Badge>
      </div>
      <div className="rounded-lg border border-border bg-[#09090b] p-4 font-mono text-xs leading-5 text-[#fafafa] shadow-inner">
        <div className="mb-2.5 flex items-center justify-between border-b border-white/15 pb-2 text-[11px] text-white/60">
          <strong className="font-semibold text-white">游戏选择</strong>
          <span>#{game.order ?? 0}</span>
        </div>
        <div className="space-y-1">
          <div className="text-sm">
            <Text value={game.name} />
          </div>
          {game.description?.map((line, index) => (
            <div className="text-white/70" key={index}>
              <Text value={line} />
            </div>
          ))}
        </div>
        <div className="mt-3 text-white/90">
          人数 {game.min_players ?? 1}–{game.max_players ?? 50}
        </div>
        {game.rules?.length ? (
          <div className="mt-2.5 space-y-0.5 border-t border-white/15 pt-2 text-white/65">
            {game.rules.map((rule, index) => (
              <div key={index}>• {rule}</div>
            ))}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
