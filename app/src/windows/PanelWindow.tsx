import { useEffect, useRef, useState } from "react"
import { Camera, Check, Copy, Eraser, FolderOpen, ImagePlus, KeyRound, MessageSquareReply, Mic, SendHorizontal, Volume2, X } from "lucide-react"
import {
  ANSWER_LENGTHS,
  AUDIO_SOURCE_LABELS,
  AUTO_ANSWER_LABELS,
  LANGUAGES,
  OWN_KEY_PRESETS,
  TRANSCRIPTION_ENGINE_LABELS,
  segmentLabel,
  type AnswerLength,
  type AudioSource,
  type AutoAnswerMode,
  type ChatChunk,
  type ChatMessage,
  type LanguageCode,
  type OwnKeyView,
  type PanelTab,
  type SettingsView,
  type TranscriptionEngine,
} from "@shared/types"
import { t } from "@shared/i18n"
import { api, shortcutLabel } from "@/lib/api"
import { useAudioCapture, useLiveTranscript, type Interim, type TranscriptLine } from "@/lib/capture"
import { useEvent, useSessionState, useSettings } from "@/lib/hooks"
import { listAudioInputs, type AudioInputDevice, type AudioLevels } from "@/lib/audio"
import { cn, copyText } from "@/lib/utils"
import { markdownToPlain } from "@/lib/plain-text"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/fields"
import { Markdown } from "@/components/Markdown"
import { buildPracticeQuestionPrompt, buildPracticeReviewPrompt, type PracticeQuestionType } from "@/lib/interview-practice"

/**
 * The panel attached under the toolbar: answers, live transcript and local settings.
 * It owns audio capture, which keeps running on every tab and while hidden.
 */
export function PanelWindow() {
  const session = useSessionState()
  const [settings, update] = useSettings()
  const [tab, setTab] = useState<PanelTab>("answers")
  const capture = useAudioCapture(session)
  const transcript = useLiveTranscript(session)

  useEffect(() => {
    void api.invoke("windows:state").then((s) => setTab(s.panelTab))
  }, [])
  useEvent("panel:tab", setTab)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void api.invoke("windows:hide", "chat")
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const choose = (next: PanelTab) => {
    setTab(next)
    void api.invoke("panel:set-tab", next)
  }
  // Direct provider credentials replace all account and subscription checks.
  const autoAllowed = Boolean(settings?.ownKey)
  const handsFree = autoAllowed && settings ? settings.autoAnswer !== "off" : false
  const dragToolbar = useDragToolbar()

  return (
    <div className="flex h-screen w-full flex-col p-1">
      <div className="glass flex h-full w-full flex-col overflow-hidden">
        <header {...dragToolbar} className="flex h-9 shrink-0 cursor-grab select-none items-center gap-1 border-b border-white/10 pl-1 pr-1">
          <div className="no-drag flex items-center rounded-md bg-white/[0.04] p-0.5">
            <TabButton active={tab === "answers"} onClick={() => choose("answers")}>{t("Answers")}</TabButton>
            <TabButton active={tab === "transcript"} onClick={() => choose("transcript")}>
              {t("Transcript")}
              {session.status === "recording" && <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-rose-400" />}
            </TabButton>
            <TabButton active={tab === "settings"} onClick={() => choose("settings")}>{t("Settings")}</TabButton>
          </div>
          <div className="no-drag ml-auto flex items-center gap-0.5">
            {tab === "answers" ? (
              <button
                type="button"
                disabled={!autoAllowed}
                onClick={() => update({ autoAnswer: handsFree ? "off" : "questions" })}
                title={handsFree ? t("Questions heard in the meeting are answered automatically. Click to turn off.") : t("Click to answer questions from the meeting automatically.")}
                className={cn(
                  "h-6 rounded-full px-2 text-[11px] font-medium transition-colors",
                  handsFree ? "bg-sky-500/80 text-white hover:bg-sky-400/80" : "text-white/55 hover:bg-white/10 hover:text-white"
                )}
              >
                {handsFree ? t("Auto-answer on") : t("Auto-answer off")}
              </button>
            ) : tab === "transcript" ? (
              <Levels levels={capture.levels} />
            ) : null}
            <Button variant="ghost" size="icon-sm" className="h-7 w-7" onClick={() => api.invoke("windows:hide", "chat")} title={t("Close (Esc)")}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </header>
        {settings && settings.shortcutConflicts.length > 0 && (
          <div className="flex items-center gap-2 border-b border-amber-400/20 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200">
            <span className="min-w-0 flex-1 truncate">
              {t("Another app already uses {keys}. Change the shortcut in your operating system settings.", { keys: settings.shortcutConflicts.map((a) => shortcutLabel(settings.shortcuts[a])).join(", ") })}
            </span>
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Both tabs stay mounted: a reply keeps streaming and scroll positions survive tab switches. */}
            <div className={cn("min-h-0 flex-1 flex-col", tab === "answers" ? "flex" : "hidden")}>
              <Answers listening={session.status !== "idle"} handsFree={handsFree} autoAllowed={autoAllowed} />
            </div>
            <div className={cn("min-h-0 flex-1 flex-col", tab === "transcript" ? "flex" : "hidden")}>
              <Transcript
                status={session.status}
                connected={session.connected}
                source={session.audioSource}
                notice={capture.error ?? session.notice ?? capture.warnings[0] ?? null}
                lines={transcript.lines}
                interim={transcript.interim}
                onSource={(s) => void update({ audioSource: s })}
                deviceId={settings?.audioDeviceId ?? ""}
                onDevice={(id) => void update({ audioDeviceId: id })}
              />
            </div>
            {tab === "settings" && settings && <SettingsTab settings={settings} update={update} autoAllowed={autoAllowed} />}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The panel hangs under the toolbar and can't be moved on its own: dragging the header's empty space moves the
 * toolbar, and the panel follows. One move per animation frame; offsets are from where the pointer went down.
 */
function useDragToolbar() {
  const drag = useRef<{ x: number; y: number; dx: number; dy: number; frame: number } | null>(null)
  const end = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    cancelAnimationFrame(d.frame)
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    void api.invoke("windows:drag", { phase: "move", dx: d.dx, dy: d.dy }).then(() => api.invoke("windows:drag", { phase: "end", dx: 0, dy: 0 }))
  }
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("button, select, input, a, label")) return
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { x: e.screenX, y: e.screenY, dx: 0, dy: 0, frame: 0 }
      void api.invoke("windows:drag", { phase: "start", dx: 0, dy: 0 })
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const d = drag.current
      if (!d) return
      d.dx = e.screenX - d.x
      d.dy = e.screenY - d.y
      if (d.frame) return
      d.frame = requestAnimationFrame(() => {
        d.frame = 0
        if (drag.current === d) void api.invoke("windows:drag", { phase: "move", dx: d.dx, dy: d.dy })
      })
    },
    onPointerUp: end,
    onPointerCancel: end
  }
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-6 items-center rounded px-2.5 text-[12px] font-medium transition-colors",
        active ? "bg-white/[0.12] text-white shadow-sm" : "text-white/50 hover:text-white/80"
      )}
    >
      {children}
    </button>
  )
}

function Answers({ listening, handsFree, autoAllowed }: { listening: boolean; handsFree: boolean; autoAllowed: boolean }) {
  const [history, setHistory] = useState<ChatMessage[]>([])
  const [stream, setStream] = useState<ChatChunk | null>(null)
  const [busy, setBusy] = useState(false)
  const [input, setInput] = useState("")
  const [heard, setHeard] = useState<string | null>(null)
  const [voiceRecording, setVoiceRecording] = useState(false)
  const [voiceSending, setVoiceSending] = useState(false)
  const [voiceError, setVoiceError] = useState<string | null>(null)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [cameraBusy, setCameraBusy] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const voiceRecorderRef = useRef<MediaRecorder | null>(null)
  const voiceHeldRef = useRef(false)
  const voiceStreamRef = useRef<MediaStream | null>(null)
  const voiceChunksRef = useRef<Blob[]>([])
  const voiceReplyNextRef = useRef(false)
  const speechPlayerRef = useRef<HTMLAudioElement | null>(null)
  const cameraStreamRef = useRef<MediaStream | null>(null)

  useEffect(() => {
    void api.invoke("chat:history").then(setHistory)
    void api.invoke("session:last-utterance").then((u) => setHeard(u?.text ?? null))
    inputRef.current?.focus()
  }, [])
  useEvent("chat:message", (m) => {
    setHistory((h) => [...h, m])
    setStream(null)
    if (m.role === "assistant" && m.kind === "text" && voiceReplyNextRef.current) {
      voiceReplyNextRef.current = false
      void (async () => {
        try {
          const audioBase64 = await api.invoke("audio:speak", markdownToPlain(m.text))
          speechPlayerRef.current?.pause()
          const player = new Audio("data:audio/mpeg;base64," + audioBase64)
          speechPlayerRef.current = player
          await player.play()
        } catch (err) {
          setVoiceError(invokeError(err))
        }
      })()
    }
    if (m.role === "assistant" && m.kind === "error") voiceReplyNextRef.current = false
  })
  useEvent("chat:chunk", (c) => setStream((s) => (s && s.id === c.id ? { id: c.id, text: s.text + c.text } : c)))
  useEvent("chat:busy", setBusy)
  useEvent("chat:cleared", () => {
    setHistory([])
    setStream(null)
  })
  useEvent("session:utterance", (u) => setHeard(u.text))
  useEvent("session:state", (s) => {
    if (s.status === "idle") setHeard(null)
  })
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [history.length, stream?.text.length])

  const send = (text: string) => {
    if (!text.trim() || busy) return
    setInput("")
    void api.invoke("chat:send", text)
    inputRef.current?.focus()
  }

  const stopCamera = () => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop())
    cameraStreamRef.current = null
    setCameraOpen(false)
  }

  const sendImageBlob = async (blob: Blob, prompt = "Describe this image. Read any visible text and explain the important details.") => {
    if (busy) return
    setVoiceError(null)
    setCameraBusy(true)
    try {
      const jpeg = await compressImage(blob)
      if (jpeg.size > 5 * 1024 * 1024) throw new Error("Image is too large after compression. Choose a smaller image.")
      const imageBase64 = await blobToBase64(jpeg)
      await api.invoke("chat:image", { imageBase64, prompt })
    } catch (err) {
      setVoiceError(invokeError(err))
    } finally {
      setCameraBusy(false)
    }
  }

  const startCamera = async () => {
    if (cameraOpen) return
    setVoiceError(null)
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is not available in this app.")
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      })
      cameraStreamRef.current = stream
      setCameraOpen(true)
    } catch (err) {
      setVoiceError(invokeError(err))
    }
  }

  const captureCamera = async () => {
    const video = videoRef.current
    if (!video || !video.videoWidth || !video.videoHeight) {
      setVoiceError("The camera is still starting. Try again in a moment.")
      return
    }
    const canvas = document.createElement("canvas")
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight))
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    const context = canvas.getContext("2d")
    if (!context) {
      setVoiceError("Could not capture a frame from the camera.")
      return
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82))
    stopCamera()
    if (blob) await sendImageBlob(blob)
    else setVoiceError("Could not create the camera photo.")
  }

  const startVoice = async () => {
    if (busy || voiceRecording || voiceSending) return
    voiceHeldRef.current = true
    setVoiceError(null)
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Microphone recording is not supported on this device.")
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      })
      if (!voiceHeldRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      voiceStreamRef.current = stream
      voiceChunksRef.current = []
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/ogg;codecs=opus") ? "audio/ogg;codecs=opus" : ""
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      voiceRecorderRef.current = recorder
      recorder.ondataavailable = (event) => {
        if (event.data.size) voiceChunksRef.current.push(event.data)
      }
      recorder.onerror = () => setVoiceError("Microphone recording failed. Check your microphone permissions.")
      recorder.onstop = () => {
        const blob = new Blob(voiceChunksRef.current, { type: recorder.mimeType || "audio/webm" })
        voiceChunksRef.current = []
        voiceStreamRef.current?.getTracks().forEach((track) => track.stop())
        voiceStreamRef.current = null
        voiceRecorderRef.current = null
        setVoiceRecording(false)
        if (!blob.size) return
        if (blob.size > 10 * 1024 * 1024) {
          setVoiceError("That recording is too long. Keep voice messages under 60 seconds.")
          return
        }
        setVoiceSending(true)
        voiceReplyNextRef.current = true
        void blobToBase64(blob)
          .then((audioBase64) => api.invoke("chat:voice", { audioBase64, mimeType: blob.type || "audio/webm" }))
          .then(() => setVoiceError(null))
          .catch((err) => {
            voiceReplyNextRef.current = false
            setVoiceError(invokeError(err))
          })
          .finally(() => setVoiceSending(false))
      }
      recorder.start()
      setVoiceRecording(true)
    } catch (err) {
      voiceStreamRef.current?.getTracks().forEach((track) => track.stop())
      voiceStreamRef.current = null
      setVoiceError(invokeError(err))
    }
  }

  const stopVoice = () => {
    voiceHeldRef.current = false
    const recorder = voiceRecorderRef.current
    if (recorder && recorder.state !== "inactive") recorder.stop()
  }

  const startVoiceRef = useRef(startVoice)
  const stopVoiceRef = useRef(stopVoice)
  startVoiceRef.current = startVoice
  stopVoiceRef.current = stopVoice

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.code === "KeyL" && !event.repeat) {
        event.preventDefault()
        void startVoiceRef.current()
      }
    }
    const keyUp = (event: KeyboardEvent) => {
      if (event.code === "KeyL" || event.key === "Control") stopVoiceRef.current()
    }
    const blur = () => stopVoiceRef.current()
    window.addEventListener("keydown", keyDown)
    window.addEventListener("keyup", keyUp)
    window.addEventListener("blur", blur)
    return () => {
      window.removeEventListener("keydown", keyDown)
      window.removeEventListener("keyup", keyUp)
      window.removeEventListener("blur", blur)
      stopVoiceRef.current()
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop())
      speechPlayerRef.current?.pause()
    }
  }, [])

  useEffect(() => {
    if (cameraOpen && videoRef.current && cameraStreamRef.current) {
      videoRef.current.srcObject = cameraStreamRef.current
      void videoRef.current.play().catch(() => {})
    }
  }, [cameraOpen])

  const onImagePicked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (file) void sendImageBlob(file)
  }

  return (
    <>
      <div ref={listRef} className="scroll min-h-0 flex-1 space-y-1.5 px-2.5 py-2">
        {history.length === 0 && !stream && (
          <p className="px-4 py-6 text-center text-[11.5px] leading-relaxed text-white/45">
            {handsFree
              ? t("Ask anything, or press Listen: questions from the meeting are answered here.")
              : autoAllowed
                ? t("Ask anything. Auto-answer is off.")
                : t("Ask anything, or press Listen and then Answer when a question is heard.")}
          </p>
        )}
        {history.map((m) => <Message key={m.id} message={m} />)}
        {stream && (
          <div className={ANSWER}>
            <Markdown text={stream.text} />
            <span className="ml-0.5 inline-block h-3.5 w-[2px] animate-pulse bg-white/70 align-middle" />
          </div>
        )}
        {busy && !stream && <p className="animate-pulse px-1 text-[11px] text-white/45">{t("Thinking…")}</p>}
      </div>

      {listening && heard && (
        <div className="flex items-center gap-1.5 border-t border-white/10 px-2 py-1">
          <span className="min-w-0 flex-1 truncate text-[11px] text-white/50" title={heard}>
            <span className="mr-1 text-white/35">{t("Heard")}</span>
            {heard}
          </span>
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" disabled={busy} onClick={() => void api.invoke("chat:answer-last")} title={t("Answer the last thing heard")}>
            <MessageSquareReply className="h-3 w-3" /> {t("Answer")}
          </Button>
        </div>
      )}

      {cameraOpen && (
        <div className="border-t border-white/10 bg-black/40 p-2">
          <video ref={videoRef} muted playsInline className="mx-auto max-h-44 w-full rounded-md bg-black object-contain" />
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] text-white/45">Camera preview is active. Capture only when ready.</span>
            <div className="flex gap-1">
              <button type="button" onClick={() => void captureCamera()} disabled={cameraBusy || busy} className="rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50">Capture photo</button>
              <button type="button" onClick={stopCamera} className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] text-white/80">Close</button>
            </div>
          </div>
        </div>
      )}
      {(voiceRecording || voiceSending || voiceError) && (
        <div className="flex items-center gap-2 border-t border-white/10 px-2.5 py-1 text-[10.5px]">
          {voiceRecording ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-400" /> : null}
          <span className={cn("min-w-0 flex-1", voiceError ? "text-amber-200" : "text-white/50")}>
            {voiceError || (voiceRecording ? "Recording — release Ctrl+L or the microphone button to send" : voiceSending ? "Transcribing your voice…" : "")}
          </span>
          {voiceError && <button type="button" className="text-white/45" onClick={() => setVoiceError(null)}>Dismiss</button>}
        </div>
      )}
      <ProviderBar />

      <form
        className="flex items-center gap-1 border-t border-white/10 p-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          send(input)
        }}
      >
        <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={onImagePicked} />
        <button type="button" title="Attach an image" disabled={busy || cameraBusy} onClick={() => imageInputRef.current?.click()} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-white/55 hover:bg-white/10 hover:text-white disabled:opacity-40">
          <ImagePlus className="h-3.5 w-3.5" />
        </button>
        <button type="button" title="Open webcam preview" disabled={busy || cameraBusy || cameraOpen} onClick={() => void startCamera()} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-white/55 hover:bg-white/10 hover:text-white disabled:opacity-40">
          <Camera className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Hold to talk. With Meetingly focused, hold Ctrl+L; release to send."
          disabled={busy || voiceSending}
          onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); void startVoiceRef.current() }}
          onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); stopVoiceRef.current() }}
          onPointerCancel={() => stopVoiceRef.current()}
          className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-md transition-colors disabled:opacity-40", voiceRecording ? "bg-rose-500 text-white" : "text-white/55 hover:bg-white/10 hover:text-white")}
        >
          <Mic className="h-3.5 w-3.5" />
        </button>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
          placeholder={busy ? "Waiting for reply…" : "Type, or hold Ctrl+L to speak"}
          className="h-7 min-w-0 flex-1 rounded-md border border-white/[0.12] bg-white/5 px-2.5 text-[13px] text-white placeholder:text-white/35 focus:border-white/35 focus:outline-none"
        />
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => api.invoke("chat:clear")} title={t("Clear conversation")} disabled={history.length === 0}>
          <Eraser className="h-3.5 w-3.5" />
        </Button>
        <Button type="submit" variant="primary" size="icon-sm" title={t("Send (Enter)")} disabled={busy || !input.trim()}>
          <SendHorizontal className="h-3.5 w-3.5" />
        </Button>
      </form>
    </>
  )
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)))
  }
  return btoa(binary)
}

async function compressImage(source: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(source)
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext("2d")
    if (!context) throw new Error("Could not prepare the selected image.")
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const output = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82))
    if (!output) throw new Error("Could not encode the selected image.")
    return output
  } finally {
    bitmap.close()
  }
}

/** Local provider status and the OpenRouter key editor; no user account is required. */
function ProviderBar() {
  const [settings] = useSettings()
  const [ownKeyForm, setOwnKeyForm] = useState(false)
  useEffect(() => {
    void api.invoke("ownkey:pending").then((pending) => pending && setOwnKeyForm(true))
  }, [])
  useEvent("ownkey:open", () => {
    setOwnKeyForm(true)
    void api.invoke("ownkey:pending")
  })
  if (ownKeyForm) return <OwnKeyForm current={settings?.ownKey ?? null} onClose={() => setOwnKeyForm(false)} />
  return (
    <div className="flex items-center gap-1.5 border-t border-white/10 px-2.5 py-1 text-[11px] text-white/45">
      <KeyRound className="h-3 w-3 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {settings?.ownKey ? t("AI provider ready: {model}", { model: settings.ownKey.model }) : t("Connect your OpenRouter key to enable AI answers.")}
      </span>
      <button type="button" className="font-medium text-sky-300 hover:text-sky-200" onClick={() => setOwnKeyForm(true)}>
        {settings?.ownKey ? t("Change") : t("Set up")}
      </button>
      {settings?.ownKey && (
        <button type="button" className="font-medium text-white/55 hover:text-white" onClick={() => void api.invoke("ownkey:clear").catch(() => {})}>
          {t("Clear")}
        </button>
      )}
    </div>
  )
}

/** IPC rejections arrive as "Error invoking remote method '…': Error: <message>". */
function invokeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
}

/**
 * Answers go straight to OpenRouter. This app does not require an account or Meetingly-hosted AI service.
 * The model list loads from the endpoint when it offers one; Save checks everything with one tiny request.
 */
function OwnKeyForm({ current, onClose }: { current: OwnKeyView | null; onClose: () => void }) {
  const [baseUrl, setBaseUrl] = useState<string>(current?.baseUrl ?? OWN_KEY_PRESETS[0].baseUrl)
  const [key, setKey] = useState("")
  const [model, setModel] = useState(current?.model ?? "openrouter/free")
  const [models, setModels] = useState<string[]>([])
  const [modelsNote, setModelsNote] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const keepsSavedKey = Boolean(current?.hasKey && current.baseUrl === baseUrl.trim().replace(/\/+$/, ""))

  const loadModels = async (url = baseUrl, apiKey = key) => {
    if (!/^https?:\/\/\S+/i.test(url.trim())) return
    setModelsNote(null)
    try {
      const list = await api.invoke("ownkey:models", { baseUrl: url, key: apiKey })
      setModels(list)
      setModelsNote(list.length ? null : t("This endpoint lists no models: type the model name."))
    } catch {
      setModels([])
      setModelsNote(t("Couldn't load the model list: type the model name."))
    }
  }
  useEffect(() => {
    if (current) void loadModels()
  }, [])

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await api.invoke("ownkey:save", { baseUrl, key, model })
      onClose()
    } catch (err) {
      setError(invokeError(err))
    } finally {
      setSaving(false)
    }
  }

  const field = "h-6 min-w-0 rounded border border-white/[0.12] bg-white/5 px-2 text-[11.5px] text-white placeholder:text-white/30 focus:border-white/35 focus:outline-none"
  return (
    <form
      className="border-t border-white/10 bg-white/[0.03] px-2.5 py-2 text-[11.5px] text-white/70"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <KeyRound className="h-3 w-3 text-white/50" />
        <span className="font-medium text-white/90">{t("Use your own API key")}</span>
        <span className="ml-auto flex gap-1">
          {OWN_KEY_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className={cn("rounded px-1.5 py-0.5 text-[10.5px]", baseUrl === p.baseUrl ? "bg-white/15 text-white" : "text-white/50 hover:bg-white/10 hover:text-white")}
              onClick={() => {
                setBaseUrl(p.baseUrl)
                setModels([])
                void loadModels(p.baseUrl)
              }}
            >
              {p.label}
            </button>
          ))}
        </span>
      </div>
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
        <label htmlFor="own-url" className="text-white/50">{t("API address")}</label>
        <input id="own-url" className={field} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => void loadModels()} spellCheck={false} />
        <label htmlFor="own-key" className="text-white/50">{t("API key")}</label>
        <input
          id="own-key"
          type="password"
          className={field}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onBlur={() => void loadModels()}
          placeholder={keepsSavedKey ? t("Saved. Leave empty to keep it.") : t("Not needed for Ollama")}
          autoComplete="off"
        />
        <label htmlFor="own-model" className="text-white/50">{t("Model")}</label>
        <input id="own-model" className={field} value={model} onChange={(e) => setModel(e.target.value)} list="own-models" placeholder={t("Pick or type a model")} spellCheck={false} />
        <datalist id="own-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      {modelsNote && <p className="mt-1 text-[11px] text-white/40">{modelsNote}</p>}
      {error && <p className="selectable mt-1 text-[11px] text-rose-300">{error}</p>}
      <div className="mt-1.5 flex items-center gap-1">
        <span className="min-w-0 flex-1 text-[10.5px] leading-snug text-white/35">{t("Answers go straight to this provider. The key stays on this computer.")}</span>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button type="submit" variant="primary" size="sm" className="h-6 px-2.5 text-[11px]" disabled={saving || !model.trim() || !baseUrl.trim()}>
          {saving ? t("Checking…") : t("Save")}
        </Button>
      </div>
    </form>
  )
}

/** Answer bubbles: deep navy so they stand apart from everything else; what was heard is a quiet line above. */
const ANSWER = "rounded-lg bg-[#132238] px-3 py-2 ring-1 ring-inset ring-sky-300/10"

function Message({ message }: { message: ChatMessage }) {
  const [copied, setCopied] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [speechError, setSpeechError] = useState<string | null>(null)
  if (message.role === "user") {
    if (message.kind === "auto") {
      return (
        <p className="selectable px-1 pt-1 text-[11.5px] leading-snug text-white/55">
          <span className="mr-1.5 text-[10.5px] font-medium text-white/35">{t("Heard")}</span>
          {message.text}
        </p>
      )
    }
    if (message.kind === "image") {
      return (
        <p className="selectable ml-10 flex items-center gap-1.5 rounded-lg bg-white/[0.08] px-3 py-1.5 text-[12.5px] text-white/90">
          <Camera className="h-3.5 w-3.5 shrink-0 text-sky-300" />
          {message.text}
        </p>
      )
    }
    return <p className="selectable ml-10 rounded-lg bg-white/[0.08] px-3 py-1.5 text-[12.5px] text-white/90">{message.text}</p>
  }
  const copy = async () => {
    if (await copyText(markdownToPlain(message.text))) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }
  }
  const readAloud = async () => {
    setSpeaking(true)
    setSpeechError(null)
    try {
      const audioBase64 = await api.invoke("audio:speak", markdownToPlain(message.text))
      const audio = new Audio("data:audio/mpeg;base64," + audioBase64)
      audio.onended = () => setSpeaking(false)
      audio.onerror = () => {
        setSpeaking(false)
        setSpeechError(t("Audio playback failed."))
      }
      await audio.play()
    } catch (err) {
      setSpeaking(false)
      setSpeechError(invokeError(err))
    }
  }
  return (
    <div className={cn("group relative", message.kind === "error" ? "rounded-lg bg-rose-500/15 px-3 py-2 text-rose-200" : ANSWER)}>
      {(message.kind === "screenshot" || message.kind === "image") && <div className="mb-0.5 flex items-center gap-1 text-[10.5px] text-sky-200/50"><Camera className="h-3 w-3" /> {message.kind === "image" ? "Image" : t("Screen")}</div>}
      {message.kind === "error" ? <p className="selectable text-[12.5px]">{message.text}</p> : <Markdown text={message.text} />}
      {message.kind !== "error" && (
        <div className="absolute right-1 top-1 flex items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            onClick={() => void readAloud()}
            disabled={speaking}
            title={t("Read answer aloud with Deepgram")}
            aria-label={t("Read answer aloud")}
            className="rounded p-1 text-white/55 hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            <Volume2 className={cn("h-3 w-3", speaking && "animate-pulse text-sky-300")} />
          </button>
          <button
            type="button"
            onClick={() => void copy()}
            title={t("Copy")}
            className="rounded p-1 text-white/40 hover:bg-white/10 hover:text-white"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-300" /> : <Copy className="h-3 w-3" />}
          </button>
        </div>
      )}
      {speechError && <p className="mt-1 text-[10px] text-amber-200/80">{speechError}</p>}
    </div>
  )
}

interface Turn {
  side: "you" | "them" | "other"
  label: string
  texts: string[]
}

/** Speaker labels stay English as data (the model and saved meetings read them); translate them on screen. */
function speakerText(label: string): string {
  const numbered = label.match(/^Speaker (\d+)$/)
  return numbered ? t("Speaker {n}", { n: numbered[1] }) : t(label)
}

/** Consecutive lines from the same side become one turn, like a chat. */
function toTurns(lines: TranscriptLine[]): Turn[] {
  const turns: Turn[] = []
  for (const l of lines) {
    const side = l.channel ?? "other"
    const label = segmentLabel(l) || ""
    const last = turns[turns.length - 1]
    if (last && last.side === side && last.label === label) last.texts.push(l.text)
    else turns.push({ side, label, texts: [l.text] })
  }
  return turns
}

function Transcript(props: {
  status: string
  connected: boolean
  source: AudioSource
  notice: string | null
  lines: TranscriptLine[]
  interim: Interim
  onSource: (s: AudioSource) => void
  deviceId: string
  onDevice: (id: string) => void
}) {
  const { status, connected, source, notice, lines, interim, onSource, deviceId, onDevice } = props
  const ref = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  const live = [interim.them, interim.you, interim.other].filter(Boolean).join(" ")
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight })
  }, [lines.length, live])

  const turns = toTurns(lines)
  const text = turns.map((turn) => (turn.label ? `${speakerText(turn.label)}: ${turn.texts.join(" ")}` : turn.texts.join(" "))).join("\n")
  const copy = async () => {
    if (await copyText(text)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }
  }

  return (
    <>
      {notice && <div className="mx-2 mt-1.5 rounded-md border border-amber-400/25 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200">{notice}</div>}
      {status === "idle" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <p className="text-[11.5px] text-white/50">{t("The live transcript shows here while listening.")}</p>
          <Button variant="primary" size="sm" onClick={() => void api.invoke("session:start").catch(() => {})}>
            <Mic className="h-3.5 w-3.5" /> {t("Start listening")}
          </Button>
        </div>
      ) : (
        <div ref={ref} className="scroll selectable min-h-0 flex-1 space-y-2 px-2.5 py-2 text-[12.5px] leading-relaxed">
          {turns.map((turn, i) => <TurnView key={i} turn={turn} />)}
          {(["them", "other", "you"] as const).map((side) => {
            const words = interim[side]
            return words ? <TurnView key={`live-${side}`} turn={{ side, label: "", texts: [words] }} live /> : null
          })}
          {!text && !live && <p className="text-white/40">{connected ? t("Listening…") : t("Starting…")}</p>}
        </div>
      )}
      <div className="flex items-center gap-1 border-t border-white/10 p-1.5">
        <Select value={source} onChange={(e) => onSource(e.target.value as AudioSource)} className="h-7 min-w-0 flex-1 bg-black/30 px-2 py-0 text-[11px]" title={t("What to transcribe")}>
          {(Object.keys(AUDIO_SOURCE_LABELS) as AudioSource[]).map((s) => <option key={s} value={s}>{t(AUDIO_SOURCE_LABELS[s])}</option>)}
        </Select>
        {source !== "system" && <MicPicker value={deviceId} onChange={onDevice} />}
        <Button variant="ghost" size="icon-sm" onClick={copy} disabled={!text} title={t("Copy transcript")}>
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
      </div>
    </>
  )
}

const PICK = "h-7 w-[190px] shrink-0 bg-black/30 px-2 py-0 text-[11.5px]"

/** Provider credentials and interview preparation stay on this device. */
function SettingsTab({ settings, update, autoAllowed }: {
  settings: SettingsView
  update: (patch: Partial<SettingsView>) => Promise<void>
  autoAllowed: boolean
}) {
  const [interviewDraft, setInterviewDraft] = useState(settings.interviewDetails)
  const [deepgramDraft, setDeepgramDraft] = useState("")
  const [savingDeepgram, setSavingDeepgram] = useState(false)
  const [importingCv, setImportingCv] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const saveDeepgram = async () => {
    setSavingDeepgram(true)
    setError(null)
    setMessage(null)
    try {
      await api.invoke("deepgram:save-key", deepgramDraft)
      setDeepgramDraft("")
      setMessage(t("Deepgram key saved securely on this device."))
    } catch (err) {
      setError(invokeError(err))
    } finally {
      setSavingDeepgram(false)
    }
  }

  const importCv = async () => {
    setImportingCv(true)
    setError(null)
    setMessage(null)
    try {
      await api.invoke("interview:import-cv")
      setMessage(t("CV profile imported and saved on this device."))
    } catch (err) {
      setError(invokeError(err))
    } finally {
      setImportingCv(false)
    }
  }

  const buildGuide = async () => {
    setError(null)
    setMessage(null)
    try {
      await api.invoke("panel:show", "answers")
      await api.invoke("chat:send", "Build a detailed, practical interview preparation pack using only my saved role brief and CV facts. Include: (1) a concise explanation of the company's likely goals and the role's purpose, based only on supplied information; (2) the 8 most important responsibilities and required competencies; (3) a truthful 45-second and 90-second introduction; (4) an evidence map linking each key requirement to specific CV evidence, or marking it as a gap; (5) 12 likely technical, behavioural and situational questions with accurate, natural example answers; (6) 4 STAR story outlines from real supplied projects; (7) technical topics and concepts to revise; (8) smart questions to ask the interviewer; (9) likely follow-up questions; and (10) a focused final preparation checklist. Do not invent employers, skills, metrics, dates, achievements, products or experience. Clearly label assumptions and unknowns.")
    } catch (err) {
      setError(invokeError(err))
    }
  }

  const buildScorecard = async () => {
    setError(null)
    setMessage(null)
    try {
      await api.invoke("panel:show", "answers")
      await api.invoke("chat:send", "Create an interview role-fit scorecard from my saved job brief and CV. Make a table with: evaluation criterion, priority (must-have / important / helpful), exact evidence from my CV, confidence (strong / partial / not evidenced), and one preparation action. Then identify the top five strengths to demonstrate, the three most important gaps to prepare honestly, and five likely follow-up questions. Do not assign experience or numerical scores without evidence. Use the role brief as the reference point and keep this grounded in the actual role.")
    } catch (err) {
      setError(invokeError(err))
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scroll min-h-0 flex-1 divide-y divide-white/[0.06] px-2.5">
        <div className="space-y-2 py-2">
          <div>
            <div className="text-[12px] font-semibold text-white/90">{t("Interview preparation")}</div>
            <p className="text-[10.5px] leading-snug text-white/40">{t("Paste the job description, role, company, interview format and what the interviewer is looking for. This context is stored locally.")}</p>
          </div>
          <textarea
            value={interviewDraft}
            onChange={(e) => setInterviewDraft(e.target.value)}
            rows={5}
            maxLength={12000}
            placeholder={t("Role and level: … Company and product: … Job description: … Must-have skills: … Responsibilities: … Interview format: … Evaluation criteria: … My relevant experience: …")}
            className="min-h-[100px] w-full resize-y rounded-md border border-white/10 bg-black/25 px-2.5 py-2 text-[11.5px] leading-relaxed text-white placeholder:text-white/30 focus:border-white/30 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-[10px] text-white/35">{t("Used as context for interview practice and meeting questions.")}</span>
            <Button size="sm" variant="secondary" className="h-7 px-2.5 text-[11px]" onClick={() => void update({ interviewDetails: interviewDraft })}>
              {t("Save brief")}
            </Button>
          </div>
        </div>

        <div className="space-y-2 py-2">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold text-white/90">{t("Your CV")}</div>
              <p className="text-[10.5px] leading-snug text-white/40">{t("Import a PDF once. It is sent directly to OpenRouter to extract your experience; the summary is then saved locally.")}</p>
            </div>
            <Button size="sm" variant="secondary" className="h-7 shrink-0 px-2.5 text-[11px]" onClick={() => void importCv()} disabled={importingCv || !settings.ownKey}>
              {importingCv ? t("Reading PDF…") : t("Choose PDF")}
            </Button>
          </div>
          {!settings.ownKey && <p className="text-[10.5px] text-amber-200/80">{t("Set up OpenRouter in the Answers tab before importing your CV.")}</p>}
          {settings.cvFileName && <p className="truncate text-[10.5px] text-white/55" title={settings.cvFileName}>{t("Imported: {name}", { name: settings.cvFileName })}</p>}
          {settings.cvSummary && (
            <div className="max-h-32 overflow-y-auto rounded-md border border-white/10 bg-black/20 p-2 text-[10.5px] leading-relaxed text-white/65 whitespace-pre-wrap">
              {settings.cvSummary}
            </div>
          )}
          {settings.cvSummary && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-[10.5px]" onClick={() => void update({ cvSummary: "", cvFileName: "" })}>
              {t("Remove CV profile")}
            </Button>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="primary" className="h-7 px-2.5 text-[11px]" onClick={() => void buildGuide()} disabled={!settings.ownKey || (!settings.cvSummary && !settings.interviewDetails.trim())}>
              {t("Build detailed prep pack")}
            </Button>
            <Button size="sm" variant="secondary" className="h-7 px-2.5 text-[11px]" onClick={() => void buildScorecard()} disabled={!settings.ownKey || (!settings.cvSummary && !settings.interviewDetails.trim())}>
              {t("Build role-fit scorecard")}
            </Button>
          </div>
        </div>

        <PracticeInterview settings={settings} />

        <div className="space-y-2 py-2">
          <div>
            <div className="text-[12px] font-semibold text-white/90">{t("Speech recognition and voice")}</div>
            <p className="text-[10.5px] leading-snug text-white/40">{t("Your Deepgram key is encrypted with your device keychain. It enables live transcription and read-aloud.")}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="password"
              value={deepgramDraft}
              onChange={(e) => setDeepgramDraft(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder={settings.deepgramKeyConfigured ? t("Key saved — paste a new one to replace") : t("Paste Deepgram API key")}
              className="h-7 min-w-0 flex-1 rounded border border-white/10 bg-black/25 px-2 text-[11px] text-white placeholder:text-white/30 focus:border-white/30 focus:outline-none"
            />
            <Button size="sm" variant="secondary" className="h-7 px-2.5 text-[11px]" disabled={savingDeepgram || !deepgramDraft.trim()} onClick={() => void saveDeepgram()}>
              {savingDeepgram ? t("Saving…") : t("Save key")}
            </Button>
            {settings.deepgramKeyConfigured && (
              <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => void api.invoke("deepgram:clear-key").then(() => setMessage(t("Deepgram key cleared."))).catch((err) => setError(invokeError(err)))}>
                {t("Clear")}
              </Button>
            )}
          </div>
          <p className="text-[10px] text-white/35">{settings.deepgramKeyConfigured ? t("Deepgram is configured. New sessions use it when the Deepgram engine is selected.") : t("Select on-device speech recognition in the engine menu to keep audio on this computer.")}</p>
        </div>

        <SettingRow label={t("Transcription engine")} hint={t("Deepgram uses your API key directly; local speech recognition runs without sending audio online.")}>
          <Select value={settings.transcriptionEngine} onChange={(e) => void update({ transcriptionEngine: e.target.value as TranscriptionEngine })} className={PICK} aria-label={t("Transcription engine")}>
            {(Object.keys(TRANSCRIPTION_ENGINE_LABELS) as TranscriptionEngine[]).map((engine) => <option key={engine} value={engine}>{t(TRANSCRIPTION_ENGINE_LABELS[engine])}</option>)}
          </Select>
        </SettingRow>
        <SettingRow label={t("Meeting language")} hint={t("The language spoken in the meeting.")}>
          <Select value={settings.audioLanguage} onChange={(e) => void update({ audioLanguage: e.target.value as LanguageCode })} className={PICK} aria-label={t("Meeting language")}>
            {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </Select>
        </SettingRow>
        <SettingRow label={t("Answer language")} hint={t("Language for AI answers.")}>
          <Select value={settings.outputLanguage} onChange={(e) => void update({ outputLanguage: e.target.value as LanguageCode })} className={PICK} aria-label={t("Answer language")}>
            {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </Select>
        </SettingRow>
        <SettingRow label={t("Audio source")} hint={t("System audio is the call; the microphone is you.")}>
          <Select value={settings.audioSource} onChange={(e) => void update({ audioSource: e.target.value as AudioSource })} className={PICK} aria-label={t("Audio source")}>
            {(Object.keys(AUDIO_SOURCE_LABELS) as AudioSource[]).map((source) => <option key={source} value={source}>{t(AUDIO_SOURCE_LABELS[source])}</option>)}
          </Select>
        </SettingRow>
        {settings.audioSource !== "system" && (
          <SettingRow label={t("Microphone")}>
            <MicPicker value={settings.audioDeviceId} onChange={(id) => void update({ audioDeviceId: id })} className={PICK} />
          </SettingRow>
        )}
        <SettingRow label={t("Auto-answer")} hint={t("In an agreed practice session, the assistant can answer questions picked up from the audio.")}>
          <Select value={settings.autoAnswer} onChange={(e) => void update({ autoAnswer: e.target.value as AutoAnswerMode })} className={PICK} aria-label={t("Auto-answer")} disabled={!autoAllowed}>
            {(Object.keys(AUTO_ANSWER_LABELS) as AutoAnswerMode[]).map((mode) => <option key={mode} value={mode}>{t(AUTO_ANSWER_LABELS[mode])}</option>)}
          </Select>
        </SettingRow>
        <SettingRow label={t("Answer length")}>
          <Select value={settings.answerLength} onChange={(e) => void update({ answerLength: e.target.value as AnswerLength })} className={PICK} aria-label={t("Answer length")}>
            {(Object.keys(ANSWER_LENGTHS) as AnswerLength[]).map((length) => <option key={length} value={length}>{t(ANSWER_LENGTHS[length].label)}</option>)}
          </Select>
        </SettingRow>
      </div>
      {(message || error) && (
        <div className={cn("border-t px-2.5 py-1 text-[10.5px]", error ? "border-rose-400/20 text-rose-200" : "border-white/10 text-emerald-200")}>
          {error ?? message}
        </div>
      )}
      <div className="flex items-center gap-1 border-t border-white/10 p-1.5">
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void api.invoke("transcripts:reveal") } title={t("Every session is saved locally as a text file.")}>
          <FolderOpen className="h-3 w-3" /> {t("Saved transcripts")}
        </Button>
        <span className="min-w-0 flex-1 truncate text-center text-[10.5px] text-white/30" title={`Meetingly Mike ${settings.version}`}>v{settings.version}</span>
      </div>
    </div>
  )
}

/** A visible mock-interview workflow; the user answers first, then receives a grounded review. */
function PracticeInterview({ settings }: { settings: SettingsView }) {
  const [questionType, setQuestionType] = useState<PracticeQuestionType>("mixed")
  const [question, setQuestion] = useState("")
  const [answer, setAnswer] = useState("")
  const [feedback, setFeedback] = useState("")
  const [phase, setPhase] = useState<"idle" | "asking" | "answering" | "reviewing" | "reviewed">("idle")
  const [practiceError, setPracticeError] = useState<string | null>(null)
  const pending = useRef<"question" | "review" | null>(null)
  const canPractice = Boolean(settings.ownKey && (settings.interviewDetails.trim() || settings.cvSummary.trim()))

  useEvent("chat:message", (message) => {
    if (message.role !== "assistant" || !pending.current) return
    const task = pending.current
    pending.current = null
    if (message.kind === "error") {
      setPracticeError(message.text)
      setPhase(task === "question" ? "idle" : "answering")
      return
    }
    if (task === "question") {
      setQuestion(message.text)
      setAnswer("")
      setFeedback("")
      setPhase("answering")
    } else {
      setFeedback(message.text)
      setPhase("reviewed")
    }
  })

  const askQuestion = async () => {
    if (!canPractice || phase === "asking" || phase === "reviewing") return
    setPracticeError(null)
    setFeedback("")
    pending.current = "question"
    setPhase("asking")
    try {
      await api.invoke("chat:send", buildPracticeQuestionPrompt(questionType, question))
    } catch (err) {
      pending.current = null
      setPhase("idle")
      setPracticeError(invokeError(err))
    }
  }

  const reviewAnswer = async () => {
    if (!question.trim() || !answer.trim() || phase === "reviewing") return
    setPracticeError(null)
    pending.current = "review"
    setPhase("reviewing")
    try {
      await api.invoke("chat:send", buildPracticeReviewPrompt(question, answer))
    } catch (err) {
      pending.current = null
      setPhase("answering")
      setPracticeError(invokeError(err))
    }
  }

  return (
    <div className="space-y-2.5 py-3">
      <div>
        <div className="text-[12px] font-semibold text-white/90">{t("Practice interview")}</div>
        <p className="text-[10.5px] leading-snug text-white/40">{t("Run a mock interview using your saved role brief and CV. Answer in your own words, then get a detailed scorecard and a stronger fact-grounded version.")}</p>
      </div>
      <div className="flex items-center gap-2">
        <Select value={questionType} onChange={(e) => setQuestionType(e.target.value as PracticeQuestionType)} className="h-7 min-w-0 flex-1 px-2 py-0 text-[11px]" aria-label={t("Practice question type")}>
          <option value="mixed">{t("Mixed questions")}</option>
          <option value="technical">{t("Technical")}</option>
          <option value="behavioral">{t("Behavioural")}</option>
          <option value="situational">{t("Situational")}</option>
        </Select>
        <Button size="sm" variant="primary" className="h-7 shrink-0 px-2.5 text-[11px]" onClick={() => void askQuestion()} disabled={!canPractice || phase === "asking" || phase === "reviewing"}>
          {phase === "asking" ? t("Preparing…") : question ? t("Next question") : t("Ask first question")}
        </Button>
      </div>
      {!canPractice && <p className="text-[10.5px] text-amber-200/80">{t("Save an interview brief or import a CV, and configure an AI provider, to start practice.")}</p>}
      {question && (
        <div className="space-y-1.5 rounded-md border border-white/10 bg-white/[0.04] p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-sky-200/80">{t("Interview question")}</div>
          <Markdown text={question} className="text-[12px]" />
        </div>
      )}
      {question && phase !== "asking" && (
        <div className="space-y-1.5">
          <label className="block text-[10.5px] font-medium text-white/75" htmlFor="practice-answer">{t("Your answer")}</label>
          <textarea
            id="practice-answer"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            rows={4}
            maxLength={6000}
            placeholder={t("Answer as you would in the interview. Include the situation, your actions and the result where relevant…")}
            className="min-h-[88px] w-full resize-y rounded-md border border-white/10 bg-black/25 px-2.5 py-2 text-[11.5px] leading-relaxed text-white placeholder:text-white/30 focus:border-white/30 focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-white/35">{answer.length}/6000</span>
            <Button size="sm" variant="secondary" className="h-7 px-2.5 text-[11px]" onClick={() => void reviewAnswer()} disabled={!answer.trim() || phase === "reviewing" || phase === "asking"}>
              {phase === "reviewing" ? t("Reviewing…") : t("Evaluate my answer")}
            </Button>
          </div>
        </div>
      )}
      {feedback && (
        <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-md border border-emerald-300/15 bg-emerald-400/[0.04] p-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-200/80">{t("Practice feedback")}</div>
          <Markdown text={feedback} className="text-[11.5px]" />
        </div>
      )}
      {practiceError && <p role="alert" className="text-[10.5px] text-rose-200">{practiceError}</p>}
    </div>
  )
}

function SettingRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[40px] items-center gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium text-white/90" title={label}>{label}</div>
        {hint && <p className="line-clamp-2 text-[10.5px] leading-snug text-white/40">{hint}</p>}
      </div>
      {children}
    </div>
  )
}

/** The microphone to listen with; the list is read again whenever it is opened, so new devices show up. */
function MicPicker({ value, onChange, className }: { value: string; onChange: (id: string) => void; className?: string }) {
  const [devices, setDevices] = useState<AudioInputDevice[]>([])
  const refresh = () => void listAudioInputs().then(setDevices).catch(() => setDevices([]))
  useEffect(refresh, [])
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} onFocus={refresh} className={className ?? "h-7 min-w-0 flex-1 bg-black/30 px-2 py-0 text-[11px]"} title={t("Microphone")}>
      <option value="">{t("Default microphone")}</option>
      {devices.map((d) => (
        <option key={d.id} value={d.id}>
          {d.isMonitor ? t("{label} (system audio)", { label: d.label }) : d.label}
        </option>
      ))}
      {value && !devices.some((d) => d.id === value) && <option value={value}>{t("Previously selected device (unplugged)")}</option>}
    </Select>
  )
}

/** The other side on the left, you on the right; unlabelled speakers on the left with their label. */
function TurnView({ turn, live }: { turn: Turn; live?: boolean }) {
  const mine = turn.side === "you"
  return (
    <div className={cn("flex flex-col", mine ? "items-end" : "items-start")}>
      {turn.label && <span className="mb-0.5 px-1 text-[10.5px] font-medium text-white/40">{speakerText(turn.label)}</span>}
      <div
        className={cn(
          "max-w-[88%] space-y-1 rounded-lg px-2.5 py-1.5",
          mine ? "rounded-br-sm bg-sky-500/15 text-sky-50/90" : "rounded-bl-sm bg-white/[0.06] text-white/90",
          live && "italic opacity-70"
        )}
      >
        {turn.texts.map((line, i) => <p key={i}>{line}</p>)}
      </div>
    </div>
  )
}

/** Microphone and system-audio meters; dimmed when that source is not captured. */
function Levels({ levels }: { levels: AudioLevels }) {
  return (
    <div className="mr-1 flex items-center gap-2">
      <Meter icon={<Mic className="h-3 w-3" />} level={levels.microphone} title={t("Microphone")} />
      <Meter icon={<Volume2 className="h-3 w-3" />} level={levels.system} title={t("System audio")} />
    </div>
  )
}

function Meter({ icon, level, title }: { icon: React.ReactNode; level: number | null; title: string }) {
  const active = level !== null
  const pct = Math.round((level ?? 0) * 100)
  return (
    <div className={cn("flex items-center gap-1", active ? "text-white/70" : "text-white/25")} title={active ? `${title}: ${pct}%` : t("{title}: not captured", { title })}>
      {icon}
      <div className="h-1 w-9 overflow-hidden rounded-full bg-white/10">
        <div className={cn("h-full rounded-full transition-[width] duration-100", pct > 70 ? "bg-rose-400" : "bg-emerald-400")} style={{ width: `${active ? Math.max(pct, 2) : 0}%` }} />
      </div>
    </div>
  )
}
