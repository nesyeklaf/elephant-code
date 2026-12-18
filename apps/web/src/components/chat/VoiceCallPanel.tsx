import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef } from "react";
import * as DateTime from "effect/DateTime";
import { useQuietThreadProjection } from "../../state/entities";
import { Button } from "../ui/button";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";

export function VoiceCallPanel({
  threadRef,
  history,
}: {
  threadRef: ScopedThreadRef;
  history: MessagesTimelineHistoryControls | undefined;
}) {
  const gt = useGT();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const entries =
    projection?.turnItems.flatMap((item) =>
      item.type === "system_notice" && item.voice
        ? [{ id: item.id, ...item.voice, text: item.message, at: item.updatedAt }]
        : [],
    ) ?? [];
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const latest = entries.at(-1)?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the live exchange in view unless the reader scrolled up
  useLayoutEffect(() => {
    const node = viewport.current;
    if (latest && node && follow.current) node.scrollTop = node.scrollHeight;
  }, [latest]);
  return (
    <div
      ref={viewport}
      role="log"
      aria-label={gt`Transcript`}
      className="h-full min-h-0 overflow-y-auto p-4 text-sm select-text"
      onScroll={(event) => {
        const node = event.currentTarget;
        follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 48;
      }}
    >
      {history?.hasMoreHistory ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={history.loading}
          onClick={() => history.onLoadEarlier()}
        >{gt`Load earlier turns`}</Button>
      ) : null}
      {entries.length === 0 ? (
        <p className="text-muted-foreground">
          {gt`Astra sends requests automatically using this chat's permissions.`}{" "}
          {gt`ChatGPT receives live audio and results from voice tasks. This chat saves the transcript, not the audio.`}
        </p>
      ) : null}
      {entries.map((entry, index) => {
        const seconds = Math.floor(entry.offsetMs / 1000);
        return (
          <article key={entry.id} className="mb-4">
            {entries[index - 1]?.callId !== entry.callId ? (
              <div className="mb-4 border-b pb-2 text-xs text-muted-foreground">
                {new Date(DateTime.toEpochMillis(entry.at) - entry.offsetMs).toLocaleString()}
              </div>
            ) : null}
            <div className="mb-1 flex items-center justify-between gap-2 text-xs">
              <span
                className={
                  entry.speaker === "user" ? "font-semibold text-primary" : "font-semibold"
                }
              >
                {entry.speaker === "user"
                  ? gt`You`
                  : entry.speaker === "summary"
                    ? gt`Summary`
                    : gt`Astra`}
              </span>
              <span className="text-muted-foreground tabular-nums">
                {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
              </span>
            </div>
            <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">
              {entry.text}
            </p>
          </article>
        );
      })}
    </div>
  );
}
