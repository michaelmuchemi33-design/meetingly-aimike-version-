import OpenAI from "openai"
import { getLanguage, type LanguageCode, type OwnKey } from "../../shared/types"
import { describeOwnKeyError, PLAIN_BOX, reasoningFor, type SecretBox } from "./ownKey"
import type { SettingsStore } from "./settings"
import { t } from "../../shared/i18n"

export interface LlmMessage {
  role: "system" | "user" | "assistant"
  content: string
}

export interface LlmResult {
  text: string
  tokens: number
}

/** Request purpose, retained for the chat service interface. All requests use the configured endpoint. */
export type LlmTask = "answer" | "auto" | "suggest" | "vision" | "report"

/** The wire format needs a model name; the relay ignores it. */
const RELAY_MODEL = "relay"

interface Route {
  client: OpenAI
  model: string
  headers: Record<string, string>
  /** Set when the request goes to the user's own endpoint. */
  own: OwnKey
}

/**
 * All AI traffic goes directly from this device to the user's configured OpenAI-compatible provider.
 * This build never falls back to a Meetingly relay.
 */
export class Llm {
  private own: { signature: string; client: OpenAI } | null = null

  constructor(
    private readonly settings: Pick<SettingsStore, "get">,
    _legacyRelayUrl?: string,
    private readonly box: SecretBox = PLAIN_BOX
  ) {}

  languageInstruction(code?: LanguageCode): string {
    return getLanguage(code ?? this.settings.get().outputLanguage).instruction
  }

  /** Read per request: no provider key means a clear setup error, never a relay fallback. */
  private route(): Route {
    const own = this.settings.get().ownKey
    if (!own) throw new Error(t("Add your OpenRouter API key in Settings before asking the AI."))
    const key = own.key ? this.box.decrypt(own.key) : ""
    const signature = `${own.baseUrl}
${key}`
    if (this.own?.signature !== signature) {
      this.own = { signature, client: new OpenAI({ apiKey: key || "none", baseURL: own.baseUrl, maxRetries: 1, timeout: 90_000 }) }
    }
    return { client: this.own.client, model: own.model, headers: {}, own }
  }

  /** Chat completion; streams through `onChunk` when provided. */
  async chat(messages: LlmMessage[], onChunk?: (delta: string) => void, task: LlmTask = "answer"): Promise<LlmResult> {
    const route = this.route()
    const params = { model: route.model, messages, ...reasoningFor(route.model) }
    try {
      if (!onChunk) {
        const res = await route.client.chat.completions.create(params, { headers: route.headers })
        return { text: res.choices[0]?.message?.content ?? "", tokens: res.usage?.total_tokens ?? 0 }
      }
      const stream = await route.client.chat.completions.create(
        { ...params, stream: true, stream_options: { include_usage: true } },
        { headers: route.headers }
      )
      let text = ""
      let tokens = 0
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content
        if (delta) {
          text += delta
          onChunk(delta)
        }
        if (chunk.usage?.total_tokens) tokens = chunk.usage.total_tokens
      }
      return { text, tokens }
    } catch (err) {
      throw route.own ? describeOwnKeyError(err, route.own) : err
    }
  }

  /** Send a local CV PDF directly to OpenRouter once and return a factual, compact profile summary. */
  async summarizeCvPdf(base64Pdf: string, filename: string): Promise<string> {
    const route = this.route()
    if (!/openrouter\\.ai/i.test(this.settings.get().ownKey?.baseUrl ?? "")) {
      throw new Error(t("CV PDF import requires the OpenRouter provider. Select OpenRouter in AI settings first."))
    }
    if (!base64Pdf || base64Pdf.length > 20 * 1024 * 1024) {
      throw new Error(t("The CV PDF is empty or too large. Choose a PDF under 15 MB."))
    }
    try {
      const res = await route.client.chat.completions.create({
        model: route.model,
        temperature: 0.2,
        messages: [
          { role: "system", content: "Extract interview-relevant facts from a CV. Never invent details. Keep dates, employers, titles, technologies, projects, education, measurable outcomes and skills accurate. Flag unclear or missing information rather than guessing." },
          {
            role: "user",
            content: [
              { type: "text", text: `Read this CV (${filename}) and return a compact, factual profile in plain text. Use sections: PROFESSIONAL SUMMARY, EXPERIENCE, PROJECTS, TECHNICAL SKILLS, EDUCATION, ACHIEVEMENTS, and DETAILS TO VERIFY. Preserve specific facts and metrics. Do not invent anything.` },
              { type: "file", file: { filename, file_data: `data:application/pdf;base64,${base64Pdf}` } }
            ]
          }
        ]
      } as any)
      const content = res.choices[0]?.message?.content
      if (typeof content !== "string" || !content.trim()) throw new Error(t("OpenRouter returned an empty CV summary."))
      return content.trim().slice(0, 12000)
    } catch (err) {
      throw describeOwnKeyError(err, route.own)
    }
  }

  /** Describe a JPEG screenshot. */
  async vision(base64Jpeg: string, prompt: string, system?: string): Promise<LlmResult> {
    const route = this.route()
    try {
      const res = await route.client.chat.completions.create(
        {
          model: route.model,
          ...(route.own ? reasoningFor(route.model) : {}),
          messages: [
            ...(system ? [{ role: "system" as const, content: system }] : []),
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64Jpeg}` } }
              ]
            }
          ]
        },
        { headers: route.headers }
      )
      return { text: res.choices[0]?.message?.content ?? "", tokens: res.usage?.total_tokens ?? 0 }
    } catch (err) {
      throw route.own ? describeOwnKeyError(err, route.own) : err
    }
  }
}

/** Turn relay / network failures into something a person can act on. */
export function describeRelayError(err: unknown): string {
  // Errors from the user's own endpoint are already worded (see describeOwnKeyError).
  if (err instanceof Error && (err as { ownKey?: boolean }).ownKey) return err.message
  const status = (err as { status?: number })?.status
  // Limits, sign-in and plan errors come with a code; word them in the interface language.
  const relay = (err as { error?: RelayError })?.error
  if (relay?.code && relay.message) return relayMessage(relay)
  const message = err instanceof Error ? err.message : String(err)
  if (status === 401) return t("The configured AI provider rejected the request. Check your API key and model.")
  if (status === 429) return /transcription/i.test(message) ? t("Daily transcription limit reached. Try again tomorrow.") : t("Daily limit reached. Try again tomorrow.")
  if (status === 402) return t("The service is temporarily out of credits. Try again later.")
  if (status && status >= 500) return t("The configured AI provider is temporarily unavailable. Try again shortly.")
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|fetch failed|network|Connection error/i.test(message)) return t("Cannot reach the configured AI provider. Check your internet connection.")
  return message
}

interface RelayError {
  code: string
  message: string
  plan?: string | null
  limit?: number
  hours?: number
}

/** The relay's limit and sign-in errors in the interface language (its own English words otherwise). */
function relayMessage(e: RelayError): string {
  const upgrade =
    e.plan === "free"
      ? ` ${t("Upgrade for more.")}`
      : e.plan === "lite"
        ? ` ${t("Upgrade to Pro for more.")}`
        : e.plan === "pro"
        ? ` ${t("Upgrade to Unlimited for more.")}`
        : e.plan === "guest"
          ? ` ${t("Update Meetingly and sign in to keep going.")}`
          : ""
  const n = e.limit ?? 0
  switch (e.code) {
    case "account_required":
      return t("Create a free Meetingly account to use AI answers: click Sign up free at the bottom of the panel.")
    case "account_unavailable":
      return t("The account service is unavailable. Try again in a minute.")
    case "answers_limit":
      if (e.plan === "unlimited") return t("You've reached today's fair-use limit of answers. It resets at midnight UTC.")
      return (e.plan === "pro" || e.plan === "lite" ? t("You've used today's {n} answers.", { n }) : t("You've used today's {n} free answers.", { n })) + upgrade
    case "listening_limit":
      return t("Live suggestions and auto-answer are paused: today's {hours} hours are used up. Questions you ask still work.", { hours: e.hours ?? "" }) + upgrade
    case "vision_limit":
      return t("You've used today's {n} screen analyses.", { n }) + upgrade
    case "reports_limit":
      return t("You've used today's {n} meeting reports.", { n }) + upgrade
    case "daily_limit":
      return t("Today's usage limit is reached. It resets at midnight UTC.") + upgrade
    case "busy":
      return t("Another request is still running. Try again in a moment.")
    case "rate_limit":
      return t("Too many requests at once. Slow down a little.")
    case "network_limit":
      return t("Too many free answers from this network today. It resets at midnight UTC.")
    default:
      return e.message
  }
}
