import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { createContext, useContext, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { AlertCircleIcon, CheckCircleIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, MinusIcon, PlusIcon, XIcon } from "./icons.tsx";

/** 只读区域：其中的表单控件显示数值但不可修改。 */
export const ReadOnlyContext = createContext(false);
const useLocked = () => useContext(ReadOnlyContext);

export function cn(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

export type ButtonVariant = "solid" | "outline" | "secondary" | "ghost" | "text" | "destructive";
export type ButtonSize = "xs" | "sm" | "md" | "icon";

const buttonVariants: Record<ButtonVariant, string> = {
  solid: "bg-primary text-primary-foreground border border-transparent shadow-xs hover:bg-primary/90",
  outline: "bg-background text-foreground border border-border shadow-xs hover:bg-accent hover:border-foreground/30",
  secondary: "bg-secondary text-secondary-foreground border border-transparent hover:bg-secondary/80",
  ghost: "bg-transparent text-muted-foreground border border-transparent hover:bg-accent hover:text-foreground",
  text: "bg-transparent text-muted-foreground border border-transparent hover:text-foreground underline-offset-4 hover:underline px-1.5",
  destructive: "bg-background text-foreground border border-foreground/40 hover:bg-foreground hover:text-background",
};

const buttonSizes: Record<ButtonSize, string> = {
  xs: "h-7 px-2.5 text-xs rounded-md gap-1.5",
  sm: "h-8 px-3 text-xs rounded-md gap-1.5",
  md: "h-9 px-3.5 text-sm rounded-md gap-2",
  icon: "size-8 rounded-md p-0",
};

export function buttonClasses(variant: ButtonVariant = "outline", size: ButtonSize = "md", className?: string) {
  return cn(
    "inline-flex items-center justify-center font-medium whitespace-nowrap transition-all duration-150 select-none active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45",
    buttonVariants[variant],
    variant === "text" ? "h-auto py-1 text-xs rounded-sm gap-1" : buttonSizes[size],
    className,
  );
}

export function Button({
  className,
  variant = "outline",
  size = "md",
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button {...props} type={type} className={buttonClasses(variant, size, className)} />;
}

export function Card({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      {...props}
      className={cn(
        "rounded-xl border border-border bg-card p-5 text-card-foreground shadow-[0_1px_2px_rgba(0,0,0,0.03)]",
        className,
      )}
    />
  );
}

export function CardHeader({ title, description, action, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("mb-4 flex items-start justify-between gap-3", className)}>
      <div className="min-w-0 space-y-0.5">
        <h3 className="text-sm font-semibold tracking-tight text-foreground">{title}</h3>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Input({
  className,
  icon,
  onClear,
  ...props
}: ComponentProps<"input"> & { icon?: ReactNode; onClear?: () => void }) {
  const locked = useLocked();
  if (locked && !props.readOnly) props = { ...props, readOnly: true };
  if (icon || onClear) {
    return (
      <div className="relative flex w-full items-center">
        {icon && <span className="pointer-events-none absolute left-3 text-muted-foreground">{icon}</span>}
        <input
          {...props}
          className={cn(
            "h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs transition-colors placeholder:text-muted-foreground/70 hover:border-foreground/35 focus-visible:border-foreground focus-visible:ring-2 focus-visible:ring-ring/15 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
            icon ? "pl-9" : "",
            onClear && props.value && !props.readOnly ? "pr-8" : "",
            className,
          )}
        />
        {onClear && props.value && !props.readOnly ? (
          <button
            type="button"
            aria-label="清空"
            onClick={onClear}
            className="absolute right-2 inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <input
      {...props}
      className={cn(
        "h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs transition-colors placeholder:text-muted-foreground/70 hover:border-foreground/35 focus-visible:border-foreground focus-visible:ring-2 focus-visible:ring-ring/15 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    />
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  placeholder,
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  value: number | "";
  onChange: (value: string) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const locked = useLocked();
  // 编辑中保留原始文本，允许暂时清空；失焦后回到实际值。
  const [text, setText] = useState<string>();
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const bump = (delta: number) => {
    const base = numeric ?? (min ?? 0);
    let next = base + delta;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    setText(undefined);
    onChange(String(next));
  };
  return (
    <div
      className={cn(
        "flex h-9 w-full items-center overflow-hidden rounded-md border border-input bg-background shadow-xs transition-colors hover:border-foreground/35 focus-within:border-foreground focus-within:ring-2 focus-within:ring-ring/15",
        disabled && "opacity-50 pointer-events-none",
        className,
      )}
    >
      <input
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        value={text ?? (value === "" ? "" : String(value))}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={locked}
        onChange={(event) => {
          const raw = event.target.value.trim();
          if (raw !== "" && !/^-?\d*$/.test(raw)) return;
          setText(raw);
          if (raw !== "-") onChange(raw);
        }}
        onBlur={() => setText(undefined)}
        className="h-full min-w-0 flex-1 bg-transparent px-3 font-mono text-sm tabular-nums text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
      />
      {!locked && (
        <div className="flex h-full shrink-0 items-center border-l border-border">
          <button
            type="button"
            tabIndex={-1}
            aria-label="减少"
            disabled={disabled || (min !== undefined && numeric !== undefined && numeric <= min)}
            onClick={() => bump(-step)}
            className="flex h-full w-7 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35"
          >
            <MinusIcon className="size-3" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label="增加"
            disabled={disabled || (max !== undefined && numeric !== undefined && numeric >= max)}
            onClick={() => bump(step)}
            className="flex h-full w-7 items-center justify-center border-l border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35"
          >
            <PlusIcon className="size-3" />
          </button>
        </div>
      )}
    </div>
  );
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  const locked = useLocked();
  return (
    <textarea
      {...props}
      readOnly={props.readOnly || locked}
      className={cn(
        "block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-xs transition-colors placeholder:text-muted-foreground/70 hover:border-foreground/35 focus-visible:border-foreground focus-visible:ring-2 focus-visible:ring-ring/15 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    />
  );
}

export type SelectOption = { value: string; label: string };

export function Select({
  value,
  onValueChange,
  options,
  placeholder = "请选择",
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: ReadonlyArray<SelectOption>;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const locked = useLocked();
  const current = options.find((item) => item.value === value);
  return (
    <BaseSelect.Root value={value} onValueChange={(next) => { if (next !== null) onValueChange(next); }} disabled={disabled} readOnly={locked}>
      <BaseSelect.Trigger
        aria-label={ariaLabel}
        className={cn(
          "flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-sm text-foreground shadow-xs transition-colors hover:border-foreground/35 focus-visible:border-foreground focus-visible:ring-2 focus-visible:ring-ring/15 focus-visible:outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
          className,
        )}
      >
        <span className={cn("truncate", !current && "text-muted-foreground")}>
          {current ? current.label : placeholder}
        </span>
        {!locked && (
          <BaseSelect.Icon className="shrink-0 text-muted-foreground">
            <ChevronDownIcon className="size-3.5" />
          </BaseSelect.Icon>
        )}
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={6} alignItemWithTrigger={false} className="z-50 outline-none">
          <BaseSelect.Popup className="ui-select-popup max-h-64 min-w-[var(--anchor-width)] overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none">
            <BaseSelect.List>
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className="relative flex cursor-pointer items-center justify-between gap-2 rounded-md py-1.5 pr-2.5 pl-2.5 text-sm outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[selected]:font-medium"
                >
                  <BaseSelect.ItemText className="truncate">{option.label}</BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator className="shrink-0 text-foreground">
                    <CheckIcon className="size-3.5" />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

export function Checkbox({
  checked,
  onCheckedChange,
  disabled,
  label,
  description,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: ReactNode;
  description?: ReactNode;
  className?: string;
}) {
  const locked = useLocked();
  return (
    <label className={cn("inline-flex items-start gap-2.5 text-sm select-none", disabled ? "cursor-not-allowed opacity-50" : locked ? "" : "cursor-pointer", className)}>
      <BaseCheckbox.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        readOnly={locked}
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-foreground/35 bg-background text-primary-foreground transition-all data-[checked]:border-primary data-[checked]:bg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <BaseCheckbox.Indicator className="flex items-center justify-center">
          <CheckIcon className="size-3 stroke-[2.5]" />
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      {(label || description) && (
        <span className="grid gap-0.5 leading-snug">
          {label && <span className="text-sm text-foreground">{label}</span>}
          {description && <span className="text-xs text-muted-foreground">{description}</span>}
        </span>
      )}
    </label>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  "aria-label": ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const locked = useLocked();
  return (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      readOnly={locked}
      aria-label={ariaLabel}
      className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-input transition-colors data-[checked]:bg-primary data-[disabled]:opacity-45"
    >
      <BaseSwitch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow-xs transition-transform duration-150 data-[checked]:translate-x-[18px]" />
    </BaseSwitch.Root>
  );
}

export function SwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  const locked = useLocked();
  return (
    <label
      className={cn(
        "flex items-center justify-between gap-4 rounded-lg border border-border bg-surface/60 px-3.5 py-2.5 transition-colors",
        disabled ? "cursor-not-allowed opacity-50" : locked ? "" : "cursor-pointer hover:border-foreground/25",
        className,
      )}
    >
      <span className="grid gap-0.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        {description && <span className="text-xs text-muted-foreground">{description}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </label>
  );
}

export function RadioGroup<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  className,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string; description?: string }>;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <BaseRadioGroup
      aria-label={ariaLabel}
      value={value}
      onValueChange={(next) => onValueChange(next as T)}
      className={cn("grid gap-2 sm:grid-cols-2", className)}
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <label
            key={option.value}
            className={cn(
              "flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-all",
              active ? "border-foreground bg-accent/60" : "border-border bg-background hover:border-foreground/30",
            )}
          >
            <BaseRadio.Root
              value={option.value}
              className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-foreground/40 bg-background data-[checked]:border-primary"
            >
              <BaseRadio.Indicator className="size-2 rounded-full bg-primary" />
            </BaseRadio.Root>
            <span className="grid gap-0.5">
              <span className="text-sm font-medium leading-none text-foreground">{option.label}</span>
              {option.description && <span className="text-xs text-muted-foreground">{option.description}</span>}
            </span>
          </label>
        );
      })}
    </BaseRadioGroup>
  );
}

export function Collapsible({
  title,
  meta,
  defaultOpen = false,
  children,
  className,
  triggerClassName,
}: {
  title: ReactNode;
  meta?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
  triggerClassName?: string;
}) {
  return (
    <BaseCollapsible.Root defaultOpen={defaultOpen} className={cn("min-w-0", className)}>
      <BaseCollapsible.Trigger
        className={cn(
          "group flex w-full items-center justify-between gap-2 rounded-md py-1.5 text-left text-sm font-medium text-foreground transition-colors hover:text-foreground/80",
          triggerClassName,
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[panel-open]:rotate-90" />
          <span className="min-w-0 truncate">{title}</span>
        </span>
        {meta && <span className="shrink-0 text-xs font-normal text-muted-foreground">{meta}</span>}
      </BaseCollapsible.Trigger>
      <BaseCollapsible.Panel className="ui-collapsible-panel">
        <div className="pt-2">{children}</div>
      </BaseCollapsible.Panel>
    </BaseCollapsible.Root>
  );
}

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-foreground/90">{label}</span>
        {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

const badgeTones = {
  neutral: "border border-border bg-secondary text-muted-foreground",
  positive: "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300",
  warning: "border border-foreground/35 bg-background text-foreground",
  danger: "border border-foreground bg-foreground/10 text-foreground font-semibold",
};

export function Badge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: keyof typeof badgeTones;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap",
        badgeTones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Alert({
  tone = "danger",
  children,
  className,
}: {
  tone?: "danger" | "positive" | "neutral";
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs leading-5",
        tone === "danger" && "border-foreground/40 bg-foreground/[0.04] text-foreground",
        tone === "positive" && "border-border bg-secondary text-foreground",
        tone === "neutral" && "border-border bg-surface text-muted-foreground",
        className,
      )}
    >
      {tone === "positive" ? (
        <CheckCircleIcon className="mt-0.5 size-3.5 shrink-0 text-foreground" />
      ) : (
        <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-foreground" />
      )}
      <div className="min-w-0 flex-1 whitespace-pre-wrap">{children}</div>
    </div>
  );
}

export function Dialog({
  title,
  description,
  children,
  onClose,
  sheet = false,
  size = "md",
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  sheet?: boolean;
  size?: "sm" | "md" | "lg";
}) {
  const widths = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-2xl" };
  return (
    <BaseDialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="ui-backdrop fixed inset-0 z-50 bg-foreground/25 backdrop-blur-[2px] dark:bg-black/65" />
        <BaseDialog.Popup
          className={cn(
            "fixed z-50 flex flex-col border-border bg-background text-foreground shadow-2xl outline-none",
            sheet
              ? "ui-sheet-popup inset-y-0 right-0 h-dvh w-full max-w-3xl border-l"
              : cn("ui-dialog-popup top-1/2 left-1/2 max-h-[85dvh] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border", widths[size]),
          )}
        >
          <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-6 py-4">
            <div className="min-w-0 space-y-1">
              <BaseDialog.Title className="text-base font-semibold tracking-tight text-foreground">{title}</BaseDialog.Title>
              {description && <BaseDialog.Description className="text-xs text-muted-foreground">{description}</BaseDialog.Description>}
            </div>
            <BaseDialog.Close
              aria-label="关闭"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <XIcon className="size-4" />
            </BaseDialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-auto px-6 py-5">{children}</div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
  variant = "underline",
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; count?: number }>;
  onChange: (value: T) => void;
  variant?: "underline" | "pills";
}) {
  if (variant === "pills") {
    return (
      <BaseTabs.Root value={value} onValueChange={(next) => onChange(next as T)}>
        <BaseTabs.List className="relative inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/60 p-1">
          {options.map((item) => (
            <BaseTabs.Tab
              key={item.value}
              value={item.value}
              className="relative z-10 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground data-[active]:bg-background data-[active]:text-foreground data-[active]:shadow-xs"
            >
              <span>{item.label}</span>
              {item.count !== undefined && (
                <span className="rounded-full bg-secondary px-1.5 py-0.2 font-mono text-[10px] tabular-nums text-muted-foreground">
                  {item.count}
                </span>
              )}
            </BaseTabs.Tab>
          ))}
        </BaseTabs.List>
      </BaseTabs.Root>
    );
  }
  return (
    <BaseTabs.Root value={value} onValueChange={(next) => onChange(next as T)}>
      <BaseTabs.List className="relative flex flex-wrap items-center gap-1 border-b border-border">
        {options.map((item) => (
          <BaseTabs.Tab
            key={item.value}
            value={item.value}
            className="relative inline-flex items-center gap-1.5 px-3 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-[active]:text-foreground"
          >
            <span>{item.label}</span>
            {item.count !== undefined && (
              <span className="rounded-full bg-secondary px-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                {item.count}
              </span>
            )}
          </BaseTabs.Tab>
        ))}
        <BaseTabs.Indicator className="absolute bottom-[-1px] left-0 h-[2px] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] bg-foreground transition-all duration-200 ease-out" />
      </BaseTabs.List>
    </BaseTabs.Root>
  );
}

export function Diff({ patch }: { patch: string }) {
  const lines = patch.split("\n");
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface">
      <div className="flex items-center justify-end border-b border-border bg-muted/40 px-3.5 py-1.5 font-mono text-[11px] text-muted-foreground">
        <span className="flex items-center gap-2 tabular-nums">
          <span className="font-semibold text-foreground">+{added}</span>
          <span>−{removed}</span>
        </span>
      </div>
      <pre className="ui-diff border-0 rounded-none" tabIndex={0}>
        {lines.map((line, i) => (
          <span
            key={i}
            data-line={
              line.startsWith("@@") || line.startsWith("---") || line.startsWith("+++")
                ? "range"
                : line.startsWith("+")
                  ? "added"
                  : line.startsWith("-")
                    ? "removed"
                    : undefined
            }
          >
            {line || " "}
          </span>
        ))}
      </pre>
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface/50 px-6 py-12 text-center">
      {icon && <div className="mb-3 flex size-10 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground">{icon}</div>}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description && <p className="mt-1 max-w-sm text-xs text-muted-foreground">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function formatBytes(size?: number | null) {
  if (size === undefined || size === null || !Number.isFinite(size)) return "—";
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function formatTime(value: string | number | Date) {
  const date = new Date(value);
  const diff = Date.now() - date.getTime();
  if (diff >= 0 && diff < 60_000) return "刚刚";
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
