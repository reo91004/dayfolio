package main

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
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
	// The installer asks to close Dayfolio while this name exists (AppMutex in windows-setup.iss).
	windows.CreateMutex(nil, false, windows.StringToUTF16Ptr("Dayfolio"))
	return os.NewFile(uintptr(h), p), nil
}
func diskFree(p string) (uint64, error) {
	s, e := syscall.UTF16PtrFromString(p)
	if e != nil {
		return 0, e
	}
	var free uint64
	ok, _, e := syscall.NewLazyDLL("kernel32.dll").NewProc("GetDiskFreeSpaceExW").Call(uintptr(unsafe.Pointer(s)), uintptr(unsafe.Pointer(&free)), 0, 0)
	if ok == 0 {
		return 0, e
	}
	return free, nil
}
func relaunch(exe string, args []string) error { return start(exe, args...) }
func hideWindow(c *exec.Cmd)                   { c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }

// killTree makes a cancelled command end together with the programs it started.
func killTree(c *exec.Cmd) {
	hideWindow(c)
	c.Cancel = func() error {
		k := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(c.Process.Pid))
		hideWindow(k)
		return k.Run()
	}
}
