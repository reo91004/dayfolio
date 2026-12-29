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

// relaunch keeps the process ID, so launchd, systemd and a terminal all keep tracking the program.
func relaunch(exe string, args []string) error {
	return syscall.Exec(exe, append([]string{exe}, args...), os.Environ())
}
func diskFree(p string) (uint64, error) {
	var s syscall.Statfs_t
	e := syscall.Statfs(p, &s)
	return uint64(s.Bavail) * uint64(s.Bsize), e
}
func hideWindow(c *exec.Cmd) {}

// killTree makes a cancelled command end together with the programs it started.
func killTree(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = func() error { return syscall.Kill(-c.Process.Pid, syscall.SIGTERM) }
}
