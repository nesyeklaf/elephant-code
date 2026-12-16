import { observeIntersection } from "../../lib/observeIntersection";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, ThreadTag } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  BanIcon,
  CheckIcon,
  PlusIcon,
  ListFilterIcon,
  PaletteIcon,
  TagIcon,
  TagsIcon,
  XIcon,
} from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { PROJECT_ICON_COLORS } from "~/projectIconColors";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const SavedTags = Schema.Array(ThreadTag);
const validTag = Schema.is(ThreadTag);

const TagColors = Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown]));
const tagColorKey = "t3code:sidebar:tag-colors";
type TagColor = (typeof PROJECT_ICON_COLORS)[number];
const tagTextColors = {
  gray: "text-gray-700 dark:text-gray-300",
  red: "text-red-700 dark:text-red-300",
  orange: "text-orange-800 dark:text-orange-400",
  amber: "text-amber-800 dark:text-amber-400",
  yellow: "text-yellow-800 dark:text-yellow-400",
  lime: "text-lime-800 dark:text-lime-400",
  green: "text-green-800 dark:text-green-400",
  emerald: "text-emerald-800 dark:text-emerald-400",
  teal: "text-teal-800 dark:text-teal-400",
  cyan: "text-cyan-800 dark:text-cyan-400",
  sky: "text-sky-800 dark:text-sky-400",
  blue: "text-blue-700 dark:text-blue-300",
  indigo: "text-indigo-700 dark:text-indigo-300",
  violet: "text-violet-700 dark:text-violet-300",
  purple: "text-purple-700 dark:text-purple-300",
  fuchsia: "text-fuchsia-700 dark:text-fuchsia-300",
  pink: "text-pink-700 dark:text-pink-300",
  rose: "text-rose-700 dark:text-rose-300",
} satisfies Record<TagColor["value"], string>;

const TagColorContext = createContext<ReadonlyMap<string, TagColor>>(new Map());

export function SidebarTagColors({ children }: { children: ReactNode }) {
  const [saved] = useLocalStorage(tagColorKey, [], TagColors);
  const colors = new Map<string, TagColor>();
  for (const [tag, value] of saved) {
    const color = PROJECT_ICON_COLORS.find((option) => option.value === value);
    if (color) colors.set(tag, color);
  }
  return <TagColorContext value={colors}>{children}</TagColorContext>;
}

function setTagColor(tag: string, value: string | null) {
  writeLocalStorageValue(
    tagColorKey,
    (current) => {
      const colors = new Map(current);
      if (value === null) colors.delete(tag);
      else colors.set(tag, value);
      return [...colors];
    },
    [],
    TagColors,
  );
}

export function ThreadTagIndicator({
  tags,
  nameClassName,
}: {
  tags: readonly string[];
  nameClassName?: string;
}) {
  const colors = useContext(TagColorContext);
  const label = tags.join(", ");
  if (nameClassName) {
    return (
      <SharedTooltipTrigger
        render={
          <span
            className={cn("truncate text-secondary-label text-xs", nameClassName)}
            role="img"
            aria-label={label}
          />
        }
        side="top"
        label={label}
      >
        {tags.map((tag, index) => {
          const color = colors.get(tag);
          return (
            <span key={tag}>
              {index > 0 && ", "}
              <bdi className={color && tagTextColors[color.value]}>{tag}</bdi>
            </span>
          );
        })}
      </SharedTooltipTrigger>
    );
  }
  const firstColoredTag = tags.find((tag) => colors.has(tag));
  const color = firstColoredTag === undefined ? undefined : colors.get(firstColoredTag);
  return (
    <SharedTooltipTrigger
      render={<span className="inline-flex shrink-0" role="img" aria-label={label} />}
      side="top"
      label={label}
    >
      <TagIcon aria-hidden className={cn("size-3", color?.className ?? "text-icon-muted")} />
    </SharedTooltipTrigger>
  );
}

function TagPalette({ tag, color }: { tag: string; color: TagColor | undefined }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="grid grid-cols-9 gap-1">
      {PROJECT_ICON_COLORS.map((option) => (
        <PopoverClose
          key={option.value}
          aria-label={m(option.label)}
          title={m(option.label)}
          aria-pressed={color === option}
          render={<Button variant="ghost" size="icon-xs" />}
          onClick={() => setTagColor(tag, option.value)}
        >
          <span
            className={cn(
              "size-3.5 rounded-full",
              option.swatchClassName,
              color === option && "ring-2 ring-foreground/80 ring-offset-2 ring-offset-popover",
            )}
          />
        </PopoverClose>
      ))}
      <div className="col-span-full grid">
        <PopoverClose
          render={<Button variant="ghost-muted" size="sm" />}
          title={gt`No color`}
          aria-pressed={!color}
          onClick={() => setTagColor(tag, null)}
        >
          <BanIcon />
          {gt`No color`}
        </PopoverClose>
      </div>
    </div>
  );
}

// The name stays in the tab order. Only nearby choices need a popover and its controls.
function TagChoice({
  tag,
  color,
  windowed,
  initiallyVisible,
  children,
  forget,
}: {
  tag: string;
  color: TagColor | undefined;
  windowed: boolean;
  initiallyVisible: boolean;
  children: ReactNode;
  forget: ReactNode;
}) {
  const gt = useGT();
  const label = gt`Tag color for ${{ tag }}`;
  const [near, setNear] = useState(initiallyVisible);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const attach = (row: HTMLDivElement | null) => {
    if (!row || !windowed) return;
    return observeIntersection(row, (entry) => setNear(entry.isIntersecting), {
      root: row.parentElement,
      rootMargin: "160px 0px",
    });
  };
  return (
    <div
      className="flex items-center gap-1"
      ref={attach}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {children}
      {(!windowed || near || open || focused || typeof IntersectionObserver === "undefined") && (
        <>
          <Popover onOpenChange={setOpen}>
            <PopoverTrigger
              render={<Button variant="ghost-muted" size="icon-xs" aria-label={label} />}
            >
              <PaletteIcon className={color?.className} />
            </PopoverTrigger>
            <PopoverPopup align="end" padding="compact" aria-label={label}>
              <TagPalette tag={tag} color={color} />
            </PopoverPopup>
          </Popover>
          {forget}
        </>
      )}
    </div>
  );
}

function titleTags(title: string) {
  const words = title.match(/[\p{L}\p{N}][\p{L}\p{N}_+-]*/gu) ?? [];
  const keywords = words.filter(
    (word) =>
      word.length > 2 &&
      !/^(the|and|for|from|with|this|that|der|die|das|ein|eine|und|für|mit|von|den|dem|auf|aus|bei)$/iu.test(
        word,
      ),
  );
  return [...new Set(keywords.length ? keywords : words)].filter(validTag).slice(0, 5);
}

interface TagChoicesProps {
  threads: readonly EnvironmentThreadShell[];
  selected: readonly string[];
  onToggle: (tag: string) => void;
  editing?: { title: string; hidden: readonly string[] | null; disabled: boolean };
}

function TagChoices({ threads, selected, onToggle, editing }: TagChoicesProps) {
  const gt = useGT();
  const colors = useContext(TagColorContext);
  const [saved, setSaved] = useLocalStorage("t3code:sidebar:tags", [], SavedTags);
  const [query, setQuery] = useState("");
  const [generate, setGenerate] = useState(false);
  const name = query.trim();
  const tags = new Set([...selected, ...saved]);
  for (const thread of threads) {
    for (const tag of thread.source.tags ?? []) tags.add(tag);
  }
  const visible = [...tags]
    .filter((tag) => tag.toLowerCase().includes(name.toLowerCase()))
    .sort((a, b) => a.localeCompare(b));
  const hidden = (tag: string) => editing?.hidden?.includes(tag) === true;
  const suggestions =
    editing && generate
      ? titleTags(editing.title).filter((tag) => !tags.has(tag) && !hidden(tag))
      : [];
  const canCreate = validTag(name) && !tags.has(name) && !hidden(name) && !editing?.disabled;
  const placeholder = gt`Find or create a tag`;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canCreate) return;
          if (editing) onToggle(name);
          else setSaved((current) => [...current, name]);
          setQuery("");
        }}
      >
        <Input
          size="sm"
          placeholder={placeholder}
          aria-label={placeholder}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <Button
          type="submit"
          size="icon-sm"
          variant="outline"
          aria-label={gt`Create tag`}
          disabled={!canCreate}
        >
          <PlusIcon />
        </Button>
      </form>
      {name && !validTag(name) ? (
        <p className="text-xs text-destructive">{gt`Use a single line of up to 64 characters.`}</p>
      ) : null}
      {hidden(name) ? (
        <p className="text-xs text-muted-foreground">{gt`This tag would hide the thread.`}</p>
      ) : null}
      {visible.length > 0 ? (
        <div className="max-h-60 overflow-y-auto">
          {visible.map((tag, index) => {
            const color = colors.get(tag);
            return (
              <TagChoice
                key={tag}
                tag={tag}
                color={color}
                windowed={visible.length >= 40}
                initiallyVisible={index < 12}
                forget={
                  !editing && saved.includes(tag) ? (
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={gt`Forget saved tag ${{ tag }}`}
                      onClick={() => {
                        setSaved((current) => current.filter((value) => value !== tag));
                        if (selected.includes(tag)) onToggle(tag);
                      }}
                    >
                      <XIcon />
                    </Button>
                  ) : null
                }
              >
                <button
                  type="button"
                  aria-pressed={selected.includes(tag)}
                  disabled={editing?.disabled || hidden(tag) || !validTag(tag)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-50 aria-pressed:font-medium"
                  onClick={() => onToggle(tag)}
                >
                  <span className="size-4 shrink-0">
                    {selected.includes(tag) ? <CheckIcon className="size-4" /> : null}
                  </span>
                  <span className={cn("truncate", color && tagTextColors[color.value])} dir="auto">
                    {tag}
                  </span>
                </button>
              </TagChoice>
            );
          })}
        </div>
      ) : null}
      {editing ? (
        <>
          <div>
            <Button
              size="sm"
              variant="ghost-muted"
              aria-expanded={generate}
              onClick={() => setGenerate(!generate)}
            >
              <ListFilterIcon />
              {gt`Generate tags from title`}
            </Button>
          </div>
          {generate ? (
            suggestions.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {suggestions.map((tag) => (
                  <Button
                    key={tag}
                    size="xs-pill"
                    variant="outline"
                    disabled={editing.disabled}
                    onClick={() => onToggle(tag)}
                  >
                    <PlusIcon />
                    {tag}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{gt`No new suggestions`}</p>
            )
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function SidebarTagFilter({
  threads,
  selected,
  onChange,
}: {
  threads: readonly EnvironmentThreadShell[];
  selected: readonly string[];
  onChange: (tags: readonly string[]) => void;
}) {
  const gt = useGT();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <SidebarHeaderIconButton
            label={selected.length ? gt`Tags: ${{ tags: selected.join(", ") }}` : gt`Tags`}
          />
        }
      >
        <TagsIcon />
        {selected.length ? (
          <span className="absolute right-0 top-0 rounded-full bg-primary px-1 text-3xs text-primary-foreground">
            {selected.length}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" width="sm" padding="compact">
        <div className="mb-2 flex items-center justify-between">
          <PopoverTitle>{gt`Filter by tag`}</PopoverTitle>
          {selected.length ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onChange([])}
            >{gt`Clear filter`}</Button>
          ) : null}
        </div>
        <TagChoices
          threads={threads}
          selected={selected}
          onToggle={(tag) =>
            onChange(
              selected.includes(tag)
                ? selected.filter((value) => value !== tag)
                : [...selected, tag],
            )
          }
        />
      </PopoverPopup>
    </Popover>
  );
}

export function ThreadTagsDialog({
  threads,
  thread,
  onClose,
}: {
  threads: readonly EnvironmentThreadShell[];
  thread: EnvironmentThreadShell;
  onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, id: threadId } = thread;
  const hidden = useAtomValue(serverEnvironment.hiddenThreadTagsAtom(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = thread.source.tags ?? [];
  const toggle = async (tag: string) => {
    if (saving || !allowed || hidden?.includes(tag) || !validTag(tag)) return;
    setSaving(true);
    const result = await setTag({
      environmentId,
      input: { threadId, tag, tagged: !selected.includes(tag) },
    });
    setSaving(false);
    setFailed(result._tag === "Failure");
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Tags`}</DialogTitle>
          <DialogDescription>{thread.title}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <TagChoices
            threads={threads}
            selected={selected}
            editing={{ title: thread.title, hidden, disabled: saving || !allowed }}
            onToggle={(tag) => void toggle(tag)}
          />
          {failed ? (
            <p
              role="alert"
              className="mt-2 text-sm text-destructive"
            >{gt`Could not update tags. Try again.`}</p>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
