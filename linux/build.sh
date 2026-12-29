#!/bin/sh
# Builds the window program for this machine. Needs libwebkit2gtk-4.1-dev.
# It is embedded into the Go program: go build -tags window ./app
set -eu
cd "$(dirname "$0")"
cc -O2 -s -Wall -Werror -Wno-deprecated-declarations -o "../app/dayfolio-window-$(dpkg --print-architecture)" \
  window.c $(pkg-config --cflags --libs webkit2gtk-4.1)
