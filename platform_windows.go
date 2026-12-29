package main

import (
	"os"
	"os/exec"
	"syscall"
)

func acquire(p string) (*os.File, error) {
	s, e := syscall.UTF16PtrFromString(p)
	if e != nil {
		return nil, e
	}
	h, e := syscall.CreateFile(s, syscall.GENERIC_READ|syscall.GENERIC_WRITE, 0, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if e != nil {
		return nil, e
	}
	return os.NewFile(uintptr(h), p), nil
}
func relaunch(exe string, args []string) error { return start(exe, args...) }
func hideWindow(c *exec.Cmd)                   { c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
func detach(c *exec.Cmd)                       {}
