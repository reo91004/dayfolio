package main

import (
	"io/fs"
	"syscall"
)

// dataless reports a file that iCloud keeps without its contents. Reading it would wait for the network.
func dataless(i fs.FileInfo) bool {
	s, ok := i.Sys().(*syscall.Stat_t)
	return ok && s.Flags&0x40000000 != 0 // SF_DATALESS
}
