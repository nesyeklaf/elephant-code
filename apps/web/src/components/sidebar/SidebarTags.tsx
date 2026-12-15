import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, ThreadTag } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { CheckIcon, PlusIcon, ListFilterIcon, TagsIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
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
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const SavedTags = Schema.Array(ThreadTag);
const validTag = Schema.is(ThreadTag);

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
          {visible.map((tag) => (
            <div key={tag} className="flex items-center gap-1">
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
                <span className="truncate" dir="auto">
                  {tag}
                </span>
              </button>
              {!editing && saved.includes(tag) ? (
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
              ) : null}
            </div>
          ))}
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
