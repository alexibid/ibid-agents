"""Perceptual quality score (SSIM on luminance blocks) and the smallest encoding above a floor."""
import io

import numpy
from PIL import Image

BLOCK = 8
C1, C2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
QUALITY_STEPS = range(95, 39, -5)


def luminance_blocks(image):
    grey = numpy.asarray(image.convert("L"), dtype=numpy.float64)
    rows, columns = (grey.shape[0] // BLOCK) * BLOCK, (grey.shape[1] // BLOCK) * BLOCK
    return grey[:rows, :columns].reshape(rows // BLOCK, BLOCK, columns // BLOCK, BLOCK).swapaxes(1, 2).reshape(-1, BLOCK * BLOCK)


def ssim(reference, candidate):
    if reference.size != candidate.size:
        raise ValueError("the images must have the same size to be scored")
    first, second = luminance_blocks(reference), luminance_blocks(candidate)
    mean_first, mean_second = first.mean(axis=1), second.mean(axis=1)
    variance_first, variance_second = first.var(axis=1), second.var(axis=1)
    covariance = ((first - mean_first[:, None]) * (second - mean_second[:, None])).mean(axis=1)
    top = (2 * mean_first * mean_second + C1) * (2 * covariance + C2)
    bottom = (mean_first**2 + mean_second**2 + C1) * (variance_first + variance_second + C2)
    return float((top / bottom).mean())


def encoded_webp(image, quality):
    buffer = io.BytesIO()
    image.save(buffer, "WEBP", quality=quality, method=6)
    return buffer.getvalue()


def smallest_above(image, floor):
    attempts = []
    for quality in QUALITY_STEPS:
        data = encoded_webp(image, quality)
        score = ssim(image, Image.open(io.BytesIO(data)))
        attempts.append((len(data), quality, score, data))
    passing = [attempt for attempt in attempts if attempt[2] >= floor]
    size, quality, score, data = min(passing) if passing else max(attempts, key=lambda attempt: attempt[2])
    return data, quality, score, bool(passing)
