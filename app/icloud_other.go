//go:build !darwin

package main

import "io/fs"

func dataless(fs.FileInfo) bool { return false }
