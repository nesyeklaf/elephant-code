import type {
  EnvironmentId,
  MessageId,
  OrchestrationV2Command,
  ThreadId,
} from "@t3tools/contracts";
import { createVoiceTasks, excerpt, type VoiceActions } from "../../speech/voiceTasks";
import { useGT } from "gt-react";
import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, useEffect } from "react";
import { readPreparedConnection } from "../../state/session";
import { createVoiceCall, type CallError, type CallPhase } from "../../speech/voiceCall";
import { randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";

type Call = ReturnType<typeof createVoiceCall>;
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

export interface VoiceTarget extends VoiceActions {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  openHistory: () => void;
  record: (
    voice: Extract<OrchestrationV2Command, { type: "thread.call-entry" }>["voice"],
    text: string,
  ) => Promise<boolean>;
}

export function useVoiceCall(target: VoiceTarget | undefined, unavailable: boolean) {
  const gt = useGT();
  const current = useRef<Call | null>(null);
  const [phase, setPhase] = useState<CallPhase | null>(null);
  const [since, setSince] = useState(0);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<CallError | "permissions">();
  const [pending, setPending] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a kept-alive composer must release its microphone when its thread loses focus
  useLayoutEffect(() => {
    if (target?.threadId && target.environmentId) return () => current.current?.close();
    return undefined;
  }, [target?.threadId, target?.environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop capture on host disconnect or loss of permission, even if the media connection survives
  useLayoutEffect(() => {
    if (unavailable) current.current?.close("disconnected");
  }, [unavailable]);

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
    const tasks = createVoiceTasks(target, target, connection, {
      pending: setPending,
      blocked: () => setError("permissions"),
      note: (id, text, status, result) => {
        if (!text) {
          notes.delete(id);
          return;
        }
        const label =
          status === "unsent"
            ? gt`Not sent`
            : status === "uncertain"
              ? gt`Check the chat before retrying your request.`
              : status === "pending"
                ? gt`Pending`
                : excerpt(result ?? "", 240);
        notes.set(id, excerpt(text, 240) + "\n" + label);
      },
    });
    const call = createVoiceCall({
      context: tasks.context,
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
        tasks.close();
        current.current = null;
        if (startedAt && notes.size) {
          const entries = Array.from(notes.values()).join("\n\n");
          save(
            "summary",
            entries.length > 2000 ? entries.slice(0, 1999) + "…" : entries,
            Math.max(0, Date.now() - startedAt),
          );
        }
        setPending(0);
        setSince(0);
        setError(reason);
        setPhase(null);
      },
      delegate: (text, respond) => {
        setError(undefined);
        tasks.delegate(text, respond, writes);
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
    gt`ChatGPT receives audio, recent chat context, task status and results. The chat model classifies requests. This chat saves the transcript, not the audio.`;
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
            {pending > 0 ? (
              <>
                {" "}
                · {gt`Working`} · {pending}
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
