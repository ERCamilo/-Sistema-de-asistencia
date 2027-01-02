# Experimental voice engine comparator — no release

Base: main 8eff4313 (SA 1.7.273). Preview label 1.7.277, test-only; this does not reserve the next production release version. Developer mode.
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


## 1.7.277 — live captions (experimental)
Settings → Tests → Motor de voz experimental → Usar TinyASR para órdenes de voz
→ Mostrar texto en vivo. The second switch is independent and off by default;
it is effective only in local mode for the next recording. Settings remain
per-account and per-browser. The same microphone stream feeds a silent
AudioWorklet at the native device sample rate, resampled to 16 kHz. The
existing WASM exports provide a streaming session; no new model download.
The upper caption is provisional and only in memory. When recording stops,
the preview worker and mic tracks are released and the original full-context
transcription and deterministic interpreter still handle the audio. An
unavailable worklet or model never sends audio to Gemini or blocks normal
recording. No provisional text is passed to the intent parser or VoiceStore.
Real device latency and first-download behavior require manual pilot testing.

On A2 with the public Spanish WAV described above, Chromium using the actual
MediaRecorder and Web Audio stream produced first provisional text at ~1505 ms
with 24 updates while the recording was active; repeating with the real service worker produced ~1546 ms online and ~1459 ms offline, 24 updates each; final transcript was
“Las promesas son olvidadas por los príncipes. Nunca por el pueblo.” No external
requests were observed and the captured track ended after stop.
Reproduce: node scripts/check-voice-live.cjs /path/to/public-or-fictitious.wav
(use LIVE_ONLINE_ONLY=1 for just the online smoke).

### Interpreter selection: Needle 3 (evaluation only)
Needle 2 is excluded from the planned comparison; keep the deterministic local
interpreter and Gemini. Do not enable Needle 3 for actual operations until
domain evaluation passes. Tested model revision
c95d25b4efa1e9601e785d92438e4ade0dbddbf8, SHA256
c9d915eca282ed42d1a09b143b592adb4cc6744ffe2d294adf5cfc5548170c38
(35,335,380 bytes), Cactus browser WASM 4.2.2 from revision
d5ad8824d2f5305114f9b2eceb1e7c682b4edfc1. No tools executed, no business data written.
Independent requests using English tool schema and Spanish prompts:
3/7 exact actionable calls; one additional correct loan proposal suppressed
by confidence; 3/3 safe no-call controls; 2/2 English control calls.
Wrong actionable proposals included a repayment for a compact loan request
and attendance for a note request. A combined loan/note was suppressed but
contained a wrong loan action. Local grammar stays authoritative.
Reproduce with the three verified official runtime/model files in an isolated directory: node scripts/check-voice-needle3.cjs /path/to/needle3-files
Evidence: /tmp/sa-needle3-es-Q2KeFI/spanish-english-schema-results.json
(A2 temporary directory, not committed binary weights).

## 1.7.298 — intérprete determinista

Alcance: una orden por grabación, sin modelo de interpretación generativo. TinyASR sigue transcribiendo. La extracción se comparte con el laboratorio y el micrófono normal; el motor de coincidencias de SA conserva sus alias y umbrales.

Ejemplos compatibles:

- Préstamo William cinco mil quinientos pesos el primero de diciembre.
- Abono Jacques 250 pesos en efectivo ayer.
- Nota para Émilie el primero de diciembre: No vino hoy.
- Busca a Siobhán O'Connor.

Los números y fechas se normalizan en `js/modules/utils/SpanishText.js`, módulo sin dependencias externas. Una fecha sin año propone la ocurrencia más reciente respecto a la fecha local capturada y avisa para revisión. Abonos y gastos explícitamente futuros, fechas inválidas, cantidades ambiguas y operaciones claramente múltiples se rechazan o dejan sin propuesta. El texto de las notas se conserva con su puntuación y acentos. Una nota requiere un límite explícito (dos puntos, «que diga» o «con el texto»). Los borradores financieros y las notas exigen selección y confirmación humanas; no se realizan escrituras desde el intérprete.

Las operaciones directas de asistencia y la extracción OCR de facturas quedan fuera de esta versión. El módulo de conversión se puede reutilizar después en OCR.

También se admiten frases explícitas como «Localízame a Valeria», «Aplica 250 pesos como abono al préstamo de Jean» y «A Benjamin dale un nuevo préstamo por 950 pesos». No se infiere que «deuda nueva» o «crédito» signifiquen necesariamente préstamo.

Validación sintética de extracción de texto (no mide la transcripción del audio): tras incorporar variantes explícitas, 66/80 órdenes individuales del conjunto de validación previamente examinado coinciden en intención, identidad exacta y datos; 100/100 casos de rechazo pasan. En el conjunto de prueba reservado, con otras estructuras de frase, 0/120 órdenes individuales se reconocieron y 150/150 casos de negación, ambigüedad de identidad, falta de datos u órdenes múltiples se rechazaron o quedaron sin identidad exacta única. No se modificaron las pruebas reservadas para conseguir una puntuación favorable. Estos resultados delimitan el piloto: usar frases de los formatos compatibles y ampliar una acción por vez, no sustituir todavía el intérprete general de Gemini. Los casos de asistencia directa están excluidos de ambas cifras.
