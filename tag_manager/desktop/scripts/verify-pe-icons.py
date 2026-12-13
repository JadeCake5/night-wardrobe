import argparse
import ctypes
import io
import json
import struct
from ctypes import wintypes
from pathlib import Path

from PIL import Image

parser = argparse.ArgumentParser()
parser.add_argument("executable", type=Path)
parser.add_argument("--output-dir", type=Path, required=True)
args = parser.parse_args()
expected_dir = Path(__file__).resolve().parents[1] / "resources" / "icons"
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.LoadLibraryExW.argtypes = [wintypes.LPCWSTR, wintypes.HANDLE, wintypes.DWORD]
kernel.LoadLibraryExW.restype = wintypes.HMODULE
kernel.FindResourceW.argtypes = [wintypes.HMODULE, ctypes.c_void_p, ctypes.c_void_p]
kernel.FindResourceW.restype = wintypes.HRSRC
kernel.SizeofResource.argtypes = [wintypes.HMODULE, wintypes.HRSRC]
kernel.SizeofResource.restype = wintypes.DWORD
kernel.LoadResource.argtypes = [wintypes.HMODULE, wintypes.HRSRC]
kernel.LoadResource.restype = wintypes.HGLOBAL
kernel.LockResource.argtypes = [wintypes.HGLOBAL]
kernel.LockResource.restype = ctypes.c_void_p
kernel.FreeLibrary.argtypes = [wintypes.HMODULE]
callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMODULE, ctypes.c_void_p, ctypes.c_void_p, wintypes.LPARAM)
kernel.EnumResourceNamesW.argtypes = [wintypes.HMODULE, ctypes.c_void_p, callback_type, wintypes.LPARAM]
module = kernel.LoadLibraryExW(str(args.executable.resolve()), None, 2)
if not module:
    raise ctypes.WinError(ctypes.get_last_error())

def resource(kind, name):
    handle = kernel.FindResourceW(module, name, kind)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    size = kernel.SizeofResource(module, handle)
    return ctypes.string_at(kernel.LockResource(kernel.LoadResource(module, handle)), size)

groups = []
@callback_type
def collect(_module, _kind, name, _param):
    groups.append(resource(14, name))
    return True

results = []
try:
    if not kernel.EnumResourceNamesW(module, 14, collect, 0):
        raise ctypes.WinError(ctypes.get_last_error())
    args.output_dir.mkdir(parents=True, exist_ok=True)
    for index, group in enumerate(groups):
        count = struct.unpack_from("<H", group, 4)[0]
        entries, blobs, sizes = [], [], []
        offset = 6 + count * 16
        for frame in range(count):
            width, height, colors, reserved, planes, bits, length, identifier = struct.unpack_from("<BBBBHHIH", group, 6 + frame * 14)
            blob = resource(3, identifier)
            if len(blob) != length:
                raise ValueError("PE icon resource length mismatch")
            entries.append(struct.pack("<BBBBHHII", width, height, colors, reserved, planes, bits, length, offset))
            blobs.append(blob)
            offset += length
            size = width or 256
            single = struct.pack("<HHH", 0, 1, 1) + struct.pack("<BBBBHHII", width, height, colors, reserved, planes, bits, length, 22) + blob
            actual = Image.open(io.BytesIO(single)).convert("RGBA")
            expected = Image.open(expected_dir / f"icon-{size}.png").convert("RGBA")
            if actual.size != expected.size or actual.tobytes() != expected.tobytes():
                raise ValueError(f"PE icon pixels differ at {size}px")
            sizes.append(size)
        if sorted(sizes) != [16, 24, 32, 48, 64, 128, 256]:
            raise ValueError(f"Unexpected PE icon sizes: {sizes}")
        output = args.output_dir / f"{args.executable.stem}-{index}.ico"
        output.write_bytes(struct.pack("<HHH", 0, 1, count) + b"".join(entries) + b"".join(blobs))
        results.append({"sizes": sizes, "pixelsMatch": True, "extracted": str(output)})
finally:
    kernel.FreeLibrary(module)
print(json.dumps({"executable": str(args.executable), "groups": results}, ensure_ascii=False))
