import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { SquareIcon } from "lucide-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { openSideThread } from "~/lib/sideChatPane";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import {
  currentRun,
  voiceChildren,
  toolActivity,
  excerpt,
  voiceRunState,
} from "../../speech/voiceTasks";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { useLayoutEffect, useRef } from "react";
import * as DateTime from "effect/DateTime";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadShells,
} from "../../state/entities";
import { Button } from "../ui/button";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";

function VoiceTaskRow({
  thread,
  parent,
}: {
  thread: EnvironmentThreadShell;
  parent: ScopedThreadRef;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const stop = useOrchestrationCommand(threadEnvironment.interruptTurn);
  const canStop = useEnvironmentScope(parent.environmentId, AuthOrchestrationOperateScope);
  const main = thread.id === parent.threadId;
  const ref = { ...parent, threadId: thread.id };
  const detail = useQuietThreadProjection(currentRun(thread) || main ? ref : null)?.projection;
  const { active, runId, status } = voiceRunState(thread, detail);
  const activity = toolActivity(detail, runId);
  const label = thread.hasPendingApprovals
    ? gt`Approval required`
    : thread.hasPendingUserInput
      ? gt`Waiting for input`
      : threadRelationshipStatusLabel(status, m);
  const request = detail?.turnItems.findLast(
    (item) =>
      item.runId === runId &&
      (item.type === "approval_request" || item.type === "user_input_request") &&
      item.completedAt === null,
  );
  const title = main
    ? detail?.messages.findLast((message) => message.role === "user" && message.runId === runId)
        ?.text || thread.title
    : thread.title;
  return (
    <li className="space-y-1 py-2">
      <div className="flex items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-medium">
          {main
            ? gt`Main thread`
            : thread.voiceTask?.kind === "web"
              ? gt`Web search`
              : thread.voiceTask?.kind === "research"
                ? gt`Research`
                : gt`Subagent`}
        </span>
        <span
          className={
            thread.hasPendingApprovals || thread.hasPendingUserInput
              ? "text-warning"
              : "text-muted-foreground"
          }
        >
          {label}
        </span>
        {active && canStop ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Stop` + ": " + title}
            onClick={() =>
              void stop({
                environmentId: thread.environmentId,
                input: { threadId: thread.id, runId: active },
              })
            }
          >
            <SquareIcon />
          </Button>
        ) : null}
      </div>
      {main ? (
        <p className="line-clamp-2 wrap-anywhere">{excerpt(title, 140)}</p>
      ) : (
        <button
          type="button"
          className="line-clamp-2 w-full text-left wrap-anywhere text-primary hover:underline"
          {...trigger((intent) =>
            openSideThread({
              panelRef: parent,
              threadRef: ref,
              intent: intent === "primary" ? "panel" : intent,
              navigate: (target) =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(target),
                }),
            }),
          )}
        >
          {title}
        </button>
      )}
      {request?.title ? <p className="line-clamp-2 text-xs">{request.title}</p> : null}
      {activity.length ? (
        <div className="text-xs text-muted-foreground">
          {activity.map(({ id, name, status }) => (
            <div key={id} className="truncate">
              {threadRelationshipStatusLabel(status, m)} · {name}
            </div>
          ))}
        </div>
      ) : null}
    </li>
  );
}

function VoiceTaskList({ parent }: { parent: ScopedThreadRef }) {
  const gt = useGT();
  const main = useQuietThreadShell(parent);
  const children = voiceChildren(useQuietThreadShells(), parent);
  if (!main || (!main.latestRun && !children.length)) return null;
  return (
    <ul
      aria-label={gt`Tasks`}
      className="max-h-2/5 shrink-0 divide-y overflow-y-auto border-b bg-muted/20 px-4 py-1 text-sm"
    >
      <VoiceTaskRow parent={parent} thread={main} />
      {children.map((child) => (
        <VoiceTaskRow key={child.id} parent={parent} thread={child} />
      ))}
    </ul>
  );
}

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
    <div className="flex h-full min-h-0 flex-col">
      <VoiceTaskList parent={threadRef} />
      <h3 className="shrink-0 px-4 pt-3 pb-2 text-xs font-medium text-muted-foreground">{gt`Transcript`}</h3>
      <div
        ref={viewport}
        role="log"
        aria-label={gt`Transcript`}
        className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-4 text-sm select-text"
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
            {gt`ChatGPT receives audio, recent chat context, task status and results. The chat model classifies requests. This chat saves the transcript, not the audio.`}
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
    </div>
  );
}
