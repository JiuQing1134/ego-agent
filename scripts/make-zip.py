import os
import sys
import zipfile

out_path, *files = sys.argv[1:]
with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for f in files:
        arc = "ego.exe" if os.path.basename(f).lower() == "ego.exe" else os.path.basename(f)
        z.write(f, arc)
print(f"zip {out_path} entries={len(files)} size={os.path.getsize(out_path)}")
