#!/bin/sh
# Installs or updates Dayfolio for the current user on macOS and Linux. No administrator rights needed.
#   curl -fsSL https://raw.githubusercontent.com/reo91004/dayfolio/main/install.sh | sh
set -eu
base=${DAYFOLIO_RELEASE:-https://github.com/reo91004/dayfolio/releases/latest/download}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

case $(uname -s) in
Darwin)
  apps=/Applications
  [ -w "$apps" ] || { apps=$HOME/Applications; mkdir -p "$apps"; }
  curl -fL --progress-bar -o "$tmp/app.zip" "$base/Dayfolio-mac.zip"
  ditto -x -k "$tmp/app.zip" "$tmp"
  # Run the download once before touching the installed copy.
  "$tmp/Dayfolio.app/Contents/MacOS/Dayfolio" version
  # Move the old copy aside first so a failed copy never leaves a half-replaced app.
  if [ -e "$apps/Dayfolio.app" ]; then mv "$apps/Dayfolio.app" "$tmp/old.app"; fi
  if ! ditto "$tmp/Dayfolio.app" "$apps/Dayfolio.app"; then
    rm -rf "$apps/Dayfolio.app"
    [ ! -e "$tmp/old.app" ] || mv "$tmp/old.app" "$apps/Dayfolio.app"
    exit 1
  fi
  echo "설치 완료: $apps/Dayfolio.app"
  ;;
Linux)
  case $(uname -m) in
  x86_64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "지원하지 않는 CPU입니다: $(uname -m)" >&2; exit 1 ;;
  esac
  bin=$HOME/.local/bin
  mkdir -p "$bin"
  trap 'rm -rf "$tmp" "$bin/.dayfolio.new"' EXIT
  curl -fL --progress-bar -o "$bin/.dayfolio.new" "$base/Dayfolio-linux-$arch"
  chmod 755 "$bin/.dayfolio.new"
  # Run the download once, then rename it over the old file. A running copy keeps its own inode.
  "$bin/.dayfolio.new" version
  mv -f "$bin/.dayfolio.new" "$bin/dayfolio"
  "$bin/dayfolio" desktop
  echo "설치 완료: $bin/dayfolio"
  if ! PATH="$PATH:/usr/sbin:/sbin" ldconfig -p | grep -q 'libwebkit2gtk-4\.1\.so\.0'; then
    echo "앱 창을 열려면 WebKitGTK가 필요합니다. 다음 명령을 실행하세요: sudo apt install libwebkit2gtk-4.1-0"
  fi
  ;;
*)
  echo "Windows에서는 Dayfolio-windows-setup.exe를 사용하세요." >&2
  exit 1
  ;;
esac
