import type {
  EnvironmentId,
  MessageId,
  OrchestrationV2Command,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useQuietThreadProjection } from "../../state/entities";
import { useGT } from "gt-react";
import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, useEffect } from "react";
import { readPreparedConnection } from "../../state/session";
import { createVoiceCall, type CallError, type CallPhase } from "../../speech/voiceCall";
import { newMessageId, randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";

type Call = ReturnType<typeof createVoiceCall>;
type Task = { messageId: MessageId; text: string; respond: (text: string) => void };

function excerpt(text: string, limit: number) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : clean.slice(0, limit).replace(/\s+\S*$/, "") + "…";
}

function Duration({ since }: { since: number }) {
  const [seconds, setSeconds] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the clock local to the active call
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return (
    <span className="tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

export interface VoiceTarget {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  openHistory: () => void;
  record: (
    voice: Extract<OrchestrationV2Command, { type: "thread.call-entry" }>["voice"],
    text: string,
  ) => Promise<boolean>;
  send: (text: string, messageId: MessageId) => Promise<"sent" | "blocked" | "failed">;
}

export function useVoiceCall(target: VoiceTarget | undefined, unavailable: boolean) {
  const gt = useGT();
  const current = useRef<Call | null>(null);
  const [phase, setPhase] = useState<CallPhase | null>(null);
  const [since, setSince] = useState(0);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<CallError | "permissions">();
  const [tasks, setTasks] = useState<Task[]>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a kept-alive composer must release its microphone when its thread loses focus
  useLayoutEffect(() => {
    if (target?.threadId && target.environmentId) return () => current.current?.close();
    return undefined;
  }, [target?.threadId, target?.environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop capture on host disconnect or loss of permission, even if the media connection survives
  useLayoutEffect(() => {
    if (unavailable) current.current?.close("disconnected");
  }, [unavailable]);

  const projection = useQuietThreadProjection(
    target && tasks.length ? scopeThreadRef(target.environmentId, target.threadId) : null,
  )?.projection;
  const results = tasks.map((task) => {
    const run = projection?.runs.find((r) => r.userMessageId === task.messageId);
    if (!run?.completedAt) return { task, result: undefined, queued: run?.status === "queued" };
    const request = projection?.messages.find((entry) => entry.id === task.messageId);
    if (request?.text !== task.text || request.attachments.length > 0) {
      return { task, result: gt`The task changed. Check the result in the chat.` };
    }
    if (request.runId !== run.id) {
      return { task, result: gt`Added to the current turn. Check the result in the chat.` };
    }
    // A promotion can deliver the queue cancellation before the message moves to the active run.
    if (run.status === "cancelled" && run.startedAt === null) {
      return { task, result: gt`No longer queued. Check the chat for details.` };
    }
    const message = projection?.messages.findLast(
      (entry) => entry.runId === run.id && entry.role === "assistant" && !entry.streaming,
    );
    return {
      task,
      result: run.status === "completed" && message?.text.trim() ? message.text : run.status,
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- send only the matching committed result to the WebRTC peer
  useEffect(() => {
    for (const { task, result } of results) {
      if (result !== undefined) task.respond(result);
    }
  }, [results]);

  function start() {
    if (!target || unavailable || current.current) return;
    const connection = readPreparedConnection(target.environmentId);
    if (!connection) return setError("unavailable");
    setError(undefined);
    setMuted(false);
    setPhase("connecting");
    const notes = new Map<MessageId, string>();
    const record = target.record;
    const callId = randomUUID();
    let startedAt = 0;
    let writes = Promise.resolve(true);
    function save(speaker: "user" | "assistant" | "summary", text: string, offsetMs: number) {
      writes = writes
        .then(async (ok) => {
          const saved = await record({ callId, speaker, offsetMs }, text);
          if (!saved) call.close("dispatch");
          return ok && saved;
        })
        .catch(() => {
          call.close("dispatch");
          return false;
        });
    }
    const call = createVoiceCall({
      transcript: save,
      connection,
      phase: (next) => {
        if (!startedAt) {
          startedAt = Date.now();
          setSince(startedAt);
          target.openHistory();
        }
        setPhase(next);
      },
      end: (reason) => {
        current.current = null;
        if (startedAt && notes.size) {
          const entries = Array.from(notes.values()).join("\n\n");
          save(
            "summary",
            entries.length > 2000 ? entries.slice(0, 1999) + "…" : entries,
            Math.max(0, Date.now() - startedAt),
          );
        }
        setTasks([]);
        setSince(0);
        setError(reason);
        setPhase(null);
      },
      delegate: (text, respond) => {
        setError(undefined);
        const messageId = newMessageId();
        const task = excerpt(text, 240);
        notes.set(messageId, task + "\n" + gt`Not sent`);
        void writes
          .then(async (saved) => {
            if (!saved || current.current !== call) return;
            // The call can end while the server is still acknowledging the dispatch.
            notes.set(messageId, task + "\n" + gt`Check the chat before retrying your request.`);
            const status = await target.send(text, messageId);
            if (current.current !== call) return;
            if (status === "failed") return call.close("dispatch");
            if (status === "blocked") {
              notes.delete(messageId);
              setError("permissions");
              respond(gt`Task not sent. Check the chat mode and permissions.`);
              return;
            }
            notes.set(messageId, task + "\n" + gt`Pending`);
            setTasks((list) => [
              ...list,
              {
                messageId,
                text,
                respond: (result) => {
                  notes.set(messageId, task + "\n" + excerpt(result, 240));
                  respond(result);
                  setTasks((list) => list.filter((task) => task.messageId !== messageId));
                },
              },
            ]);
          })
          .catch(() => call.close("dispatch"));
      },
    });
    current.current = call;
    void call.connect();
  }

  const label = gt`Call Astra`;
  const automatic = gt`Astra sends requests automatically using this chat's permissions.`;
  const disclosure =
    automatic +
    " " +
    gt`ChatGPT receives live audio and results from voice tasks. This chat saves the transcript, not the audio.`;
  return {
    active: phase !== null,
    button: (disabled: boolean) =>
      target && !unavailable && !phase ? (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          aria-description={disclosure}
          title={label + "\n" + disclosure}
          disabled={disabled}
          onClick={start}
        >
          <PhoneIcon />
        </Button>
      ) : null,
    bar: phase ? (
      <>
        {error === "permissions" ? (
          <p
            role="alert"
            className="px-2 pt-1 text-sm"
          >{gt`Task not sent. Check the chat mode and permissions.`}</p>
        ) : null}
        <div className="flex items-center gap-2 px-2 py-1 text-xs">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={target?.openHistory}
          >{gt`Astra`}</Button>
          {since ? <Duration since={since} /> : null}
          <span role="status" className="min-w-0 flex-1 truncate">
            {phase === "connecting"
              ? gt`Connecting…`
              : phase === "speaking"
                ? gt`Speaking`
                : muted
                  ? gt`Muted`
                  : gt`Listening`}
            {results.some(({ result }) => result === undefined) ? (
              <>
                {" "}
                ·{" "}
                {results.some(({ result, queued }) => result === undefined && !queued)
                  ? gt`Working`
                  : gt({ context: "agent status" })`Queued`}
              </>
            ) : null}
          </span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={muted ? gt`Unmute` : gt`Mute`}
            disabled={!since}
            onClick={() => {
              current.current?.mute(!muted);
              setMuted(!muted);
            }}
          >
            {muted ? <MicOffIcon /> : <MicIcon />}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="destructive"
            aria-label={gt`Hang up`}
            onClick={() => current.current?.close()}
          >
            <PhoneOffIcon />
          </Button>
        </div>
      </>
    ) : error && target ? (
      <div role="alert" className="flex items-center gap-2 px-2 py-1 text-xs">
        <span className="flex-1">
          {error === "microphone"
            ? gt`Allow microphone access and try again.`
            : error === "signIn"
              ? gt`Sign in to Codex`
              : error === "dispatch"
                ? gt`Check the chat before retrying your request.`
                : error === "disconnected"
                  ? gt`Call disconnected. Accepted tasks continue.`
                  : gt`Voice unavailable. Check your ChatGPT sign-in and voice access in Codex.`}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Dismiss`}
          onClick={() => setError(undefined)}
        >
          <XIcon />
        </Button>
      </div>
    ) : null,
  };
}
