"""Build-time Qwen3-TTS renderer for Learn listening mode (docs/learn/listening-mode-design.md, "Audio build").

Driven by scripts/learn-audio-build.mjs; never shipped in the apps (only the encoded .m4a files are).
The policy (which take to keep, how sentences map onto the aligned words) lives in
src/learn/listening/audioTakes.ts; this process only generates, measures and writes.

    render.py --versions
        One JSON line: {"voice", "engineVersion"} (no model load).
    render.py --serve
        Loads Qwen3-TTS 1.7B Base (voice cloned from voice/narrator.wav) and Whisper large-v3-turbo
        (word timestamps), prints {"ready": true}, then answers one JSON line per request on stdin:
          {"op": "take", "text", "seed", "maxTokens"}
              Says the whole unit in one pass, holds the take in memory and answers
              {"take", "durationMs", "peakDb", "voicedMs", "transcript", "words": [[word, startMs, endMs]],
               "pauses": [[startMs, endMs]], "renderMs", "alignMs"}.
          {"op": "keep", "take", "outPath"}
              Peak-normalises the take, levels it with ffmpeg loudnorm (I=-18, TP=-1.5) and writes it
              as a 24 kHz 16-bit mono FLAC master to `outPath`; answers {"durationMs"}. Forgets the takes.
          {"op": "drop"}
              Forgets the takes; answers {}.
        A failed request answers {"error"} and the worker keeps serving.

Library chatter (tqdm, transformers) goes to stderr; stdout carries only the protocol.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from importlib.metadata import version
from pathlib import Path

HERE = Path(__file__).resolve().parent
VOICE_CLIP = HERE / "voice" / "narrator.wav"
VOICE_INFO = HERE / "voice" / "narrator.json"

# Qwen3-TTS 1.7B Base (Apache-2.0), MLX bf16 conversion; pinned so the weights can't change under an
# unchanged engineVersion.
MODEL_REPO = "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16"
MODEL_REVISION = "a6eb4f68e4b056f1215157bb696209bc82a6db48"
# Whisper large-v3-turbo (MIT) for word timestamps: MLX weights, and the tokenizer/processor files
# from OpenAI's repo (the MLX repo ships weights only).
ALIGNER_REPO = "mlx-community/whisper-large-v3-turbo"
ALIGNER_REVISION = "a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb"
ALIGNER_PROCESSOR_REPO = "openai/whisper-large-v3-turbo"
ALIGNER_PROCESSOR_REVISION = "41f01f3fe87f28c78e2fbf8b568835947dd65ed9"

LANG_CODE = "english"
TEMPERATURE = 0.9
SAMPLE_RATE = 24000
PEAK = 0.9
LOUDNORM = "loudnorm=I=-18:TP=-1.5"
# Pause detection: 10 ms frames quieter than this (relative to the take's loudest frame) for at
# least PAUSE_MIN_MS are a pause; within VOICED_DB of the loudest frame counts as voice.
FRAME_MS = 10
PAUSE_DB = -35.0
PAUSE_MIN_MS = 60
VOICED_DB = -25.0
# Per worker; see serve().
CACHE_LIMIT_BYTES = 2 * 1024**3


def file_sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def voice_info() -> dict:
    return json.loads(VOICE_INFO.read_text(encoding="utf-8"))


def engine_info() -> dict[str, str]:
    ref_text = voice_info()["refText"]
    clip = file_sha(VOICE_CLIP)[:12]
    engine = " ".join(
        [
            f"mlx-audio=={version('mlx-audio')}",
            f"mlx=={version('mlx')}",
            f"{MODEL_REPO}@{MODEL_REVISION[:12]}",
            f"clone=narrator.wav@{clip}",
            f"ref-text@{hashlib.sha256(ref_text.encode()).hexdigest()[:8]}",
            f"lang={LANG_CODE}",
            f"temp={TEMPERATURE}",
            "whole-unit",
            f"peak={PEAK}",
            LOUDNORM,
            f"master=flac-{SAMPLE_RATE // 1000}k-s16",
            f"aligner={ALIGNER_REPO}@{ALIGNER_REVISION[:12]}",
            f"pauses={PAUSE_DB:g}dB/{PAUSE_MIN_MS}ms",
        ]
    )
    return {"voice": f"narrator@{clip}", "engineVersion": engine}


def load_models():
    from mlx_audio.stt.utils import load as load_stt
    from mlx_audio.tts.utils import load as load_tts
    from transformers import WhisperProcessor

    speaker = load_tts(MODEL_REPO, revision=MODEL_REVISION)
    aligner = load_stt(ALIGNER_REPO, revision=ALIGNER_REVISION)
    aligner._processor = WhisperProcessor.from_pretrained(ALIGNER_PROCESSOR_REPO, revision=ALIGNER_PROCESSOR_REVISION)
    return speaker, aligner


def frame_levels_db(audio):
    import numpy as np

    frame = SAMPLE_RATE * FRAME_MS // 1000
    count = len(audio) // frame
    if count == 0:
        return np.full(1, -120.0)
    frames = audio[: count * frame].reshape(count, frame)
    rms = np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1))
    return 20.0 * np.log10(np.maximum(rms, 1e-7))


def pauses_ms(levels) -> list[list[int]]:
    """Runs of quiet frames at least PAUSE_MIN_MS long, as [startMs, endMs]."""
    quiet = levels < levels.max() + PAUSE_DB
    spans = []
    start = None
    for index, is_quiet in enumerate(list(quiet) + [False]):
        if is_quiet and start is None:
            start = index
        elif not is_quiet and start is not None:
            if (index - start) * FRAME_MS >= PAUSE_MIN_MS:
                spans.append([start * FRAME_MS, index * FRAME_MS])
            start = None
    return spans


def generate(speaker, text: str, seed: int, max_tokens: int):
    import mlx.core as mx
    import numpy as np

    mx.random.seed(seed)
    chunks = [
        np.asarray(result.audio, dtype=np.float32).reshape(-1)
        for result in speaker.generate(
            text=text,
            ref_audio=str(VOICE_CLIP),
            ref_text=voice_info()["refText"],
            lang_code=LANG_CODE,
            temperature=TEMPERATURE,
            max_tokens=max_tokens,
        )
    ]
    mx.clear_cache()
    return np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)


def align(aligner, audio):
    """Whisper's transcript and word timings ([word, startMs, endMs]) for a 24 kHz take."""
    import mlx.core as mx
    import numpy as np
    from scipy.signal import resample_poly

    if len(audio) < SAMPLE_RATE // 10:
        return "", []
    audio16k = resample_poly(audio, 2, 3).astype(np.float32)
    result = aligner.generate(audio16k, language="en", word_timestamps=True, temperature=0.0, condition_on_previous_text=False)
    mx.clear_cache()
    words = [
        [word["word"].strip(), round(word["start"] * 1000), round(word["end"] * 1000)]
        for segment in result.segments
        for word in segment.get("words", [])
        if word["word"].strip()
    ]
    return result.text.strip(), words


def take(speaker, aligner, request: dict, takes: list) -> dict:
    import numpy as np

    started = time.monotonic()
    audio = generate(speaker, request["text"], int(request["seed"]), int(request["maxTokens"]))
    render_ms = round((time.monotonic() - started) * 1000)
    takes.append(audio)
    levels = frame_levels_db(audio)
    peak = float(np.abs(audio).max()) if len(audio) else 0.0
    aligned = time.monotonic()
    transcript, words = align(aligner, audio)
    return {
        "take": len(takes) - 1,
        "durationMs": round(len(audio) * 1000 / SAMPLE_RATE),
        "peakDb": round(20.0 * float(np.log10(max(peak, 1e-7))), 1),
        "voicedMs": int((levels > levels.max() + VOICED_DB).sum()) * FRAME_MS,
        "transcript": transcript,
        "words": words,
        "pauses": pauses_ms(levels),
        "renderMs": render_ms,
        "alignMs": round((time.monotonic() - aligned) * 1000),
    }


def keep(audio, out_path: str) -> dict:
    """Peak-normalised, loudness-levelled 24 kHz 16-bit FLAC master at `out_path`."""
    import numpy as np

    peak = float(np.abs(audio).max()) if len(audio) else 0.0
    if peak <= 0.0:
        raise RuntimeError("empty take")
    samples = np.clip(audio / peak * PEAK, -1.0, 1.0).astype("<f4")
    subprocess.run(
        [
            "ffmpeg", "-nostdin", "-loglevel", "error", "-y",
            "-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0",
            # loudnorm works at 192 kHz; come back to 24 kHz.
            "-af", LOUDNORM, "-ar", str(SAMPLE_RATE), "-ac", "1", "-sample_fmt", "s16",
            "-c:a", "flac", "-f", "flac", out_path,
        ],
        input=samples.tobytes(),
        check=True,
        stdout=subprocess.DEVNULL,
    )
    return {"durationMs": round(len(audio) * 1000 / SAMPLE_RATE)}


def serve() -> None:
    protocol = os.fdopen(os.dup(sys.stdout.fileno()), "w", buffering=1)
    sys.stdout = sys.stderr  # keep library prints off the protocol stream
    import mlx.core as mx

    # MLX keeps freed buffers for reuse; uncapped, each worker's cache grew to over 15 GB.
    mx.set_cache_limit(CACHE_LIMIT_BYTES)
    speaker, aligner = load_models()
    # Warm up both models (first-call compilation) before taking jobs.
    align(aligner, generate(speaker, "Warm up.", 0, 120))
    protocol.write(json.dumps({"ready": True}) + "\n")
    takes: list = []
    for line in sys.stdin:
        if not line.strip():
            continue
        request = json.loads(line)
        try:
            op = request.get("op")
            if op == "take":
                answer = take(speaker, aligner, request, takes)
            elif op == "keep":
                answer = keep(takes[int(request["take"])], request["outPath"])
                takes.clear()
            elif op == "drop":
                takes.clear()
                answer = {}
            else:
                raise ValueError(f"unknown op {op!r}")
        except Exception as error:  # report and keep serving; the build fails the unit
            answer = {"error": f"{type(error).__name__}: {error}"}
        protocol.write(json.dumps(answer) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--versions", action="store_true")
    parser.add_argument("--serve", action="store_true")
    args = parser.parse_args()
    if args.versions:
        print(json.dumps(engine_info()))
    elif args.serve:
        serve()
    else:
        parser.error("pass --versions or --serve")


if __name__ == "__main__":
    main()
