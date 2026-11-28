/**
 * EchoCoach — practise speaking and singing, hear what to fix.
 *
 * Sing mode measures pitch in the browser (no audio leaves the page) and asks a
 * Pollinations text model for coaching; Speak mode uses the browser's speech
 * recognition, sends only the transcript, and asks for feedback plus a clearer
 * line that a Pollinations audio model can read back.
 *
 * Sign-in is the Pollinations Connect widget: the visitor spends their own pollen.
 */
(function () {
  "use strict";

  const el = (id) => document.getElementById(id);
  const widget = document.querySelector("polli-connect");
  const key = () => (widget && widget.apiKey ? widget.apiKey : null);

  const TEXT_MODEL = "openai/gpt-5.4-nano";
  const VOICE_MODEL = "openai/tts-1";
  const VOICE = "alloy";

  const NOTES = {
    C4: 261.63,
    D4: 293.66,
    E4: 329.63,
    F4: 349.23,
    G4: 392.0,
    A4: 440.0,
    B4: 493.88,
    C5: 523.25,
  };

  let target = "A4";

  /* ---------------------------------------------------------------- helpers */

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function setStatus(text) {
    el("verdict").textContent = text;
  }

  async function chat(messages, options) {
    const opts = options || {};
    const res = await fetch("https://gen.pollinations.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + key(),
      },
      body: JSON.stringify({
        model: TEXT_MODEL,
        messages: messages,
        temperature: opts.temperature == null ? 0.4 : opts.temperature,
        max_tokens: opts.max_tokens == null ? 300 : opts.max_tokens,
      }),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const text =
      data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : "";
    if (!text || !text.trim()) throw new Error("empty answer");
    return text.trim();
  }

  async function speakText(text, audioEl) {
    if (!key()) throw new Error("connect first (top right)");
    const res = await fetch(
      "https://gen.pollinations.ai/audio/" +
        encodeURIComponent(text.slice(0, 600)) +
        "?model=" +
        encodeURIComponent(VOICE_MODEL) +
        "&voice=" +
        encodeURIComponent(VOICE),
      { headers: { authorization: "Bearer " + key() } }
    );
    if (!res.ok) throw new Error("HTTP " + res.status);
    const blob = await res.blob();
    if (blob.size < 1024) throw new Error("empty audio");
    audioEl.src = URL.createObjectURL(blob);
    audioEl.hidden = false;
    await audioEl.play().catch(function () {});
  }

  function paragraphs(box, text) {
    box.textContent = "";
    const blocks = text.split(/\n{2,}/);
    for (const block of blocks) {
      const p = document.createElement("p");
      p.className = "item";
      p.textContent = block.trim();
      if (p.textContent) box.appendChild(p);
    }
  }

  /* ------------------------------------------------------------- pitch dial */

  const dial = el("dial");

  function drawDial(cents) {
    const g = dial.getContext("2d");
    const w = dial.width;
    const h = dial.height;
    const cx = w / 2;
    const cy = h - 18;
    const r = 132;
    const span = Math.PI / 3; // ±60 degrees around the top
    const top = -Math.PI / 2;

    g.clearRect(0, 0, w, h);

    // track
    g.lineWidth = 12;
    g.strokeStyle = "#26314a";
    g.beginPath();
    g.arc(cx, cy, r, top - span, top + span);
    g.stroke();

    // in-tune zone
    g.strokeStyle = "#4ade80";
    g.beginPath();
    g.arc(cx, cy, r, top - span * 0.2, top + span * 0.2);
    g.stroke();

    // ticks
    g.strokeStyle = "#3a4a6b";
    g.lineWidth = 2;
    for (let c = -50; c <= 50; c += 10) {
      const a = top + (c / 50) * span;
      const x1 = cx + Math.cos(a) * (r - 12);
      const y1 = cy + Math.sin(a) * (r - 12);
      const x2 = cx + Math.cos(a) * (r - 22);
      const y2 = cy + Math.sin(a) * (r - 22);
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
    }

    // needle
    const value = cents == null ? 0 : clamp(cents, -50, 50);
    const angle = top + (value / 50) * span;
    const color =
      cents == null
        ? "#6ea8ff"
        : Math.abs(cents) <= 10
        ? "#4ade80"
        : Math.abs(cents) <= 25
        ? "#fbbf24"
        : "#f87171";

    g.strokeStyle = color;
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.cos(angle) * (r - 26), cy + Math.sin(angle) * (r - 26));
    g.stroke();

    g.fillStyle = color;
    g.beginPath();
    g.arc(cx, cy, 7, 0, Math.PI * 2);
    g.fill();

    // target label
    g.fillStyle = "#93a0bd";
    g.font = "600 14px system-ui, sans-serif";
    g.textAlign = "center";
    g.fillText(target + " · " + NOTES[target].toFixed(2) + " Hz", cx, cy - 44);
  }

  /* ------------------------------------------------------------ sing mode */

  let audioCtx = null;
  let analyser = null;
  let micStream = null;
  let ticker = null;
  let samples = [];
  let singing = false;
  let singStartedAt = 0;

  /** Fundamental frequency from a time-domain buffer, or -1 when silent. */
  function detectPitch(buffer, sampleRate) {
    let rms = 0;
    for (let i = 0; i < buffer.length; i++) rms += buffer[i] * buffer[i];
    rms = Math.sqrt(rms / buffer.length);
    if (rms < 0.008) return -1;

    const minLag = Math.floor(sampleRate / 1000);
    const maxLag = Math.floor(sampleRate / 65);
    let bestLag = -1;
    let bestCorr = 0;
    const corr = new Float32Array(maxLag + 1);

    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = 0;
      for (let i = 0; i < buffer.length - lag; i++) {
        c += buffer[i] * buffer[i + lag];
      }
      corr[lag] = c;
      if (c > bestCorr) {
        bestCorr = c;
        bestLag = lag;
      }
    }
    if (bestLag < 0 || bestCorr <= 0) return -1;

    const y1 = corr[bestLag - 1] || 0;
    const y2 = corr[bestLag];
    const y3 = corr[bestLag + 1] || 0;
    const denom = y1 - 2 * y2 + y3;
    const shift = denom !== 0 ? (0.5 * (y1 - y3)) / denom : 0;
    return sampleRate / (bestLag + shift);
  }

  function tick() {
    if (!analyser) return;
    const buf = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buf);
    const hz = detectPitch(buf, audioCtx.sampleRate);
    if (hz > 0) {
      const cents = 1200 * Math.log2(hz / NOTES[target]);
      samples.push(cents);
      el("hz").textContent = hz.toFixed(1);
      el("cents").textContent = (cents >= 0 ? "+" : "") + cents.toFixed(0);
      const abs = Math.abs(cents);
      el("verdict").textContent =
        abs <= 10 ? "in tune" : abs <= 25 ? "close" : cents > 0 ? "sharp" : "flat";
      drawDial(cents);
      const inTune = samples.filter((c) => Math.abs(c) <= 25).length;
      el("meter-fill").style.width =
        Math.round((100 * inTune) / samples.length) + "%";
    } else {
      el("verdict").textContent = singing ? "listening…" : "ready";
    }
  }

  async function startSinging() {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") await audioCtx.resume();
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const source = audioCtx.createMediaStreamSource(micStream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      samples = [];
      singing = true;
      singStartedAt = Date.now();
      el("sing-start").disabled = true;
      el("sing-stop").disabled = false;
      el("sing-feedback").hidden = true;
      el("meter-fill").style.width = "0%";
      setStatus("listening…");
      ticker = setInterval(tick, 80);
    } catch (err) {
      setStatus("no microphone: " + (err.name || err.message));
    }
  }

  function stopSinging() {
    singing = false;
    if (ticker) clearInterval(ticker);
    ticker = null;
    if (micStream) for (const t of micStream.getTracks()) t.stop();
    micStream = null;
    if (audioCtx) audioCtx.close().catch(function () {});
    audioCtx = null;
    analyser = null;
    el("sing-start").disabled = false;
    el("sing-stop").disabled = true;
    setStatus("stopped");
    drawDial(null);
    return coachSinging();
  }

  async function coachSinging() {
    const seconds = (Date.now() - singStartedAt) / 1000;
    if (samples.length < 10) {
      el("sing-feedback").hidden = false;
      el("sing-text").textContent =
        "I did not hear enough of a steady note. Try again and hold it a little longer.";
      return;
    }
    if (!key()) {
      el("sing-feedback").hidden = false;
      el("sing-text").textContent = "Connect with Pollinations (top right) to get coaching.";
      return;
    }

    const inTune = samples.filter((c) => Math.abs(c) <= 25).length;
    const pct = Math.round((100 * inTune) / samples.length);
    const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
    const avgAbs = samples.reduce((a, b) => a + Math.abs(b), 0) / samples.length;
    const variance =
      samples.reduce((a, b) => a + Math.pow(b - avg, 2), 0) / samples.length;
    const sd = Math.sqrt(variance);
    const direction = avg > 5 ? "sharp" : avg < -5 ? "flat" : "centred";

    el("sing-feedback").hidden = false;
    el("sing-text").textContent = "Listening back…";

    try {
      const text = await chat(
        [
          {
            role: "user",
            content:
              "You are a friendly singing coach. A student held " +
              target +
              " (" +
              NOTES[target].toFixed(2) +
              " Hz) for " +
              seconds.toFixed(0) +
              " seconds. " +
              pct +
              "% of the time they were within 25 cents; the average error was " +
              avg.toFixed(0) +
              " cents (" +
              direction +
              ") and the steadiness was " +
              sd.toFixed(0) +
              " cents of spread. Reply with exactly two short sentences: one thing that went well, then one concrete drill. No lists, no markdown, under 45 words.",
          },
        ],
        { temperature: 0.5, max_tokens: 120 }
      );
      paragraphs(el("sing-text"), text);
      el("sing-voice").dataset.text = text;
    } catch (err) {
      el("sing-text").textContent = "Coaching failed: " + err.message;
    }
  }

  function playReference() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = NOTES[target];
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 1.25);
      osc.onended = function () {
        ctx.close().catch(function () {});
      };
    } catch (err) {
      setStatus("cannot play the note: " + err.message);
    }
  }

  /* ----------------------------------------------------------- speak mode */

  let recognition = null;
  let speakStartedAt = 0;

  function startSpeaking() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      el("speak-state").textContent = "recognition unavailable — type your line";
      return;
    }
    recognition = new SR();
    recognition.lang = "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onresult = function (event) {
      let text = "";
      for (let i = 0; i < event.results.length; i++) {
        text += event.results[i][0].transcript;
      }
      el("transcript").value = text.trim();
    };
    recognition.onerror = function (event) {
      el("speak-state").textContent = "error: " + event.error;
    };
    recognition.onend = function () {
      el("speak-state").textContent = "stopped";
      el("speak-start").disabled = false;
      el("speak-stop").disabled = true;
    };

    speakStartedAt = Date.now();
    el("speak-state").textContent = "listening…";
    el("speak-start").disabled = true;
    el("speak-stop").disabled = false;
    try {
      recognition.start();
    } catch (err) {
      el("speak-state").textContent = "cannot start: " + err.message;
      el("speak-start").disabled = false;
      el("speak-stop").disabled = true;
    }
  }

  function stopSpeaking() {
    if (recognition) {
      try {
        recognition.stop();
      } catch (err) {
        /* already stopped */
      }
    }
  }

  function parseCoach(text) {
    try {
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        const data = JSON.parse(match[0]);
        if (data && data.improved) {
          return {
            strength: String(data.strength || ""),
            fix: String(data.fix || ""),
            improved: String(data.improved || ""),
          };
        }
      }
    } catch (err) {
      /* fall through to plain text */
    }
    return { strength: "", fix: "", improved: text };
  }

  async function coachSpeaking() {
    const line = el("transcript").value.trim();
    if (!line) {
      el("speak-state").textContent = "record or type a line first";
      return;
    }
    if (!key()) {
      el("speak-state").textContent = "connect first (top right)";
      return;
    }

    const seconds = Math.max(1, (Date.now() - speakStartedAt) / 1000);
    const words = line.split(/\s+/).filter(Boolean).length;
    const wpm = Math.round((words / seconds) * 60);

    el("speak-result").hidden = false;
    el("speak-text").textContent = "Listening back…";
    el("speak-feedback").disabled = true;

    try {
      const text = await chat(
        [
          {
            role: "user",
            content:
              'You are a speaking coach. The speaker said: "' +
              line.replace(/"/g, "'") +
              '". They spoke about ' +
              words +
              " words at roughly " +
              wpm +
              " words per minute. Reply with JSON only, no markdown fences, in exactly this shape: " +
              '{"strength":"one short sentence","fix":"one short sentence","improved":"the same idea said more clearly in one sentence"}. ' +
              "Each value under 25 words.",
          },
        ],
        { temperature: 0.5, max_tokens: 220 }
      );
      const coach = parseCoach(text);
      const box = el("speak-text");
      box.textContent = "";
      const parts = [
        ["Strength", coach.strength],
        ["Work on", coach.fix],
        ["Say it like this", coach.improved],
      ];
      for (const part of parts) {
        if (!part[1]) continue;
        const p = document.createElement("p");
        p.className = "item";
        const b = document.createElement("b");
        b.textContent = part[0] + " — ";
        p.appendChild(b);
        p.appendChild(document.createTextNode(part[1]));
        box.appendChild(p);
      }
      el("speak-voice").dataset.text = coach.improved;
      el("speak-state").textContent = "coached";
    } catch (err) {
      el("speak-text").textContent = "Coaching failed: " + err.message;
      el("speak-state").textContent = "failed";
    } finally {
      el("speak-feedback").disabled = false;
    }
  }

  /* ------------------------------------------------------------------ tabs */

  function showPanel(name) {
    for (const tab of document.querySelectorAll(".tab")) {
      const on = tab.getAttribute("data-panel") === name;
      tab.classList.toggle("on", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
    }
    el("panel-sing").hidden = name !== "sing";
    el("panel-speak").hidden = name !== "speak";
  }

  /* ------------------------------------------------------------------ init */

  for (const note of Object.keys(NOTES)) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = note;
    if (note === target) button.classList.add("on");
    button.addEventListener("click", function () {
      target = note;
      for (const other of el("notes").children) other.classList.remove("on");
      button.classList.add("on");
      el("meter-fill").style.width = "0%";
      drawDial(null);
      setStatus("ready");
    });
    el("notes").appendChild(button);
  }

  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", function () {
      showPanel(tab.getAttribute("data-panel"));
    });
  }

  el("sing-start").addEventListener("click", startSinging);
  el("sing-stop").addEventListener("click", stopSinging);
  el("ref").addEventListener("click", playReference);

  el("sing-voice").addEventListener("click", async function () {
    const text = el("sing-voice").dataset.text;
    if (!text) return;
    try {
      await speakText(text, el("sing-audio"));
    } catch (err) {
      setStatus("voice failed: " + err.message);
    }
  });

  el("speak-start").addEventListener("click", startSpeaking);
  el("speak-stop").addEventListener("click", stopSpeaking);
  el("speak-feedback").addEventListener("click", coachSpeaking);
  el("speak-clear").addEventListener("click", function () {
    el("transcript").value = "";
    el("speak-result").hidden = true;
    el("speak-state").textContent = "idle";
  });
  el("speak-voice").addEventListener("click", async function () {
    const text = el("speak-voice").dataset.text;
    if (!text) return;
    try {
      await speakText(text, el("speak-audio"));
    } catch (err) {
      el("speak-state").textContent = "voice failed: " + err.message;
    }
  });

  drawDial(null);
  setStatus("ready");
})();
