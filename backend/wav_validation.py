"""Shared validation for the only audio format accepted by the ASR path."""

import io
import wave


class WavValidationError(ValueError):
    def __init__(self, message, status_code=400):
        super().__init__(message)
        self.status_code = status_code


def validate_pcm16_wav(raw: bytes, *, max_bytes: int, max_seconds: int):
    if not isinstance(raw, (bytes, bytearray)) or len(raw) < 44:
        raise WavValidationError("不是 WAV 文件")
    if len(raw) > max_bytes:
        raise WavValidationError("音频大小超限", 413)
    try:
        with wave.open(io.BytesIO(raw)) as wav:
            rate = wav.getframerate()
            channels = wav.getnchannels()
            sample_width = wav.getsampwidth()
            compression = wav.getcomptype()
            frames = wav.getnframes()
            if rate != 16000 or channels != 1 or sample_width != 2 or compression != "NONE":
                raise WavValidationError("需要 16kHz 单声道 PCM16 WAV")
            if frames <= 0 or frames / rate > max_seconds:
                raise WavValidationError("音频时长超限", 413)
            expected_bytes = frames * channels * sample_width
            payload = wav.readframes(frames)
            if len(payload) != expected_bytes or expected_bytes <= 0:
                raise WavValidationError("WAV 数据不完整")
            return rate, channels, expected_bytes
    except WavValidationError:
        raise
    except (EOFError, OSError, ValueError) as exc:
        raise WavValidationError("WAV 数据不完整") from exc
