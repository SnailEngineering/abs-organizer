#!/usr/bin/env bash
# Generates build/icon.png (1024x1024, alpha) from the AI-generated source art.
# electron-builder derives the .icns, .ico and Linux sizes from that one file.
#
# The source is 1254x1254 RGB with NO alpha: a rounded-square tile rendered
# against black, with soft blurry corners of its own. macOS would draw those
# black corners as black, so the shape has to be rebuilt rather than reused.
# Every constant below was measured off the source; see the comments.
#
# Requires ImageMagick 7 (`magick`) and python3. Run from anywhere.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$root/design-sprint/app-icon-maybe.png"
out="$root/build/icon.png"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

# --- measured off the source -------------------------------------------------
TILE_X=34 TILE_Y=31 TILE_W=1186 TILE_H=1189  # the tile's bbox within the 1254 canvas
BG_TOP="srgb(22,2,76)" BG_BOT="srgb(17,1,58)"  # the tile's own vertical background gradient

# --- Apple's macOS icon grid -------------------------------------------------
# 1024 canvas, 824 body centred (100 padding), corner radius 185.4, continuous
# ("squircle") corners rather than circular arcs.
CANVAS=1024 BODY=824 PAD=100 RADIUS=185.4 SMOOTHING=0.6
SS=4  # supersample factor for the mask

# 1. The squircle path. Apple's corners are a continuous curve, not a circular
#    arc, so this is the figma-squircle construction rather than `roundrectangle`.
python3 - "$((BODY*SS))" "$(echo "$RADIUS*$SS" | bc -l)" "$SMOOTHING" > "$tmp/path.txt" <<'PY'
import math, sys
size, r, smoothing = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
budget = size / 2
p = min((1 + smoothing) * r, budget)
if r <= budget / 2:
    beta, alpha = 90 * (1 - smoothing), 0.0
else:
    dr = (r - budget / 2) / (budget / 2)
    beta, alpha = 90 * (1 - smoothing * (1 - dr)), 45 * smoothing * (1 - dr)
theta = (90 - beta) / 2
c = r * math.tan(math.radians(theta / 2)) * math.cos(math.radians(alpha))
d = c * math.tan(math.radians(alpha))
arc = math.sin(math.radians(beta / 2)) * r * math.sqrt(2)
b = (p - arc - c - d) / 3
a = 2 * b
f = lambda v: f"{v:.4f}"
print(" ".join([
    f"M {f(size-p)} 0",
    f"c {f(a)} 0 {f(a+b)} 0 {f(a+b+c)} {f(d)}",
    f"a {f(r)} {f(r)} 0 0 1 {f(arc)} {f(arc)}",
    f"c {f(d)} {f(c)} {f(d)} {f(b+c)} {f(d)} {f(a+b+c)}",
    f"L {f(size)} {f(size-p)}",
    f"c 0 {f(a)} 0 {f(a+b)} {f(-d)} {f(a+b+c)}",
    f"a {f(r)} {f(r)} 0 0 1 {f(-arc)} {f(arc)}",
    f"c {f(-c)} {f(d)} {f(-(b+c))} {f(d)} {f(-(a+b+c))} {f(d)}",
    f"L {f(p)} {f(size)}",
    f"c {f(-a)} 0 {f(-(a+b))} 0 {f(-(a+b+c))} {f(-d)}",
    f"a {f(r)} {f(r)} 0 0 1 {f(-arc)} {f(-arc)}",
    f"c {f(-d)} {f(-c)} {f(-d)} {f(-(b+c))} {f(-d)} {f(-(a+b+c))}",
    f"L 0 {f(p)}",
    f"c 0 {f(-a)} 0 {f(-(a+b))} {f(d)} {f(-(a+b+c))}",
    f"a {f(r)} {f(r)} 0 0 1 {f(arc)} {f(-arc)}",
    f"c {f(c)} {f(-d)} {f(b+c)} {f(-d)} {f(a+b+c)} {f(-d)}",
    "Z",
]))
PY
magick -size "$((BODY*SS))x$((BODY*SS))" xc:black -fill white \
  -draw "path '$(cat "$tmp/path.txt")'" -resize "${BODY}x${BODY}" "$tmp/mask.png"

# 2. Repair the source's corners. The tile's own rounded corners are baked
#    against black and its edges fade out over ~25px, so the outer rim is
#    replaced with a synthesized gradient matching the tile's own background
#    while the interior stays pristine. The seam is feathered and lands on
#    near-flat dark purple, so it does not show.
magick "$src" -crop "${TILE_W}x${TILE_H}+${TILE_X}+${TILE_Y}" +repage "$tmp/tile.png"
magick -size "${TILE_W}x${TILE_H}" gradient:"${BG_TOP}-${BG_BOT}" "$tmp/bg.png"
magick -size "${TILE_W}x${TILE_H}" xc:black -fill white \
  -draw "roundrectangle 30,30 $((TILE_W-31)),$((TILE_H-31)) 200,200" -blur 0x14 "$tmp/keep.png"
magick "$tmp/tile.png" "$tmp/keep.png" -alpha off -compose CopyOpacity -composite "$tmp/tile_a.png"
magick "$tmp/bg.png" "$tmp/tile_a.png" -compose over -composite \
  -resize "${BODY}x${BODY}!" "$tmp/body.png"

# 3. Shape the body, then inset it on the 1024 canvas with the subtle drop
#    shadow Apple's own icons carry.
magick "$tmp/body.png" "$tmp/mask.png" -alpha off -compose CopyOpacity -composite "$tmp/body_masked.png"
magick -size "${BODY}x${BODY}" xc:black "$tmp/mask.png" -alpha off -compose CopyOpacity -composite "$tmp/shadow.png"
magick -size "${CANVAS}x${CANVAS}" xc:none \
  \( "$tmp/shadow.png" -alpha set -channel A -evaluate multiply 0.34 +channel -blur 0x11 \) \
     -geometry "+${PAD}+$((PAD+10))" -composite \
  "$tmp/body_masked.png" -geometry "+${PAD}+${PAD}" -composite \
  -depth 8 -define png:color-type=6 -strip "$out"

magick identify "$out"
