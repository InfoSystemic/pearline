"""Puts pictures side by side. Usage: sheet.py OUT.jpg WIDTH COLUMNS picture..."""
import sys
from PIL import Image
out, w, cols, files = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4:]
ims = [Image.open(f).convert('RGB') for f in files]; ims = [i.resize((w, round(i.height * w / i.width)), Image.LANCZOS) for i in ims]; ims = [i.crop((0, 0, w, min(i.height, round(w * 2.5)))) for i in ims]
rows = [ims[i:i + cols] for i in range(0, len(ims), cols)]; H = sum(max(i.height for i in r) + 16 for r in rows) + 16
s = Image.new('RGB', (cols * (w + 16) + 16, H), '#777'); y = 16
for r in rows:
    x = 16
    for i in r: s.paste(i, (x, y)); x += w + 16
    y += max(i.height for i in r) + 16
s.save(out, quality=86)
