package main

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

// Password is what the hub stores. The password itself never reaches it: the app sends a value made
// from it, because the password also opens the member's journal.
type Password struct {
	Salt, Key []byte
	Rounds    int
	Journal   WrappedKey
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

// loginProof stands in for the password on the way to a server.
func loginProof(password string) (string, error) {
	k, e := pbkdf2.Key(sha256.New, password, []byte("dayfolio login"), passwordRounds, 32)
	return hex.EncodeToString(k), e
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
	if !hashRE.MatchString(q.Proof) {
		return "", errors.New("이 버전의 앱으로는 로그인할 수 없습니다. 앱을 업데이트하세요")
	}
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
		if len(stored.Key) > 0 && stored.Journal.ID == "" {
			return "", errors.New("이전 버전에서 정한 비밀번호입니다. 로그인되어 있는 기기에서 비밀번호를 다시 정하거나 서버 관리자에게 코드를 요청하세요")
		}
		if !stored.matches(q.Proof) {
			return "", errors.New("닉네임이나 비밀번호가 맞지 않습니다")
		}
		return me, nil
	}
	if !q.Key.valid() {
		return "", errors.New("일지 암호화 정보가 올바르지 않습니다")
	}
	h.Lock()
	var e error
	switch {
	case q.Op == "signup" && !h.db.Open:
		e = errClosed
	case q.Op == "signup" && !uniqueName(h.db, strings.TrimSpace(q.Nick)):
		e = errName
	case q.Op == "signup" && h.db.full():
		e = errFull
	case !h.allow(q.Op+me, 60, time.Hour):
		e = errors.New("요청이 너무 많습니다. 한 시간 뒤에 다시 시도하세요")
	}
	h.Unlock()
	if e != nil {
		return "", e
	}
	q.hashed, e = newPassword(q.Proof)
	q.hashed.Journal = q.Key
	return me, e
}
