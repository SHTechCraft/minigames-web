import type { GameVoting, ServerDefinition } from "../../../shared/schema.ts";
import { Card, Field, Input, NumberInput, Select, SwitchRow, Textarea } from "../ui/index.tsx";
import GameVotingPreview from "./GameVotingPreview.tsx";
import { fromLines, lines } from "./helpers.ts";

const soloModeOptions = [
  { value: "shared", label: "共享世界" },
  { value: "player_world", label: "玩家独立存档" },
];

const soloStartupOptions = [
  { value: "on_demand", label: "按需启动" },
  { value: "always", label: "常驻运行" },
];

export default function LobbyTab({
  id,
  game,
  update,
}: {
  id: string;
  game?: GameVoting | null;
  update: (fn: (next: ServerDefinition) => void) => void;
}) {
  const enabledSwitch = (
    <SwitchRow
      label="在大厅菜单中显示"
      checked={!!game}
      onCheckedChange={(checked) =>
        update((next) => {
          next.gamevoting = checked ? { id: id.toLowerCase(), name: id, material: "PAPER" } : null;
        })
      }
    />
  );

  if (!game) return <Card>{enabledSwitch}</Card>;

  const set = <K extends keyof GameVoting>(key: K, value: GameVoting[K]) =>
    update((next) => {
      if (next.gamevoting) next.gamevoting[key] = value;
    });

  const numbers = [
    ["order", "排序", 0],
    ["custom_model_data", "CustomModelData", 0],
    ["min_players", "最少人数", 1],
    ["max_players", "最多人数", 50],
  ] as const;
  const playerWorld = game.solo_mode === "player_world";
  const permanentRetention = game.solo_retention_days === 0;

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
      <Card className="grid gap-4">
        {enabledSwitch}
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="游戏 ID">
            <Input className="font-mono" value={game.id} onChange={(event) => set("id", event.target.value)} />
          </Field>
          <Field label="名称">
            <Input value={game.name} onChange={(event) => set("name", event.target.value)} />
          </Field>
          <Field label="图标物品">
            <Input className="font-mono" value={game.material} onChange={(event) => set("material", event.target.value.toUpperCase())} />
          </Field>
          {numbers.slice(0, 2).map(([key, label, initial]) => (
            <Field key={key} label={label}>
              <NumberInput min={0} value={game[key] ?? initial} onChange={(value) => set(key, Number(value || initial))} />
            </Field>
          ))}
          {(["min_version", "max_version"] as const).map((key) => (
            <Field key={key} label={key === "min_version" ? "最低客户端版本" : "最高客户端版本"}>
              <Input className="font-mono" placeholder="不限" value={game[key] ?? ""} onChange={(event) => set(key, event.target.value || null)} />
            </Field>
          ))}
          {numbers.slice(2).map(([key, label, initial]) => (
            <Field key={key} label={label}>
              <NumberInput min={1} value={game[key] ?? initial} onChange={(value) => set(key, Number(value || initial))} />
            </Field>
          ))}
          <Field label="进入权限（LuckPerms）" hint="可选，留空不限制" className="sm:col-span-2">
            <Input
              className="font-mono"
              placeholder="例如 shtechcraft.game.bingo"
              value={game.permission ?? ""}
              onChange={(event) => {
                const trimmed = event.target.value.trim();
                update((next) => {
                  const target = next.gamevoting;
                  if (!target) return;
                  if (trimmed) target.permission = trimmed;
                  else delete target.permission;
                });
              }}
            />
          </Field>
          <SwitchRow
            label="参与投票"
            checked={game.voting ?? !game.solo}
            disabled={playerWorld}
            onCheckedChange={(checked) => set("voting", checked)}
          />
          <SwitchRow
            label="单人模式"
            checked={game.solo ?? false}
            onCheckedChange={(checked) =>
              update((next) => {
                const target = next.gamevoting;
                if (!target) return;
                target.solo = checked;
                if (!checked) {
                  delete target.solo_mode;
                  delete target.solo_startup;
                  delete target.solo_max_players;
                  delete target.solo_retention_days;
                }
              })
            }
          />
          {game.solo && (
            <>
              <Field label="存档">
                <Select
                  value={game.solo_mode ?? "shared"}
                  options={soloModeOptions}
                  onValueChange={(value) =>
                    update((next) => {
                      const target = next.gamevoting;
                      if (!target) return;
                      target.solo_mode = value as GameVoting["solo_mode"];
                      if (value === "player_world") {
                        target.voting = false;
                        target.solo_startup = "on_demand";
                      }
                    })
                  }
                />
              </Field>
              <Field label="启动">
                <Select
                  value={game.solo_startup ?? "on_demand"}
                  options={playerWorld ? soloStartupOptions.filter((item) => item.value === "on_demand") : soloStartupOptions}
                  onValueChange={(value) => set("solo_startup", value as GameVoting["solo_startup"])}
                />
              </Field>
              <Field label="单局人数上限">
                <NumberInput
                  min={1}
                  value={game.solo_max_players ?? 1}
                  onChange={(value) => set("solo_max_players", Number(value || 1))}
                />
              </Field>
              <Field label="存档保留时长">
                <div className="flex items-center gap-2">
                  <Select
                    value={permanentRetention ? "permanent" : "days"}
                    options={[
                      { value: "days", label: "按天保留" },
                      { value: "permanent", label: "永久保留" },
                    ]}
                    onValueChange={(value) =>
                      set(
                        "solo_retention_days",
                        value === "permanent" ? 0 : (game.solo_retention_days && game.solo_retention_days > 0 ? game.solo_retention_days : 10),
                      )
                    }
                  />
                  {!permanentRetention && (
                    <NumberInput
                      min={1}
                      className="w-24 shrink-0"
                      aria-label="存档保留天数"
                      value={game.solo_retention_days ?? 10}
                      onChange={(value) => set("solo_retention_days", Math.max(1, Number(value || 10)))}
                    />
                  )}
                </div>
              </Field>
            </>
          )}
        </div>
        <Field label="命令别名" hint="每行一个">
          <Textarea className="font-mono text-xs" rows={2} value={lines(game.aliases)} onChange={(event) => set("aliases", fromLines(event.target.value))} />
        </Field>
        <Field label="介绍" hint="支持 &amp; 颜色代码">
          <Textarea rows={3} value={lines(game.description)} onChange={(event) => set("description", fromLines(event.target.value))} />
        </Field>
        <Field label="规则" hint="每行一条">
          <Textarea rows={3} value={lines(game.rules)} onChange={(event) => set("rules", fromLines(event.target.value))} />
        </Field>
      </Card>

      <div className="xl:sticky xl:top-20">
        <GameVotingPreview game={game} />
      </div>
    </div>
  );
}
