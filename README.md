# EchoCoach

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

Practise out loud and get a coach that listens. **Sing** mode tracks your pitch against a target
note and shows how many cents off you are; **Speak** mode hears what you said and tells you how to
say it better. Both use Pollinations models, and visitors spend from their own pollen balance.

Live: **https://mhmdrizki803-boop.github.io/echo-coach/**

Built for the [#20022 quest](https://github.com/pollinations/pollinations/issues/20022).

## How it works

- **Sing** — `getUserMedia` opens the microphone and an `AnalyserNode` feeds a time-domain buffer to
  an autocorrelation pitch detector (65–1000 Hz, parabolic interpolation). The page draws the cents
  offset on a dial and scores the hold. The audio never leaves the browser; only the numbers
  (target note, seconds held, percentage in tune, average cents, spread) go to
  `gen.pollinations.ai/v1/chat/completions` for a two-sentence coaching reply.
- **Speak** — the browser's `SpeechRecognition` writes the transcript. Only the text (plus the
  measured words per minute) goes to the text model, which returns a strength, one thing to work
  on, and a clearer version of the line. *Hear the improved line* sends that sentence to
  `gen.pollinations.ai/audio/…` (`openai/tts-1`).
- Sign-in is the documented **Pollinations Connect** drop-in button
  (`@pollinations/ui@0.1.0-alpha.20/dist/connect.js` from jsDelivr): the visitor approves a scoped
  key, the app reads only `widget.apiKey`, and every call is paid from their own pollen. No app key
  is needed (`BRING_YOUR_OWN_POLLEN.md`: "This works without an App Key"), so no visitor ever pastes
  a key into the page.

## Privacy

Microphone audio is processed in the page and is not uploaded. Sing mode sends summary numbers;
Speak mode sends the transcript. Nothing is stored or logged by the app.

## Files

```
index.html      the page, the two modes, the Connect widget
app.js          pitch detection, dial, speech recognition, model calls
style.css       layout
screenshot.png  the app measuring a held note
```

## License

MIT.
