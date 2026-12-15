import { useRouter } from "@tanstack/react-router";
import { ChevronRight, ArrowUpLeft } from "lucide-react";
import { useState, type ReactNode } from "react";
import { EnvironmentId, ThreadId, MessageId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { msg, useMessages } from "gt-react";
import { isElectron } from "../../env";
import { usePrimaryEnvironment } from "../../state/environments";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { ZEITBAUM_NAME } from "../../rightPanelStore";
import { cn } from "../../lib/utils";

const Jump = Schema.Struct({
  thread: ThreadId,
  message: MessageId,
  title: Schema.String,
  label: Schema.String,
});
type Jump = typeof Jump.Type;
const Leaf = Schema.Struct({
  time: Schema.optionalKey(Schema.String),
  heading: Schema.String,
  result: Schema.String,
  end: Schema.optionalKey(Schema.String),
  jump: Jump,
  history: Schema.Array(Schema.Struct({ time: Schema.String, jump: Jump })),
});
type Leaf = typeof Leaf.Type;
const Station = Schema.Struct({
  time: Schema.String,
  topic: Schema.String,
  heading: Schema.String,
  note: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      time: Schema.String,
      text: Schema.String,
      jump: Schema.optionalKey(Jump),
    }),
  ),
  group: Schema.optionalKey(Schema.String),
  children: Schema.Array(Leaf),
  refs: Schema.Array(Leaf),
});
const decodeDay = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      environment: EnvironmentId,
      date: Schema.String,
      summary: Schema.String,
      entries: Schema.Array(
        Schema.Union([
          Station,
          Schema.Struct({ gap: Schema.String }),
          Schema.Struct({ section: Schema.String }),
        ]),
      ),
    }),
  ),
);

// Right-panel contents can remount between threads. Keep reading progress in this window only.
const expanded = new Set<string>();
let scrollTop = 0;
let selection: MessageId | undefined;
function restoreScroll(element: HTMLDivElement | null) {
  if (!element) return;
  element.scrollTop = scrollTop;
  return () => {
    scrollTop = element.scrollTop;
  };
}

function Branch({ id, label, children }: { id: string; label: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(() => expanded.has(id));
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          if (open) expanded.delete(id);
          else expanded.add(id);
          setOpen(!open);
        }}
        className="flex w-full cursor-pointer items-start gap-1.5 rounded-md px-1 py-1.5 text-left hover:bg-accent/60 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
        />
        <span className="min-w-0 flex-1">{label}</span>
      </button>
      {open && (
        <div className="ml-2.5 space-y-1 border-l border-border py-1 pr-1 pl-2.5">{children}</div>
      )}
    </>
  );
}

function Stamp({ children }: { children: ReactNode }) {
  return <span className="font-mono text-2xs text-muted-foreground tabular-nums">{children}</span>;
}

export function Zeitbaum({ environmentId }: { environmentId: EnvironmentId }) {
  const router = useRouter();
  const resolve = useMessages();
  const [chosen, setChosen] = useState(selection);
  const primary = usePrimaryEnvironment();
  const home =
    isElectron && primary?.environmentId === environmentId
      ? primary.serverConfig?.homeDirectory
      : null;
  const file = useProjectFileQuery(
    environmentId,
    home ?? "",
    ".local/share/t3-zeitbaum/day.json",
    !!home,
  );
  const contents = home && !file.error && !file.data?.truncated ? file.data?.contents : undefined;
  const data = contents ? Option.getOrUndefined(decodeDay(contents)) : undefined;
  if (!data || data.environment !== environmentId) {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {file.isPending ? resolve(msg("Loading…")) : resolve(msg("Unavailable"))}
      </p>
    );
  }
  const { environment } = data;
  function source(jump: Jump, result = false) {
    const selected = chosen === jump.message;
    return (
      <button
        type="button"
        data-result={result ? "" : undefined}
        aria-current={selected ? "true" : undefined}
        aria-label={result ? jump.title : jump.label + " · " + jump.title}
        onClick={() => {
          selection = jump.message;
          setChosen(jump.message);
          router.history.push(
            "/" +
              encodeURIComponent(environment) +
              "/" +
              encodeURIComponent(jump.thread) +
              "?message=" +
              encodeURIComponent(jump.message),
          );
        }}
        className={cn(
          "inline-flex max-w-full cursor-pointer items-baseline gap-1 rounded px-1 text-left font-medium hover:underline focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring",
          selected ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-accent",
        )}
      >
        <ArrowUpLeft className="size-3 shrink-0 self-start mt-0.5" />
        <span>{jump.label}</span>
      </button>
    );
  }
  function leaf(item: Leaf, id: string) {
    return (
      <Branch
        key={id}
        id={id}
        label={
          <>
            {item.time && <Stamp>{item.time} </Stamp>}
            <span className="font-medium">{item.heading}</span>
          </>
        }
      >
        <p className="text-muted-foreground">{item.result}</p>
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          {item.end && <Stamp>{item.end}</Stamp>}
          {source(item.jump, true)}
        </div>
        {item.history.map(({ time, jump }) => (
          <div key={jump.message} className="flex items-baseline gap-1">
            <Stamp>{time}</Stamp>
            {source(jump)}
          </div>
        ))}
      </Branch>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col text-foreground">
      <div className="border-b border-border px-4 py-3">
        <div className="text-sm font-semibold">{data.date}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">{data.summary}</div>
      </div>
      <div
        aria-label={ZEITBAUM_NAME}
        role="region"
        ref={restoreScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-1 pb-8 text-sm leading-5 [overflow-anchor:none] [overflow-wrap:anywhere]"
      >
        {data.entries.map((entry, i) => {
          const id = String(i);
          if ("gap" in entry)
            return (
              <p
                key={id}
                className="my-1 border-y border-dashed border-border py-1.5 pl-6 text-xs text-muted-foreground"
              >
                {entry.gap}
              </p>
            );
          if ("section" in entry)
            return (
              <h3
                key={id}
                className="px-1 pt-4 pb-1 text-xs font-semibold tracking-wide text-muted-foreground"
              >
                {entry.section}
              </h3>
            );
          return (
            <div key={id} className="py-1">
              <Branch
                id={id}
                label={
                  <>
                    <span className="flex items-baseline gap-2">
                      <Stamp>{entry.time}</Stamp>
                      <span className="text-xs font-medium text-muted-foreground">
                        {entry.topic}
                      </span>
                    </span>
                    <span className="block font-semibold">{entry.heading}</span>
                    <span className="mt-0.5 block whitespace-pre-line text-muted-foreground">
                      {entry.note}
                    </span>
                  </>
                }
              >
                {entry.items.map(({ time, text, jump }) => (
                  <div key={text} className="flex items-baseline gap-2 py-1">
                    <Stamp>{time}</Stamp>
                    <p className="min-w-0">
                      {text} {jump && source(jump)}
                    </p>
                  </div>
                ))}
                {entry.group && (
                  <Branch
                    id={id + "-children"}
                    label={<span className="font-semibold">{entry.group}</span>}
                  >
                    {entry.children.map((child, n) => leaf(child, id + "-child-" + n))}
                  </Branch>
                )}
                {entry.refs.map((ref, n) => leaf(ref, id + "-ref-" + n))}
              </Branch>
            </div>
          );
        })}
      </div>
    </div>
  );
}
