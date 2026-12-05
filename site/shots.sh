#!/bin/sh
# The app's pictures on the site and in the README, shot again (each release, or when the window's look changes):
# `site/shots.sh`. Scenes from app/test/look.sh, each light and dark, with scripted turns (no model is asked), all in
# the showcase project (Hamster Farm):
# - the home page's, into site/shots/<name>-<light|dark>.webp, at most 1920 wide (the page shows them at 960 at most):
#   `projects-sidebar` (projects: the hero), `draft` (draft: a project's conversation before its first message), `lead`
#   (lead: a project's conversation at work; board: its board with lanes on other machines; question: a decision in its thread),
#   `browser-drive` (browser: the agent's steps through a page), and the phone from `projects-sidebar` (phone).
#   site/home.ts names them, with their sizes.
# - `header`, the README's header: docs/header.webp and header-dark.webp (1600 wide, the window's corners rounded), and
#   the link preview, site/og.jpg (1200×630, light).
# `SHOTS=<dir> site/shots.sh` converts what an earlier run left in <dir> (one look.sh folder per scene, named as the
# scene) instead of shooting again. Needs ImageMagick (magick) and cwebp.
set -e
cd "$(dirname "$0")/.."
for tool in magick cwebp; do command -v $tool >/dev/null || { echo "site/shots.sh: needs $tool" >&2; exit 1; }; done
if [ -z "$SHOTS" ]; then
  SHOTS="$(mktemp -d)"
  trap 'rm -rf "$SHOTS"' EXIT
  for scene in projects-sidebar draft lead browser-drive header; do app/test/look.sh "$SHOTS/$scene" $scene; done
fi

mkdir -p site/shots
# shot <name> <scene>/<file without its theme>: the light and dark frames, at most 1920 wide.
shot() {
  for theme in light dark; do
    magick "$SHOTS/$2-$theme.png" -resize '1920x>' "$SHOTS/site-$1-$theme.png"
    cwebp -quiet -q 82 "$SHOTS/site-$1-$theme.png" -o "site/shots/$1-$theme.webp"
  done
}
shot projects projects-sidebar/open
shot phone projects-sidebar/phone
shot draft draft/draft
shot lead lead/lead-wide
shot board lead/lead-board-remote
shot question lead/lead-gate-card
shot browser browser-drive/browser-drive-strip

for theme in light dark; do
  # The window's corners, as macOS rounds them (10pt), at 1600 wide.
  magick "$SHOTS/header/header-$theme.png" -resize 1600x \
    \( +clone -alpha extract -fill black -colorize 100 -fill white -draw 'roundrectangle 0,0 %[fx:w-1],%[fx:h-1] 11,11' \) \
    -alpha off -compose CopyOpacity -composite "$SHOTS/header-$theme.png"
  suffix=$([ $theme = light ] || echo -dark)
  cwebp -quiet -q 80 -alpha_q 100 "$SHOTS/header-$theme.png" -o "docs/header$suffix.webp"
done
magick "$SHOTS/header/header-light.png" -resize 1200x -gravity center -crop 1200x630+0+0 +repage -quality 85 site/og.jpg
for f in site/shots/*-light.webp; do echo "$(basename "$f" -light.webp) $(magick identify -format '%wx%h' "$f")"; done
ls -l docs/header*.webp site/og.jpg
