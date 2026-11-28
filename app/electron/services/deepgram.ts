import { EventEmitter } from "node:events"
import WebSocket from "ws"
import type { TranscriptEvent } from "../../shared/types"
import { t } from "../../shared/i18n"

export interface DeepgramOptions {
  /** Decrypted API key read only by Electron's main process. */
  apiKey: string
  language: string
  sampleRate?: number
}

const KEEP_ALIVE_MS = 8000
const OPEN_TIMEOUT_MS = 15000

/**
 * Direct Deepgram live transcription. The API key is only used in Electron's main process.
 * The recording session owns reconnect behavior.
 *
 * Events: "open", "close" (code, reason), "error" (Error), "transcript" (TranscriptEvent)
 */
export class DeepgramSocket extends EventEmitter {
  private ws: WebSocket | null = null
  private keepAlive: NodeJS.Timeout | null = null
  private closedByUs = false

  constructor(private readonly opts: DeepgramOptions) {
    super()
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  connect(): Promise<void> {
    const params = new URLSearchParams({
      language: this.opts.language,
      model: "nova-3",
      encoding: "linear16",
      sample_rate: String(this.opts.sampleRate ?? 16000),
      channels: "1",
      interim_results: "true",
      punctuate: "true",
      smart_format: "true",
      endpointing: "300",
      vad_events: "true",
      diarize: "true"
    })
    if (!this.opts.apiKey) throw new Error(t("Add your Deepgram API key in Settings to use live transcription."))
    const ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
      headers: { Authorization: `Token ${this.opts.apiKey}` },
      handshakeTimeout: OPEN_TIMEOUT_MS,
      maxPayload: 1024 * 1024
    })
    this.ws = ws

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(t("Deepgram did not answer in time. Check your connection and API key.")))
        ws.terminate()
      }, OPEN_TIMEOUT_MS)

      ws.once("open", () => {
        clearTimeout(timer)
        this.startKeepAlive()
        this.emit("open")
        resolve()
      })
      ws.on("message", (data) => {
        const event = parseDeepgramMessage(data.toString())
        if (event) this.emit("transcript", event)
      })
      ws.on("error", (err) => {
        clearTimeout(timer)
        this.emit("error", describeSocketError(err))
        reject(err)
      })
      ws.on("close", (code, reason) => {
        clearTimeout(timer)
        this.stopKeepAlive()
        this.emit("close", code, reason.toString(), this.closedByUs)
      })
      ws.on("unexpected-response", (_req, res) => {
        clearTimeout(timer)
        const err = new Error(
          res.statusCode === 401
            ? t("Deepgram rejected the API key. Check the key in Settings.")
            : res.statusCode === 429
              ? t("Deepgram rejected the connection because its account or usage limit was reached.")
              : t("Deepgram refused the connection (HTTP {status}). Check the API key, project and usage limits.", { status: res.statusCode ?? "" })
        )
        this.emit("error", err)
        reject(err)
      })
    })
  }

  sendAudio(pcm16: Buffer | ArrayBuffer | Uint8Array): void {
    if (!this.isOpen) return
    const buffer = Buffer.isBuffer(pcm16) ? pcm16 : Buffer.from(pcm16 instanceof Uint8Array ? pcm16 : new Uint8Array(pcm16))
    this.ws!.send(buffer)
  }

  close(): void {
    this.closedByUs = true
    this.stopKeepAlive()
    const ws = this.ws
    if (!ws) return
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: "CloseStream" }))
      } catch {
        /* socket already going away */
      }
      setTimeout(() => ws.terminate(), 500)
    } else {
      ws.terminate()
    }
  }

  private startKeepAlive(): void {
    this.stopKeepAlive()
    this.keepAlive = setInterval(() => {
      if (this.isOpen) this.ws!.send(JSON.stringify({ type: "KeepAlive" }))
    }, KEEP_ALIVE_MS)
  }

  private stopKeepAlive(): void {
    if (this.keepAlive) clearInterval(this.keepAlive)
    this.keepAlive = null
  }
}

/** Transcribe a completed push-to-talk recording through Deepgram's prerecorded endpoint. */
export async function deepgramTranscribe(
  audioBase64: string,
  mimeType: string,
  apiKey: string,
  language = "en"
): Promise<string> {
  if (!apiKey) throw new Error(t("Add your Deepgram API key in Settings to use voice chat."));
  if (!audioBase64 || audioBase64.length > 14 * 1024 * 1024) {
    throw new Error(t("The voice recording is empty or too large. Keep recordings under 60 seconds."));
  }
  const mediaType = mimeType.split(";")[0].trim().toLowerCase();
  if (!/^audio\/(webm|ogg|wav|mpeg|mp4|x-wav|flac|aac)$/.test(mediaType)) {
    throw new Error(t("This audio format is not supported. Try recording again."));
  }
  const bytes = Buffer.from(audioBase64, "base64");
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) {
    throw new Error(t("The voice recording is empty or too large. Keep recordings under 60 seconds."));
  }
  const query = new URLSearchParams({ model: "nova-3", language, smart_format: "true", punctuate: "true" });
  const response = await fetch("https://api.deepgram.com/v1/listen?" + query.toString(), {
    method: "POST",
    headers: { Authorization: "Token " + apiKey, "Content-Type": mediaType },
    body: bytes,
    signal: AbortSignal.timeout(60_000)
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const message = response.status === 401 || response.status === 403
      ? t("Deepgram rejected the API key. Check the key in Settings.")
      : response.status === 402 || response.status === 429
        ? t("Deepgram transcription is unavailable because the account has insufficient balance or has reached a usage limit.")
        : t("Deepgram transcription failed (HTTP {status}): {detail}", { status: response.status, detail: detail.slice(0, 180) });
    throw new Error(message);
  }
  const payload = await response.json() as {
    results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> }
  };
  const transcript = payload.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? "";
  if (!transcript) throw new Error(t("No speech was detected. Hold the microphone button and try again."));
  return transcript;
}

/** Synthesize spoken output with Deepgram Aura; returns MP3 bytes as base64 for a renderer audio element. */
export async function deepgramSpeak(text: string, apiKey: string, voice = "aura-2-thalia-en"): Promise<string> {
  const trimmed = text.trim()
  if (!trimmed) throw new Error(t("There is no answer to read aloud."))
  if (!apiKey) throw new Error(t("Add your Deepgram API key in Settings to enable read-aloud."))
  if (trimmed.length > 5000) throw new Error(t("That answer is too long to read aloud."))
  const response = await fetch("https://api.deepgram.com/v1/speak?model=" + encodeURIComponent(voice) + "&encoding=mp3", {
    method: "POST",
    headers: { Authorization: "Token " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ text: trimmed }),
    signal: AbortSignal.timeout(45_000)
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => "")
    const message = response.status === 401 || response.status === 403
      ? t("Deepgram rejected the API key. Check the key in Settings.")
      : response.status === 402 || response.status === 429
        ? t("Deepgram TTS is unavailable because the account has insufficient balance or has reached a usage limit.")
        : t("Deepgram speech generation failed (HTTP {status}): {detail}", { status: response.status, detail: detail.slice(0, 180) })
    throw new Error(message)
  }
  return Buffer.from(await response.arrayBuffer()).toString("base64")
}
/** Extract a transcript event from a Deepgram `Results` message (relayed verbatim). */
export function parseDeepgramMessage(raw: string): TranscriptEvent | null {
  let msg: any
  try {
    msg = JSON.parse(raw)
  } catch {
    return null
  }
  if (msg?.type !== "Results") return null
  const alt = msg.channel?.alternatives?.[0]
  const text = typeof alt?.transcript === "string" ? alt.transcript.trim() : ""
  if (!text) return null
  const firstSpeaker = alt.words?.find((w: { speaker?: number }) => typeof w.speaker === "number")?.speaker
  return {
    text,
    isFinal: Boolean(msg.is_final),
    speechFinal: Boolean(msg.speech_final),
    confidence: Number(alt.confidence ?? 0),
    speaker: typeof firstSpeaker === "number" ? firstSpeaker : null
  }
}

function describeSocketError(err: Error & { code?: string }): Error {
  if (["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ETIMEDOUT"].includes(err.code ?? "")) {
    return new Error(t("Cannot reach Deepgram. Check your internet connection."))
  }
  return err
}
