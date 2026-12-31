package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

func validLecture(l Lecture) bool {
	u, e := url.Parse(l.URL)
	return e == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil &&
		len(l.URL) <= 4096 && !strings.ContainsAny(l.URL, " \t\r\n<>\\") && strings.TrimSpace(l.Title) != "" &&
		len(l.Title) <= 500 && len(l.Progress) <= 1024
}
func mdPath(p string) string {
	return (&url.URL{Path: p}).EscapedPath()
}
func verifyObject(path string, f File) error {
	info, e := os.Lstat(path)
	if e != nil {
		return e
	}
	if !info.Mode().IsRegular() || info.Size() != f.Size {
		return errors.New("자료 크기가 다릅니다")
	}
	r, e := os.Open(path)
	if e != nil {
		return e
	}
	defer r.Close()
	h := sha256.New()
	n, e := io.Copy(h, r)
	if e != nil {
		return e
	}
	if n != f.Size || hex.EncodeToString(h.Sum(nil)) != f.SHA {
		return fmt.Errorf("원본을 확인해 주세요. %s", f.Name)
	}
	return nil
}
func (db *Store) sweep(old State) {
	keep := map[string]bool{}
	for _, v := range db.s.Entries {
		for _, f := range v.Files {
			keep[f.SHA] = true
		}
	}
	gone := db.stale
	for _, v := range old.Entries {
		for _, f := range v.Files {
			gone = append(gone, f.SHA)
		}
	}
	db.stale = nil
	for _, sha := range gone {
		if keep[sha] {
			continue
		}
		if e := os.Remove(db.path("objects", sha)); e != nil && !os.IsNotExist(e) {
			db.stale = append(db.stale, sha)
		}
		// The words that questions about it were answered from are a copy, too, and so is its translation.
		for _, name := range []string{"text.json", translationFile, passageFile} {
			os.Remove(db.path("assistant", "papers", sha[:min(12, len(sha))], name))
		}
	}
}

// place moves a verified copy into the store and reports whether the original is new.
// An intact original is reused; a damaged one is replaced. All writers hold the store lock.
func (db *Store) place(temp string, f File) (bool, error) {
	dst := db.file("", f)
	old := verifyObject(dst, f)
	if old == nil {
		return false, nil
	}
	if e := os.MkdirAll(filepath.Dir(dst), 0700); e != nil {
		return false, e
	}
	if e := os.Rename(temp, dst); e != nil {
		return false, e
	}
	return os.IsNotExist(old), nil
}
func (db *Store) upgrade() error {
	// A v1 journal remains usable until the v2 index is committed. Old objects are unlinked last.
	if err := os.MkdirAll(db.path("objects"), 0700); err != nil {
		return err
	}
	n := db.clone()
	n.Version = 2
	done := map[string]bool{}
	oldPaths := []string{}
	for d, v := range n.Entries {
		for _, f := range v.Files {
			src := db.path("files", d, f.ID, f.Name)
			if e := verifyObject(src, f); e != nil {
				return fmt.Errorf("기존 첨부 확인을 위해 변환을 중단했습니다. %w", e)
			}
			oldPaths = append(oldPaths, src)
			if done[f.SHA] {
				continue
			}
			dst := db.file(d, f)
			if e := os.Link(src, dst); e != nil {
				if !os.IsExist(e) {
					if e = copyVerified(src, dst, f); e != nil {
						return e
					}
				}
				if e = verifyObject(dst, f); e != nil {
					return e
				}
			}
			done[f.SHA] = true
		}
	}
	if e := db.commit(n); e != nil {
		return e
	}
	for _, src := range oldPaths {
		_ = os.Remove(src)
		_ = os.Remove(filepath.Dir(src))
		_ = os.Remove(filepath.Dir(filepath.Dir(src)))
	}
	return nil
}
func copyVerified(src, dst string, f File) error {
	r, e := os.Open(src)
	if e != nil {
		return e
	}
	defer r.Close()
	temp := dst + "." + id()
	defer os.Remove(temp)
	n, h, e := writeBlob(temp, r, f.Size)
	if e != nil {
		return e
	}
	if n != f.Size || h != f.SHA {
		return errors.New("자료가 변경되었습니다")
	}
	return os.Rename(temp, dst)
}
func (db *Store) attach(d, k, name string, src io.Reader, limit int64) error {
	if !validDate(d) || !validKind(k) {
		return errors.New("날짜와 분류를 확인해 주세요")
	}
	f := File{ID: id(), Name: safeName(name), Kind: k}
	temp := db.path(".upload-" + f.ID)
	defer os.Remove(temp)
	var e error
	f.Size, f.SHA, e = writeBlob(temp, src, limit)
	if e != nil {
		return e
	}
	fresh, e := db.place(temp, f)
	if e != nil {
		return e
	}
	if e = db.link(d, f, ""); e != nil && fresh {
		os.Remove(db.file(d, f))
	}
	return e
}
func (db *Store) link(d string, f File, pr string) error {
	if !validDate(d) {
		return errors.New("날짜를 선택하세요")
	}
	n := db.clone()
	v := n.Entries[d]
	for _, p := range v.Files {
		if p.SHA == f.SHA {
			return nil
		}
	}
	f.ID = id()
	v.Files = append(slices.Clone(v.Files), f)
	if pr != "" && len(v.Projects) == 0 {
		v.Projects = []string{pr}
	}
	v.Updated = time.Now().Format(time.RFC3339)
	n.Entries[d] = v
	return db.commit(n)
}
func (db *Store) reuse(v Request) error {
	f, ok := db.find(v.Where, v.ID)
	if !ok {
		return errors.New("원본을 찾을 수 없습니다")
	}
	if err := verifyObject(db.file(v.Where, f), f); err != nil {
		return err
	}
	return db.link(v.Date, f, v.Project)
}
func zipNames(s State) map[string]string {
	paths := map[string]string{}
	for _, v := range s.Entries {
		for _, f := range v.Files {
			p := "materials/" + f.SHA + "/" + f.Name
			if paths[f.SHA] == "" || p < paths[f.SHA] {
				paths[f.SHA] = p
			}
		}
	}
	return paths
}
