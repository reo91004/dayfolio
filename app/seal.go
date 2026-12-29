package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
)

// journalKey encrypts a journal before it leaves this computer. The server only gets the results.
type journalKey []byte

func newJournalKey() journalKey {
	k := make(journalKey, 32)
	rand.Read(k)
	return k
}
func (k journalKey) derive(s string) []byte {
	h := hmac.New(sha256.New, k)
	h.Write([]byte(s))
	return h.Sum(nil)
}

// name hides a date or a file behind a value that only this key produces.
func (k journalKey) name(s string) string { return hex.EncodeToString(k.derive(s)) }
func (k journalKey) id() string           { return k.name("id") }

func sealer(key []byte) cipher.AEAD {
	b, e := aes.NewCipher(key)
	if e != nil {
		panic(e)
	}
	a, e := cipher.NewGCM(b)
	if e != nil {
		panic(e)
	}
	return a
}

// seal binds the contents to their name, so the server cannot exchange two items.
func (k journalKey) seal(name string, plain []byte) []byte {
	a := sealer(k.derive("items"))
	nonce := make([]byte, a.NonceSize(), a.NonceSize()+len(plain)+a.Overhead())
	rand.Read(nonce)
	return a.Seal(nonce, nonce, plain, []byte(name))
}

var errSealed = errors.New("서버에 있는 일지를 이 기기의 열쇠로 열 수 없습니다")

func (k journalKey) open(name string, data []byte) ([]byte, error) {
	a := sealer(k.derive("items"))
	if len(data) < a.NonceSize() {
		return nil, errSealed
	}
	plain, e := a.Open(nil, data[:a.NonceSize()], data[a.NonceSize():], []byte(name))
	if e != nil {
		return nil, errSealed
	}
	return plain, nil
}

// wrap locks the key with the account's password.
func (k journalKey) wrap(password string) (WrappedKey, error) {
	w := WrappedKey{ID: k.id(), Salt: make([]byte, 16), Rounds: passwordRounds}
	rand.Read(w.Salt)
	lock, e := pbkdf2.Key(sha256.New, password, w.Salt, w.Rounds, 32)
	if e != nil {
		return w, e
	}
	w.Data = journalKey(lock).seal("key", k)
	return w, nil
}
func (w WrappedKey) unwrap(password string) (journalKey, error) {
	lock, e := pbkdf2.Key(sha256.New, password, w.Salt, w.Rounds, 32)
	if e != nil {
		return nil, e
	}
	k, e := journalKey(lock).open("key", w.Data)
	if e != nil || journalKey(k).id() != w.ID {
		return nil, errors.New("비밀번호가 맞지 않습니다")
	}
	return k, nil
}

// Attachments are encrypted in pieces. Every file has a key of its own made from its contents' hash,
// so a counter is enough to keep the pieces apart. The reader checks that hash afterwards.
const sealedPiece = 1 << 20

func sealedSize(n int64) int64 { return n + (n+sealedPiece-1)/sealedPiece*16 }

type sealedFile struct {
	src    io.Reader
	aead   cipher.AEAD
	piece  []byte
	left   []byte
	count  uint64
	opened bool // decrypt instead of encrypt
}

func (k journalKey) sealFile(sha string, src io.Reader) io.Reader {
	return &sealedFile{src: src, aead: sealer(k.derive("contents of " + sha)), piece: make([]byte, sealedPiece, sealedPiece+16)}
}
func (k journalKey) openFile(sha string, src io.Reader) io.Reader {
	return &sealedFile{src: src, aead: sealer(k.derive("contents of " + sha)), piece: make([]byte, sealedPiece+16), opened: true}
}
func (f *sealedFile) Read(p []byte) (int, error) {
	if len(f.left) == 0 {
		n, e := io.ReadFull(f.src, f.piece)
		if n == 0 {
			return 0, e
		}
		if e != nil && e != io.ErrUnexpectedEOF {
			return 0, e
		}
		nonce := make([]byte, f.aead.NonceSize())
		binary.BigEndian.PutUint64(nonce, f.count)
		f.count++
		if f.opened {
			f.left, e = f.aead.Open(f.piece[:0], nonce, f.piece[:n], nil)
			if e != nil {
				return 0, errSealed
			}
		} else {
			f.left = f.aead.Seal(f.piece[:0], nonce, f.piece[:n], nil)
		}
	}
	n := copy(p, f.left)
	f.left = f.left[n:]
	return n, nil
}
