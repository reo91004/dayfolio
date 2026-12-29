package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"unsafe"
)

// Tokens are encrypted with DPAPI, which only this Windows account can undo.

type dataBlob struct {
	size uint32
	data *byte
}

var crypt32 = syscall.NewLazyDLL("crypt32.dll")

func dpapi(proc string, in []byte) ([]byte, error) {
	if len(in) == 0 {
		return nil, errors.New("빈 로그인 정보입니다")
	}
	src := dataBlob{uint32(len(in)), &in[0]}
	var dst dataBlob
	const uiForbidden = 1
	ok, _, e := crypt32.NewProc(proc).Call(uintptr(unsafe.Pointer(&src)), 0, 0, 0, 0, uiForbidden, uintptr(unsafe.Pointer(&dst)))
	if ok == 0 {
		return nil, e
	}
	defer syscall.LocalFree(syscall.Handle(unsafe.Pointer(dst.data)))
	return append([]byte(nil), unsafe.Slice(dst.data, dst.size)...), nil
}

var secretSave, secretLoad, secretDelete = dpapiSave, dpapiLoad, dpapiDelete

func secretFile(root, name string) string { return filepath.Join(root, "secret-"+name+".dat") }

func dpapiSave(root, name, value string) (bool, error) {
	b, e := dpapi("CryptProtectData", []byte(value))
	if e != nil {
		return false, e
	}
	return false, atom(secretFile(root, name), b)
}

func dpapiLoad(root, name string) (string, error) {
	b, e := os.ReadFile(secretFile(root, name))
	if e != nil {
		return "", e
	}
	b, e = dpapi("CryptUnprotectData", b)
	return string(b), e
}

func dpapiDelete(root, name string) error {
	if e := os.Remove(secretFile(root, name)); e != nil && !os.IsNotExist(e) {
		return e
	}
	return nil
}
