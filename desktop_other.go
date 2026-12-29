//go:build !linux

package main

import "errors"

func desktopEntry() error {
	return errors.New("이 명령은 Linux에서만 사용합니다")
}
