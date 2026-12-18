import { startVoiceCall } from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

type Receipt = "STATUS" | "FINAL" | "NOTICE";
export type VoiceReply = (result: string, receipt?: Receipt) => void;

export type CallPhase = "connecting" | "listening" | "speaking";
export type CallError = "microphone" | "unavailable" | "disconnected" | "dispatch" | "signIn";

export function createVoiceCall(options: {
  connection: PreparedConnection;
  phase: (phase: CallPhase) => void;
  end: (error?: CallError) => void;
  transcript: (role: "user" | "assistant", text: string, offsetMs: number) => void;
  context: () => string;
  delegate: (transcript: string, respond: VoiceReply) => void;
}) {
  const abort = new AbortController();
  const audio = new Audio();
  const seen = new Set<string>();
  let peer: RTCPeerConnection | undefined;
  let microphone: MediaStreamTrack | undefined;
  let channel: RTCDataChannel | undefined;
  let connected = false;
  const utterances = new Map<string, string>();
  const handoffs = new Map<string, { itemId: string; timer: ReturnType<typeof setTimeout> }>();
  const delivered = new Set<string>();
  const turns = new Set<string>();
  const timer = setTimeout(() => close("unavailable"), 35000);

  function close(error?: CallError) {
    if (abort.signal.aborted) return;
    abort.abort();
    clearTimeout(timer);
    for (const pending of handoffs.values()) clearTimeout(pending.timer);
    handoffs.clear();
    microphone?.stop();
    channel?.close();
    peer?.close();
    audio.pause();
    audio.srcObject = null;
    window.removeEventListener("pagehide", leave);
    options.end(error);
  }
  const leave = () => close();
  const disconnected = () => close(connected ? "disconnected" : "unavailable");

  let lastContext = "";
  function syncContext() {
    if (!connected || channel?.readyState !== "open") return;
    const context = options.context();
    if (!context || lastContext === context) return;
    lastContext = context;
    channel.send(
      JSON.stringify({
        type: "session.context.append",
        content: [{ type: "input_text", text: context }],
      }),
    );
  }

  function respond(itemId: string, result: string, receipt: Receipt = "FINAL") {
    if (abort.signal.aborted || channel?.readyState !== "open") return;
    channel.send(
      JSON.stringify({
        type: "delegation.context.append",
        delegation_item_id: itemId,
        content: [{ type: "input_text", text: receipt + ": " + result.slice(0, 4000) }],
      }),
    );
  }

  // Both arrival orders occur. A single utterance may have multiple distinct handoff IDs.
  function deliver(id: string) {
    const pending = handoffs.get(id);
    const transcript = utterances.get(id);
    if (!pending || transcript === undefined) return;
    clearTimeout(pending.timer);
    delivered.add(id);
    utterances.delete(id);
    handoffs.delete(id);
    if (!transcript)
      return respond(pending.itemId, "No complete utterance. Nothing sent.", "NOTICE");
    let finished = false;
    options.delegate(transcript, (result, receipt = "FINAL") => {
      if (finished) return;
      finished = receipt !== "STATUS";
      respond(pending.itemId, result, receipt);
    });
  }

  function receive(event: MessageEvent<string>) {
    if (abort.signal.aborted) return;
    try {
      const { type, item, turn } = JSON.parse(event.data);
      if (type === "session.started" && !connected) {
        connected = true;
        clearTimeout(timer);
        options.phase("listening");
        syncContext();
        if (microphone) microphone.enabled = true;
      } else if ((type === "error" && !connected) || type === "session.closed") {
        disconnected();
      } else if (connected && type === "turn.created") {
        if (turn?.role === "user") syncContext();
        options.phase(turn?.role === "assistant" ? "speaking" : "listening");
      } else if (
        connected &&
        type === "turn.done" &&
        (turn?.role === "assistant" || turn?.role === "user")
      ) {
        const offset = turn.start_ms;
        const id = typeof turn.id === "string" && turn.id ? turn.id : null;
        const key = turn.role + ":" + (id ?? offset);
        const text = typeof turn.transcript === "string" ? turn.transcript.trim() : "";
        if (!turns.has(key)) {
          turns.add(key);
          const valid = text && Number.isSafeInteger(offset) && offset >= 0;
          if (valid) options.transcript(turn.role, text, offset);
          if (turn.role === "user" && id && !delivered.has(id)) {
            utterances.set(id, valid ? text : "");
            deliver(id);
          }
        }
        if (turn.role === "assistant") options.phase("listening");
      } else if (connected && type === "delegation.created" && item?.target === "client") {
        const id = item.user_bidi_turn_id;
        const itemId = item.id;
        if (typeof itemId !== "string" || !itemId || seen.has(itemId)) return;
        seen.add(itemId);
        if (typeof id !== "string" || !id)
          return respond(itemId, "Missing utterance ID. Nothing sent.", "NOTICE");
        if (delivered.has(id) || handoffs.has(id))
          return respond(
            itemId,
            "Duplicate request. No additional action. Do not repeat the result.",
            "NOTICE",
          );
        const timeout = setTimeout(() => {
          handoffs.delete(id);
          delivered.add(id);
          respond(itemId, "Missing final utterance. Nothing sent.", "NOTICE");
        }, 30000);
        handoffs.set(id, { itemId, timer: timeout });
        deliver(id);
      }
    } catch {
      return;
    }
  }

  async function connect() {
    window.addEventListener("pagehide", leave);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true },
      });
      if (abort.signal.aborted) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const track = stream.getAudioTracks()[0];
      if (!track) return close("microphone");
      microphone = track;
      track.enabled = false;
      track.onended = () => close("microphone");
      const pc = new RTCPeerConnection();
      peer = pc;
      pc.addTrack(track, stream);
      pc.onconnectionstatechange = () => {
        if (["disconnected", "failed", "closed"].includes(pc.connectionState)) disconnected();
      };
      pc.ontrack = (event) => {
        audio.srcObject = new MediaStream([event.track]);
        void audio.play().catch(disconnected);
      };
      channel = pc.createDataChannel("oai-events");
      channel.onmessage = receive;
      channel.onclose = disconnected;
      channel.onerror = disconnected;
      await pc.setLocalDescription(await pc.createOffer());
      if (!pc.localDescription || abort.signal.aborted) return disconnected();
      const response = await runEnvironmentSpeech(
        startVoiceCall(options.connection, pc.localDescription.sdp),
        { signal: abort.signal },
      );
      if (!response) return close("signIn");
      if (!abort.signal.aborted)
        await pc.setRemoteDescription({ type: "answer", sdp: response.answer });
    } catch {
      if (!microphone) close("microphone");
      else disconnected();
    }
  }
  return {
    connect,
    close,
    mute(muted: boolean) {
      if (connected && microphone) microphone.enabled = !muted;
    },
  };
}
