# Experimental voice engine comparator — no release

Base: main 8eff4313 (SA 1.7.273). Preview label 1.7.274, test-only; this does not reserve the next production release version. Developer mode.
In SA: Settings → Tests → Motor de voz experimental → Abrir prueba de voz; alternatively Settings → General → Voice → Settings → Test tools → Compare TinyASR and Gemini. The normal voice flow remains unchanged.
Record or select a **fictitious** clip (≤60 s, ≤10 MiB); choose Local or
Gemini and press the corresponding explicit button. Both results stay visible
for the same clip, with elapsed time and transcribed text. The local engine
only transcribes; Gemini additionally identifies intent using the existing
authenticated webhook contract. The lab neither persists audio/results nor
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
