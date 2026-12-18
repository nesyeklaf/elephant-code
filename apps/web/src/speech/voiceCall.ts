import { startVoiceCall } from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

export type CallPhase = "connecting" | "listening" | "speaking";
export type CallError = "microphone" | "unavailable" | "disconnected" | "dispatch" | "signIn";

export function createVoiceCall(options: {
  connection: PreparedConnection;
  phase: (phase: CallPhase) => void;
  end: (error?: CallError) => void;
  transcript: (role: "user" | "assistant", text: string, offsetMs: number) => void;
  delegate: (text: string, respond: (result: string) => void) => void;
}) {
  const abort = new AbortController();
  const audio = new Audio();
  const seen = new Set<string>();
  let peer: RTCPeerConnection | undefined;
  let microphone: MediaStreamTrack | undefined;
  let channel: RTCDataChannel | undefined;
  let connected = false;
  let speakingUser = false;
  const waiting: Array<() => void> = [];
  const turns = new Set<string>();
  const timer = setTimeout(() => close("unavailable"), 35000);

  function close(error?: CallError) {
    if (abort.signal.aborted) return;
    abort.abort();
    clearTimeout(timer);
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

  function receive(event: MessageEvent<string>) {
    if (abort.signal.aborted) return;
    try {
      const { type, item, turn } = JSON.parse(event.data);
      if (type === "session.started" && !connected) {
        connected = true;
        clearTimeout(timer);
        options.phase("listening");
        if (microphone) microphone.enabled = true;
      } else if ((type === "error" && !connected) || type === "session.closed") {
        disconnected();
      } else if (connected && type === "turn.created") {
        if (turn?.role === "user") speakingUser = true;
        options.phase(turn?.role === "assistant" ? "speaking" : "listening");
      } else if (
        connected &&
        type === "turn.done" &&
        (turn?.role === "assistant" || turn?.role === "user")
      ) {
        const offset = turn.start_ms;
        const id = turn.role + ":" + offset;
        const text = typeof turn.transcript === "string" ? turn.transcript.trim() : "";
        if (text && Number.isSafeInteger(offset) && offset >= 0 && !turns.has(id)) {
          turns.add(id);
          options.transcript(turn.role, text, offset);
        }
        if (turn.role === "user") {
          speakingUser = false;
          for (const send of waiting.splice(0)) send();
        } else options.phase("listening");
      } else if (
        connected &&
        type === "delegation.created" &&
        item?.target === "client" &&
        Array.isArray(item.content)
      ) {
        const key = item.id;
        if (typeof key !== "string" || !key || seen.has(key)) return;
        const text = item.content
          .flatMap((part: { type: string; text?: string }) =>
            part?.type === "input_text" && typeof part.text === "string" ? [part.text] : [],
          )
          .join("\n")
          .trim();
        if (!text) return;
        seen.add(key);
        let delivered = false;
        const send = () =>
          options.delegate(text, (result) => {
            if (delivered || channel?.readyState !== "open") return;
            delivered = true;
            channel.send(
              JSON.stringify({
                type: "delegation.context.append",
                delegation_item_id: item.id,
                content: [{ type: "input_text", text: "FINAL: " + result.slice(0, 4000) }],
              }),
            );
          });
        // A handoff can arrive before the utterance that supplies its context is final.
        if (speakingUser) waiting.push(send);
        else send();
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
