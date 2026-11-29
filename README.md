# Meetingly Mike

A local-first desktop meeting assistant and interview-practice workspace for Windows, macOS and Linux.

Meetingly Mike keeps the application, settings, interview brief, imported CV profile, meeting transcript and session history on your computer. It does not require a Meetingly account, subscription, cloud dashboard or Meetingly-hosted AI relay.

## What it does

- **Interview preparation.** Paste a job description, role, company notes and interview format into the local Interview preparation section.
- **CV import.** Choose a PDF CV. The app sends it directly to your configured OpenRouter endpoint once and saves the extracted, factual profile locally.
- **Preparation guide.** Generate a structured practice guide with a short introduction, role-specific topics, likely questions, grounded experience examples, STAR outlines, questions to ask, and CV details to verify.
- **Mock interview mode.** Generate one role-specific question at a time, write your own answer, then receive a detailed scorecard, constructive feedback, a stronger version grounded in your CV, and a realistic follow-up.
- **Explanatory answers.** Detailed mode explains concepts, purpose, mechanics, examples, trade-offs, limitations and practical validation rather than returning terse bullet fragments.
- **Live transcript.** Capture system audio, microphone audio, or both. Use your own Deepgram key for live transcription, or explicitly select the on-device ASR engine.
- **AI answers.** Use your own OpenRouter key and selected model. Requests go directly from the desktop app to that endpoint; there is no Meetingly relay fallback.
- **Read answers aloud.** Use the speaker control on an answer to generate speech with Deepgram Aura-2.
- **Local session records.** Finished transcripts are saved as text files under Documents/Meetingly Mike.

The existing compact desktop toolbar, answer panel, transcript panel, keyboard shortcuts, screen analysis, copy controls and meeting language settings are retained. The app window is visible to normal screen sharing and operating-system taskbars; this project does not attempt to bypass proctoring or conceal AI use.

## Providers

### OpenRouter (AI)

1. Create an API key at [OpenRouter](https://openrouter.ai/keys).
2. In Meetingly Mike, open **Answers → Set up** (or use the tray menu → **Use your own API key…**).
3. Choose **OpenRouter**, paste the key, and select a model.
4. The default model is `openrouter/free`, which routes requests to an available free model.

OpenRouter's free router is rate-limited and model availability can change. Free variants are currently capped at 20 requests per minute and 50 requests per day under the standard free allowance; see [OpenRouter's current free-model limits](https://openrouter.ai/collections/free-models/).

### Deepgram (transcription and speech)

1. Create a Deepgram API key in the [Deepgram Console](https://console.deepgram.com/).
2. Open **Settings → Speech recognition and voice**.
3. Paste the key and select **Deepgram (your API key)** as the transcription engine.
4. Start a session. Live recognition uses Deepgram Nova-3; the answer speaker button uses Aura-2.

The Deepgram key is encrypted using the operating system's secure storage. It is not sent to the renderer or saved in the transcript. Check that the key has the permissions and balance needed for speech-to-text and text-to-speech.

### Optional on-device speech recognition

Choose **On this computer (private, free)** in Settings to use the bundled on-device ASR engine. This option may download speech models on first use and uses local CPU/memory/storage. The app does not silently switch between providers: choose the engine you intend to use.

## Data and network flow

| Data | Destination |
|---|---|
| Interview brief and saved CV summary | This computer |
| Original CV PDF | Sent directly to OpenRouter only when you choose Import CV |
| AI questions, transcript context and requested screen analysis | Sent directly to your configured OpenRouter endpoint |
| Live audio when Deepgram is selected | Sent directly to Deepgram |
| Text selected for read-aloud | Sent directly to Deepgram Aura-2 |
| Finished transcript and app settings | This computer |

The application itself has no Meetingly account, subscription, cloud sync, hosted report, hosted transcription relay or hosted AI answer service. OpenRouter and Deepgram are external online providers, so their APIs need an internet connection and their own terms, rate limits and billing/free-tier rules apply. Selecting local ASR keeps transcription audio on the device, but OpenRouter AI answers and Deepgram read-aloud still use their respective APIs.

## Build from source

Requirements: Node.js 24 and npm.

```bash
cd app
npm ci
npm run fetch:asr   # optional: install the native on-device speech engine
npm run typecheck
npm test
npm run dev
```

Build a Windows installer and portable executable:

```bash
npm run dist:win
```

For macOS and Linux, use the repository's **Desktop builds** GitHub Actions workflow.

## Security notes

- API keys are saved using Electron's operating-system secure storage.
- The renderer receives only a boolean indicating whether a Deepgram key is configured.
- Interview notes, extracted CV profile and session transcripts are stored locally.
- The CV file is only read after the user chooses it in the native file picker.
- This is a local-first desktop client, not an offline AI model: external provider calls still leave the device.

## License

Apache-2.0. See [LICENSE](LICENSE).
