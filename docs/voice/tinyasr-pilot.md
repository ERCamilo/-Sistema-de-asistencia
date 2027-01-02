# Experimental voice engine comparator — no release

Base: main 8eff4313 (SA 1.7.273). Preview label 1.7.276, test-only; this does not reserve the next production release version. Developer mode.
In SA: Settings → Tests → Motor de voz experimental → Abrir prueba de voz; alternatively Settings → General → Voice → Settings → Test tools → Compare TinyASR and Gemini. The comparison lab remains independent. The switch described below also controls the normal voice microphone.
Record or select a **fictitious** clip (≤60 s, ≤10 MiB); choose Local or
Gemini and press the corresponding explicit button. Both results stay visible
for the same clip, with elapsed time, transcript, intent and structured JSON.
TinyASR transcribes and the shared deterministic local interpreter extracts
fields; Gemini uses the existing authenticated webhook contract. In the lab,
edit or paste a fictitious transcript and choose Interpretar texto localmente
to test the same interpreter without recording or contacting the cloud. The lab neither persists audio/results nor
creates business drafts or calls business-operation adapters. Closing clears
all test data and aborts outstanding work. Gemini is never an automatic
fallback; an explicit send is required. No request beyond the existing
Gemini voice contract occurs in Gemini mode.

## Pinned upstream and assets
https://github.com/dkaraush/tinyasr/tree/82df8aaa266baacd80f54f80459028dd24e55b31
Apache-2.0 upstream engine and models (see included LICENSE; Silero VAD
upstream is MIT, see https://github.com/snakers4/silero-vad).
Spanish/Italian/Portuguese model: en-es-it-pt.tzf.gz
(SHA-256 7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20).
Split only for the Cloudflare Pages 25 MiB per-file limit; no conversion or
retraining. Worker checks SHA-256 for each shipped binary before use.
Single-thread WASM, Spanish language, beam 4, 16 kHz mono audio. Model,
VAD and WASM (~35 MB total) are fetched on demand from the app's origin
with no credentials and cached separately. The app shell only precaches
the small worker. No global COOP/COEP changes. Storage eviction or failed
downloads are reported; never send audio to a remote service silently.
This branch stores the pilot's model in two binary parts for self-contained
preview. Before any production merge, consider a separately versioned
artifact hosting mechanism and license/provenance review.

Not a production migration; no claim of Spanish-domain quality or mobile
performance until tested on devices. Tests use mock Gemini and fictitious
audio. No real balances, notes, attendance, or credentials are used.

## Smoke evidence (A2, Chromium 159, 2027-01-02)
Public-domain spoken Spanish fixture (Boricuaeddie, Puerto Rican accent):
https://commons.wikimedia.org/wiki/File:Cita_del_d%C3%ADa_10-3-es.ogg
Converted to mono PCM WAV locally. The ~5.47 s recording was recognized
online and again with Chromium offline, same transcript, no Gemini calls.
Cold run: 1,602 ms total / 632 ms inference; cached offline run:
1,204 ms total / 635 ms inference. These are A2 measurements, not phone
benchmarks. Two artificial speech fixtures (Flite and eSpeak) returned no
recognized words; this is a limitation to investigate in the quality pilot.
See scripts/check-voice-tinyasr.cjs for reproduction with another consented or
public test recording. Do not upload actual employee or financial recordings
to the comparison service. No audio fixtures are committed.

## Normal voice commands (1.7.276; experimental branch only)

Enable Voice in Settings → General → Voice, then go to Settings → Tests →
Motor de voz experimental → **Usar TinyASR para órdenes de voz**.
Use the ordinary microphone. Disable the switch to use Gemini for new clips.
The switch is per account and browser, not a synchronized app setting. The
capture engine is frozen when recording starts; the separate local IndexedDB
archive is invisible to old versions. Local processing never requests a
Gemini token or sends an audio clip to the webhook. Old Gemini clips stay
pending while local mode is enabled. First use requires the model download;
once cached, offline recognition is possible. No automatic cloud fallback.

Examples of the limited Spanish grammar:
- Busca a Juan Pérez / Busca empleado número 125.
- Abre la asistencia de Juan Pérez / Abre los préstamos de Juan Pérez.
- Crea un préstamo de mil quinientos pesos a Juan Pérez.
- Préstamo Ana 500 pesos / Préstamo 500 pesos Ana / Ponle un préstamo a Ana 500 pesos.
- Abono Ana doscientos cincuenta pesos.
- Registra un abono de 250 pesos a Juan Pérez en efectivo.
- Crea una nota para Juan Pérez que diga No vino hoy.
- Registra gasto de caja chica de 350 pesos para transporte.

Financial commands require selection of the employee (where applicable),
review of the information and explicit confirmation in existing forms.
Unclear commands require manual intent choice; negated or multiple commands
are blocked. Loan terms not spoken are editable existing form defaults, not
facts inferred from speech. The name pronunciation-example panel supports
manual alias entry in local mode; audio enrollment is still Gemini-only.
Use fictitious records and amounts. No production data needed.

Limitations: the local language grammar is intentionally narrower than Gemini; actual
recognition of domain names and amounts, mobile memory and low-end device
performance remain pilot acceptance criteria. The displayed transcript must
be reviewed before any financial confirmation.

Compact commands require a unique employee/amount split. Negation, unclear amounts, multiple actions and unsupported terms are not guessed. No second language model is downloaded; the interpreter is a domain-specific grammar, not general Gemini-equivalent reasoning.
