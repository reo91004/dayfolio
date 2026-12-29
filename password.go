package main

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

// Password is what the hub stores. The password itself is never written.
type Password struct {
	Salt, Key []byte
	Rounds    int
}

var passwordRounds = 600000 // tests lower it

func newPassword(s string) (Password, error) {
	p := Password{Salt: make([]byte, 16), Rounds: passwordRounds}
	rand.Read(p.Salt)
	var e error
	p.Key, e = pbkdf2.Key(sha256.New, s, p.Salt, p.Rounds, 32)
	return p, e
}
func (p Password) matches(s string) bool {
	if len(p.Key) == 0 {
		return false
	}
	k, e := pbkdf2.Key(sha256.New, s, p.Salt, p.Rounds, len(p.Key))
	return e == nil && subtle.ConstantTimeCompare(k, p.Key) == 1
}

type attempts struct {
	since time.Time
	count int
}

// allow is called with the hub locked. The proxy hides visitor addresses, so limits are per account.
func (h *Hub) allow(key string, limit int, per time.Duration) bool {
	a := h.tries[key]
	if time.Since(a.since) > per {
		a = attempts{since: time.Now()}
	}
	a.count++
	h.tries[key] = a
	return a.count <= limit
}

// checkPassword does the slow hashing without holding the hub lock. It returns the account that signs in.
func (h *Hub) checkPassword(me string, q *HubRequest) (string, error) {
	if q.Op == "login" {
		me = ""
		h.Lock()
		for k, p := range h.db.People {
			if sameName(p.Nick, q.Nick) {
				me = k
			}
		}
		stored := h.db.Passwords[me]
		ok := len(stored.Key) == 0 || h.allow(me, 10, 15*time.Minute)
		h.Unlock()
		if !ok {
			return "", errors.New("로그인 시도가 너무 많습니다. 15분 뒤에 다시 시도하세요")
		}
		if !stored.matches(q.Password) {
			return "", errors.New("닉네임이나 비밀번호가 맞지 않습니다")
		}
		return me, nil
	}
	if utf8.RuneCountInString(q.Password) < 8 {
		return "", errors.New("비밀번호는 8자 이상으로 정하세요")
	}
	h.Lock()
	var e error
	switch {
	case q.Op == "signup" && !h.db.Open:
		e = errClosed
	case q.Op == "signup" && !uniqueName(h.db, strings.TrimSpace(q.Nick)):
		e = errName
	case !h.allow(q.Op+me, 60, time.Hour):
		e = errors.New("요청이 너무 많습니다. 한 시간 뒤에 다시 시도하세요")
	}
	h.Unlock()
	if e != nil {
		return "", e
	}
	q.hashed, e = newPassword(q.Password)
	return me, e
}
