//go:build window

package main

import _ "embed"

//go:embed dayfolio-window-arm64
var embeddedWindow []byte

func init() { windowProgram = embeddedWindow }
