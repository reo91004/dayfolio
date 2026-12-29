//go:build !windows

package main

import (
	"os"
	"os/exec"
	"syscall"
)

func acquire(p string) (*os.File, error) {
	f, e := os.OpenFile(p, os.O_RDWR|os.O_CREATE, 0600)
	if e != nil {
		return nil, e
	}
	if e = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		f.Close()
		return nil, e
	}
	return f, nil
}
func hideWindow(c *exec.Cmd) {}
func detach(c *exec.Cmd)     { c.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }
