#!/bin/bash
# Clips of the app, recorded from scripted runs on a made-up home (seed.mjs): `pnpm clips <name>…` (a clip's
# `<name>.clip.mjs` in this folder, or the start of its name), or `pnpm clips all`. Each into $CLIPS_OUT
# (/tmp/superego-clips unless set) as <name>.mp4 (H.264, 1920×1080, 30fps), <name>.gif (15fps, $CLIPS_GIF_WIDTH wide,
# 960 unless set) and <name>.png (its first frame); with CLIPS_KEEP=1, its
# lossless master <name>.mkv too. A failed clip leaves fail.png there. See README.md.
set -eo pipefail
cd "$(dirname "$0")/../.."
# A heavy check: it waits for a slot (../scripts/check.ts), is stopped after 10 minutes, and builds the app first if its
# sources changed.
[ "$SUPEREGO_CHECK_COMMAND" = test/clips/clips.sh ] || exec node ../scripts/check.ts --timeout SUPEREGO_CLIPS_TIMEOUT=600 test/clips/clips.sh "$@"
# A Linux box without a display: under a virtual one, big enough for the window at twice its size (clip.mjs), its
# windows shown there (harness.mjs), as a hidden one on X draws nothing.
if [ "$(uname)" = Linux ] && [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ] && [ -z "$SUPEREGO_XVFB" ]; then
  command -v xvfb-run >/dev/null || { echo "clips: no display, and no xvfb-run to make one" >&2; exit 1; }
  exec env SUPEREGO_XVFB=1 SUPEREGO_XVFB_SHOW=1 xvfb-run -a -s '-screen 0 3840x2160x24' bash "$0" "$@"
fi
command -v ffmpeg >/dev/null || { echo "clips: needs ffmpeg" >&2; exit 1; }
ALL=$(cd test/clips && ls *.clip.mjs | sed 's/\.clip\.mjs$//')
[ $# -gt 0 ] || { echo "usage: pnpm clips <name>…|all (one of: $(echo $ALL))" >&2; exit 2; }
# The clips asked for: a name, or the start of one.
CLIPS=()
for arg in "$@"; do
  if [ "$arg" = all ]; then CLIPS+=($ALL); continue; fi
  found=$(printf '%s\n' $ALL | grep -Fx "$arg" || printf '%s\n' $ALL | grep -E "^${arg}" || true)
  [ "$(printf '%s\n' "$found" | grep -c .)" = 1 ] || { echo "clips: no one clip called $arg (${found:-none})" >&2; exit 2; }
  CLIPS+=("$found")
done
node scripts/build.ts
OUT="${CLIPS_OUT:-/tmp/superego-clips}"
GIF_WIDTH="${CLIPS_GIF_WIDTH:-960}"
mkdir -p "$OUT"
unset ANTHROPIC_API_KEY ANTHROPIC_OAUTH_TOKEN OPENAI_API_KEY ELECTRON_RUN_AS_NODE
. test/run-app.sh
for name in "${CLIPS[@]}"; do
  # A home of its own for each clip, made up afresh: the projects' files and the turns their threads replay, at once.
  export SUPEREGO_HOME="$(mktemp -d)" SUPEREGO_HEADLESS=1 SUPEREGO_REPLAY_SPEED=0 TZ=Europe/Copenhagen
  export SUPEREGO_CLIP_OUT="$OUT" SUPEREGO_AGENTS="$SUPEREGO_HOME/agents"
  node test/clips/seed.mjs "$SUPEREGO_HOME" "$name"
  # The command line, as the agent's shells find it: this checkout's, on this home's daemon.
  mkdir -p "$SUPEREGO_HOME/bin"
  printf '#!/bin/sh\nexec node %s "$@"\n' "$PWD/bin/superego.ts" > "$SUPEREGO_HOME/bin/superego"
  chmod +x "$SUPEREGO_HOME/bin/superego"
  export SUPEREGO_MODEL="replay:$SUPEREGO_HOME/turns.jsonl"
  trap 'stop_started; rm -rf "$SUPEREGO_HOME"' EXIT
  # One that doesn't load would sit on Electron's error dialog: said at once instead.
  node --check "test/clips/$name.clip.mjs"
  PATH="$SUPEREGO_HOME/bin:$PATH" run_app node_modules/.bin/electron "test/clips/$name.clip.mjs"
  stop_started
  master="$SUPEREGO_CLIP_OUT/$name.mkv"
  # The MP4: H.264 at a quality that keeps text sharp, in BT.709 as players expect, playable as it downloads.
  ffmpeg -hide_banner -loglevel error -y -i "$master" \
    -vf 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p' -colorspace bt709 -color_primaries bt709 -color_trc bt709 \
    -c:v libx264 -preset slow -crf 14 -tune animation -movflags +faststart "$OUT/$name.mp4"
  # The GIF: 15fps, its palette made from the clip itself (what changes weighs most), dithered lightly.
  ffmpeg -hide_banner -loglevel error -y -i "$master" -vf "fps=15,scale=$GIF_WIDTH:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle" \
    -loop 0 "$OUT/$name.gif"
  ffmpeg -hide_banner -loglevel error -y -i "$master" -frames:v 1 "$OUT/$name.png"
  [ -n "$CLIPS_KEEP" ] || rm "$master"
  rm -rf "$SUPEREGO_HOME"
  trap - EXIT
  ls -l "$OUT/$name".{mp4,gif,png}
done
