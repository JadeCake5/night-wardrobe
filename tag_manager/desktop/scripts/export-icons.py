import io
import struct
import sys
from pathlib import Path

from PIL import Image

source, output = map(Path, sys.argv[1:])
sizes = (16, 24, 32, 48, 64, 128, 256)
frames = []
for size in sizes:
    name = "icon-a-tray-16" if size <= 24 else "icon-a"
    image = Image.open(source / f"{name}.png").convert("RGBA")
    image = image.resize((size, size), Image.Resampling.LANCZOS)
    image.save(output / f"icon-{size}.png")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    frames.append(buffer.getvalue())

offset = 6 + 16 * len(sizes)
with (output / "icon.ico").open("wb") as target:
    target.write(struct.pack("<HHH", 0, 1, len(sizes)))
    for size, frame in zip(sizes, frames):
        target.write(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(frame), offset))
        offset += len(frame)
    for frame in frames:
        target.write(frame)

for state, name in (("idle", "icon-a-tray-16"), ("billing", "icon-a-tray-16-billing")):
    for size, suffix in ((16, ""), (32, "@2x")):
        image = Image.open(source / f"{name}.png").convert("RGBA")
        image.resize((size, size), Image.Resampling.LANCZOS).save(output / f"tray-{state}{suffix}.png")
