import { useContext, useState } from "react";
import type { ServerDefinition } from "../../../shared/schema.ts";
import { version as versionSchema } from "../../../shared/schema.ts";
import {
  Button,
  Card,
  CardHeader,
  Collapsible,
  Field,
  Input,
  NumberInput,
  ReadOnlyContext,
  Select,
  SwitchRow,
  Textarea,
  cn,
} from "../ui/index.tsx";
import { PlusIcon, TrashIcon } from "../ui/icons.tsx";
import { fromLines, lines } from "./helpers.ts";

const highFrequency = [
  "gamemode",
  "difficulty",
  "pvp",
  "max-players",
  "view-distance",
  "simulation-distance",
  "allow-flight",
  "enable-command-block",
];

const coreKindOptions = [
  { value: "paper", label: "paper" },
  { value: "fabric", label: "fabric" },
  { value: "velocity", label: "velocity" },
];

const javaOptions = [
  { value: "21", label: "Java 21" },
  { value: "25", label: "Java 25" },
];

export default function RuntimeTab({
  definition,
  update,
  switchCore,
}: {
  definition: ServerDefinition;
  update: (fn: (next: ServerDefinition) => void) => void;
  switchCore: (kind: "paper" | "fabric" | "velocity", version: string) => void;
}) {
  const hiddenProperties = Object.fromEntries(
    Object.entries(definition.properties ?? {}).filter(([key]) => key === "server-ip" || key === "server-port"),
  );
  const editableProperties = Object.fromEntries(
    Object.entries(definition.properties ?? {}).filter(([key]) => !Object.hasOwn(hiddenProperties, key) && !highFrequency.includes(key)),
  );
  const setNumber = (field: "initial_mib" | "maximum_mib", value: string) =>
    update((next) => {
      if (value !== "") next.memory[field] = Number(value);
    });

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card>
        <CardHeader title="核心与内存" />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="核心">
            <Select
              className="font-mono"
              value={definition.core.kind}
              options={coreKindOptions}
              onValueChange={(value) => switchCore(value as "paper" | "fabric" | "velocity", definition.core.minecraft_version)}
            />
          </Field>
          <Field label={definition.core.kind === "velocity" ? "Velocity 版本" : "Minecraft 版本"}>
            <Input
              className="font-mono"
              key={definition.core.minecraft_version}
              defaultValue={definition.core.minecraft_version}
              onBlur={(event) => {
                const value = event.currentTarget.value.trim();
                if (versionSchema.safeParse(value).success) switchCore(definition.core.kind as "paper" | "fabric" | "velocity", value);
                else event.currentTarget.value = definition.core.minecraft_version;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </Field>
          <Field label="Java">
            <Select
              className="font-mono"
              value={definition.core.java}
              options={javaOptions}
              onValueChange={(value) =>
                update((n) => {
                  n.core.java = value as "21" | "25";
                })
              }
            />
          </Field>
          <Field label="核心文件">
            <Input
              className="font-mono"
              placeholder="自动"
              value={definition.core.jar ?? ""}
              onChange={(e) =>
                update((n) => {
                  n.core.jar = e.target.value || null;
                })
              }
            />
          </Field>
          <Field label="初始内存" hint="MiB">
            <NumberInput min={1} step={256} value={definition.memory.initial_mib} onChange={(value) => setNumber("initial_mib", value)} />
          </Field>
          <Field label="最大内存" hint="MiB">
            <NumberInput
              min={definition.memory.initial_mib}
              step={256}
              value={definition.memory.maximum_mib}
              onChange={(value) => setNumber("maximum_mib", value)}
            />
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader title="生命周期" />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="重启延迟" hint="秒">
            <NumberInput
              min={0}
              value={definition.restart_delay_seconds ?? 5}
              onChange={(value) =>
                update((n) => {
                  n.restart_delay_seconds = Number(value || 0);
                })
              }
            />
          </Field>
          <Field label="空服关闭" hint="秒">
            <NumberInput
              min={1}
              step={60}
              placeholder="禁用"
              value={definition.idle_timeout_seconds ?? ""}
              onChange={(value) =>
                update((n) => {
                  n.idle_timeout_seconds = value === "" ? null : Number(value);
                })
              }
            />
          </Field>
          <Field label="启动超时" hint="秒">
            <NumberInput
              min={1}
              step={30}
              value={definition.startup_timeout_seconds ?? 180}
              onChange={(value) =>
                update((n) => {
                  n.startup_timeout_seconds = Number(value || 1);
                })
              }
            />
          </Field>
          <Field label="每日重启" hint="时 0–23">
            <NumberInput
              min={0}
              max={23}
              placeholder="关闭"
              value={definition.daily_restart?.hour ?? ""}
              onChange={(value) =>
                update((n) => {
                  n.daily_restart = value === "" ? null : { ...n.daily_restart, hour: Number(value) };
                })
              }
            />
          </Field>
          {definition.daily_restart && (
            <>
              <Field label="每日重启" hint="分 0–59">
                <NumberInput
                  min={0}
                  max={59}
                  value={definition.daily_restart.minute ?? 0}
                  onChange={(value) =>
                    update((n) => {
                      n.daily_restart!.minute = Number(value || 0);
                    })
                  }
                />
              </Field>
              <Field label="等待空服" hint="秒">
                <NumberInput
                  min={1}
                  step={30}
                  value={definition.daily_restart.empty_grace_seconds ?? 300}
                  onChange={(value) =>
                    update((n) => {
                      n.daily_restart!.empty_grace_seconds = Number(value || 1);
                    })
                  }
                />
              </Field>
            </>
          )}
          <SwitchRow
            label="自动启动"
            checked={definition.autostart ?? false}
            onCheckedChange={(checked) =>
              update((n) => {
                n.autostart = checked;
              })
            }
          />
          <SwitchRow
            label="无图形界面"
            checked={definition.nogui ?? true}
            onCheckedChange={(checked) =>
              update((n) => {
                n.nogui = checked;
              })
            }
          />
        </div>
      </Card>

      {definition.core.kind !== "velocity" && (
        <Card>
          <CardHeader title="server.properties" />
          <div className="grid gap-3.5 sm:grid-cols-2">
            {highFrequency.map((key) => (
              <Field key={key} label={<code className="text-[11px]">{key}</code>}>
                <Input
                  className="font-mono"
                  placeholder="默认"
                  value={definition.properties?.[key] ?? ""}
                  onChange={(event) =>
                    update((next) => {
                      const properties = (next.properties ??= {});
                      if (event.target.value === "") delete properties[key];
                      else properties[key] = event.target.value;
                    })
                  }
                />
              </Field>
            ))}
          </div>
          <div className="mt-4 border-t border-border pt-3">
            <Collapsible title="其他" meta={`${Object.keys(editableProperties).length}`}>
              <KeyValues
                values={editableProperties}
                protectedKeys={["server-port", "server-ip", ...highFrequency]}
                onChange={(values) =>
                  update((next) => {
                    next.properties = {
                      ...hiddenProperties,
                      ...Object.fromEntries(Object.entries(definition.properties ?? {}).filter(([key]) => highFrequency.includes(key))),
                      ...values,
                    };
                  })
                }
              />
            </Collapsible>
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="环境与 JVM" />
        <div className="grid gap-4">
          <div className="space-y-2">
            <span className="text-xs font-medium text-foreground/90">环境变量</span>
            {!Object.keys(definition.environment ?? {}).length && <p className="text-xs text-muted-foreground">无</p>}
            <KeyValues
              values={definition.environment ?? {}}
              onChange={(values) =>
                update((next) => {
                  next.environment = values;
                })
              }
            />
          </div>
          <Field label="JVM 参数" hint="每行一个">
            <Textarea
              className="font-mono text-xs"
              rows={5}
              value={lines(definition.jvm_args)}
              onChange={(e) =>
                update((n) => {
                  n.jvm_args = fromLines(e.target.value);
                })
              }
            />
          </Field>
          <Field label="服务端参数" hint="每行一个">
            <Textarea
              className="font-mono text-xs"
              rows={3}
              value={lines(definition.server_args)}
              onChange={(e) =>
                update((n) => {
                  n.server_args = fromLines(e.target.value);
                })
              }
            />
          </Field>
        </div>
      </Card>
    </div>
  );
}

function KeyValues({
  values,
  onChange,
  protectedKeys = [],
}: {
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  protectedKeys?: string[];
}) {
  const readOnly = useContext(ReadOnlyContext);
  const [key, setKey] = useState("");
  const entries = Object.entries(values);
  const name = key.trim();
  const canAdd = !!name && !protectedKeys.includes(name) && !Object.hasOwn(values, name);
  return (
    <div className="grid gap-2">
      {entries.map(([entryName, value]) => (
        <div className={cn("grid items-center gap-2", readOnly ? "grid-cols-2" : "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]")} key={entryName}>
          <code className="truncate rounded-md bg-secondary px-2.5 py-2 text-xs text-foreground" title={entryName}>
            {entryName}
          </code>
          <Input aria-label={entryName} className="font-mono text-xs" value={value} onChange={(e) => onChange({ ...values, [entryName]: e.target.value })} />
          {!readOnly && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`移除 ${entryName}`}
              onClick={() => {
                const next = { ...values };
                delete next[entryName];
                onChange(next);
              }}
            >
              <TrashIcon className="size-3.5" />
            </Button>
          )}
        </div>
      ))}
      {!readOnly && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canAdd) return;
            onChange({ ...values, [name]: "" });
            setKey("");
          }}
        >
          <Input aria-label="新键名" placeholder="键名" className="font-mono text-xs" value={key} onChange={(event) => setKey(event.target.value)} />
          <Button type="submit" variant="outline" size="md" disabled={!canAdd} aria-label="新增">
            <PlusIcon className="size-3.5" />
          </Button>
        </form>
      )}
    </div>
  );
}
