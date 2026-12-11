#!/usr/bin/env bash
# Generate small test media for unit / E2E tests. Output: tests/fixtures/out/
# 320x180, 30fps, 3s. Requires ffmpeg with libx264, libx265, libsvtav1 (or libaom-av1), libopus.
set -euo pipefail
cd "$(dirname "$0")"
OUT=out
mkdir -p "$OUT"
FF="ffmpeg -hide_banner -loglevel error -y"
D=3
V="testsrc2=size=320x180:rate=30:duration=$D"
A1="sine=frequency=1000:sample_rate=48000:duration=$D"
A4="sine=frequency=440:sample_rate=48000:duration=$D"

# H.264 + AAC (pattern A)
$FF -f lavfi -i "$V" -f lavfi -i "$A1" -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 30 \
  -c:a aac -b:a 96k -shortest -movflags +faststart "$OUT/h264_a.mp4"
# H.264 + AAC (pattern B: hue-rotated, 440Hz)
$FF -f lavfi -i "$V" -f lavfi -i "$A4" -vf "hue=h=120" -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 30 \
  -c:a aac -b:a 96k -shortest -movflags +faststart "$OUT/h264_b.mp4"
# HEVC (hvc1 tag) + AAC
$FF -f lavfi -i "smptebars=size=320x180:rate=30:duration=$D" -f lavfi -i "$A1" -c:v libx265 -preset ultrafast \
  -x265-params log-level=error -pix_fmt yuv420p -tag:v hvc1 -c:a aac -b:a 96k -shortest -movflags +faststart "$OUT/hevc.mp4"
# AV1 + Opus
if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libsvtav1; then
  AV1="-c:v libsvtav1 -preset 12 -svtav1-params fast-decode=1"
else
  AV1="-c:v libaom-av1 -cpu-used 8 -row-mt 1"
fi
$FF -f lavfi -i "$V" -f lavfi -i "$A4" -vf "hue=h=240" $AV1 -pix_fmt yuv420p -g 30 \
  -c:a libopus -b:a 64k -shortest -movflags +faststart "$OUT/av1.mp4"
# Rotated: coded 320x180, display matrix 90deg -> displayed 180x320
$FF -display_rotation:v:0 90 -i "$OUT/h264_a.mp4" -c copy -movflags +faststart "$OUT/rotated.mp4" 2>/dev/null || \
  $FF -i "$OUT/h264_a.mp4" -c copy -metadata:s:v:0 rotate=90 -movflags +faststart "$OUT/rotated.mp4"
# No audio
$FF -f lavfi -i "$V" -vf "hue=h=60" -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 30 -an -movflags +faststart "$OUT/noaudio.mp4"

for f in "$OUT"/*.mp4; do
  printf '%-22s ' "$(basename "$f")"
  ffprobe -v error -show_entries stream=codec_type,codec_name,width,height:stream_side_data=rotation -of csv=p=0 "$f" | tr '\n' ' '
  echo
done
