#!/usr/bin/env python3
"""Локальная расшифровка голосового (faster-whisper, модель из кэша HF).
Запуск: python3 tools/transcribe.py <audio-file> → печатает текст в stdout.
ENV: WHISPER_MODEL (default small), WHISPER_LANG (default ru)."""
import os
import sys
import warnings

warnings.filterwarnings('ignore')

from faster_whisper import WhisperModel  # noqa: E402


def main() -> None:
    path = sys.argv[1]
    model = WhisperModel(
        os.environ.get('WHISPER_MODEL', 'small'),
        device='cpu',
        compute_type='int8',
        local_files_only=True,
    )
    segments, _info = model.transcribe(
        path,
        language=os.environ.get('WHISPER_LANG', 'ru'),
        beam_size=1,
        vad_filter=True,
    )
    text = ' '.join(s.text.strip() for s in segments).strip()
    sys.stdout.write(text)


if __name__ == '__main__':
    main()
