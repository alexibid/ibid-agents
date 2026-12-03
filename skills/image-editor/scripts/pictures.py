#!/usr/bin/env python3
"""Local high density work for pictures: upscale with Upscayl and compare before with after."""
import argparse
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

UPSCAYL = Path(os.environ.get("UPSCAYL_RESOURCES", "/Applications/Upscayl.app/Contents/Resources"))
MODEL_SCALE = 4
RATIO_TOLERANCE = 0.005
PANEL_HEIGHT = 900
ZOOM_SHARE = 0.25
ZOOM_SIDE = 600
GAP = 24
LABEL_HEIGHT = 32


class PictureError(Exception):
    pass


def opened(path):
    image = ImageOps.exif_transpose(Image.open(path))
    return image.convert("RGBA" if image.has_transparency_data else "RGB")


def described(path):
    with Image.open(path) as image:
        return {"file": str(path), "width": image.width, "height": image.height,
                "format": image.format, "bytes": Path(path).stat().st_size}


def outside_repository(path):
    target = Path(path).resolve()
    if any((folder / ".git").exists() for folder in target.parents):
        raise PictureError(f"{target} is inside a git repository; write previews outside it")
    return target


def density_size(size, minimum):
    width, height = size
    scale = max(minimum[0] / width, minimum[1] / height)
    if scale > MODEL_SCALE:
        raise PictureError(f"{width}x{height} cannot reach {minimum[0]}x{minimum[1]} at {MODEL_SCALE}x")
    return math.ceil(width * scale - 1e-6), math.ceil(height * scale - 1e-6)


def enlarged(image, model):
    binary = UPSCAYL / "bin" / "upscayl-bin"
    if not binary.exists():
        raise PictureError("Upscayl is not installed; ask the user before installing it")
    with tempfile.TemporaryDirectory() as folder:
        source, result = Path(folder) / "source.png", Path(folder) / "result.png"
        image.save(source)
        command = [str(binary), "-i", str(source), "-o", str(result), "-m", str(UPSCAYL / "models"),
                   "-n", model, "-s", str(MODEL_SCALE), "-f", "png"]
        finished = subprocess.run(command, capture_output=True, text=True)
        if finished.returncode != 0 or not result.exists():
            raise PictureError(f"Upscayl failed: {finished.stderr.strip()[-400:]}")
        return opened(result)


def upscale(arguments):
    output = outside_repository(arguments.output)
    image = opened(arguments.input)
    minimum = tuple(int(side) for side in arguments.min.split("x"))
    size = density_size(image.size, minimum)
    enlarged(image, arguments.model).resize(size, Image.Resampling.LANCZOS).save(output, quality=arguments.quality, method=6)
    return {"before": described(arguments.input), "after": described(output), "model": arguments.model}


def enlarge(arguments):
    output = Path(arguments.output)
    if output.exists():
        raise PictureError(f"{output} already exists; no file is ever overwritten")
    image = opened(arguments.input)
    if arguments.min_width <= image.width:
        raise PictureError(f"{arguments.input} is already {image.width} px wide; nothing to enlarge")
    height = math.ceil(image.height * arguments.min_width / image.width - 1e-6)
    density_size(image.size, (arguments.min_width, height))
    result = enlarged(image, arguments.model).resize((arguments.min_width, height), Image.Resampling.LANCZOS)
    result.save(output, quality=arguments.quality, method=6)
    return {"before": described(arguments.input), "after": described(output), "model": arguments.model}


def checked_ratio(before, after):
    drift = abs((after.width / after.height) / (before.width / before.height) - 1)
    if drift > RATIO_TOLERANCE:
        raise PictureError(f"the ratio changed by {drift:.1%}: the candidate is distorted or cropped")


def zoomed(image, focus):
    side = round(min(image.size) * ZOOM_SHARE)
    left = min(max(round(image.width * focus[0] - side / 2), 0), image.width - side)
    top = min(max(round(image.height * focus[1] - side / 2), 0), image.height - side)
    return image.crop((left, top, left + side, top + side)).resize((ZOOM_SIDE, ZOOM_SIDE), Image.Resampling.BICUBIC)


def fitted(image):
    width = round(image.width * PANEL_HEIGHT / image.height)
    return image.resize((width, PANEL_HEIGHT), Image.Resampling.BICUBIC)


def sheet_of(rows):
    width = max(sum(panel.width for panel in row) + GAP * (len(row) + 1) for row in rows)
    height = sum(row[0].height + LABEL_HEIGHT + GAP for row in rows) + GAP
    sheet = Image.new("RGB", (width, height), "white")
    pen, top = ImageDraw.Draw(sheet), GAP
    for row in rows:
        left = GAP
        for label, panel in zip(("BEFORE", "AFTER"), row):
            pen.text((left, top), label, fill="black")
            sheet.paste(panel, (left, top + LABEL_HEIGHT), panel if panel.mode == "RGBA" else None)
            left += panel.width + GAP
        top += row[0].height + LABEL_HEIGHT + GAP
    return sheet


def compare(arguments):
    output = outside_repository(arguments.output)
    before, after = opened(arguments.before), opened(arguments.after)
    checked_ratio(before, after)
    focus = tuple(float(part) for part in arguments.focus.split(","))
    shown_before = before.resize(after.size, Image.Resampling.BICUBIC)
    sheet_of([[fitted(shown_before), fitted(after)], [zoomed(shown_before, focus), zoomed(after, focus)]]).save(output)
    return {"before": described(arguments.before), "after": described(arguments.after), "comparison": str(output)}


def parsed_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    larger = commands.add_parser("upscale", help="4x with Upscayl, then down to the minimum size")
    larger.add_argument("input")
    larger.add_argument("output")
    larger.add_argument("--min", required=True, help="smallest WIDTHxHEIGHT the result must reach")
    larger.add_argument("--model", default="upscayl-standard-4x")
    larger.add_argument("--quality", type=int, default=90)
    larger.set_defaults(action=upscale)
    wider = commands.add_parser("enlarge", help="4x with Upscayl, then down to a width, keeping the ratio")
    wider.add_argument("input")
    wider.add_argument("output")
    wider.add_argument("--min-width", type=int, required=True, help="width in pixels the result must have")
    wider.add_argument("--model", default="upscayl-standard-4x")
    wider.add_argument("--quality", type=int, default=95)
    wider.set_defaults(action=enlarge)
    side_by_side = commands.add_parser("compare", help="full view and zoomed crop, before and after")
    side_by_side.add_argument("before")
    side_by_side.add_argument("after")
    side_by_side.add_argument("output")
    side_by_side.add_argument("--focus", default="0.5,0.5", help="zoom centre as fractions x,y")
    side_by_side.set_defaults(action=compare)
    return parser.parse_args()


def main():
    arguments = parsed_arguments()
    try:
        result = arguments.action(arguments)
    except PictureError as error:
        sys.exit(str(error))
    json.dump(result, sys.stdout, indent=2)
    print()


if __name__ == "__main__":
    main()
