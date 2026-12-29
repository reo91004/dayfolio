package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func zipPath(d string, f File) string { return "days/" + d + "/" + f.ID + "/" + f.Name }

// writeArchive fails on a missing or altered original unless damaged collects their names.
func (db *Store) writeArchive(w io.Writer, damaged *[]string) error {
	z := zip.NewWriter(w)
	j, e := z.Create("journal.json")
	if e != nil {
		return e
	}
	if e = json.NewEncoder(j).Encode(db.s); e != nil {
		return e
	}
	paths := zipNames(db.s)
	written := map[string]bool{}
	for d, n := range db.s.Entries {
		md, e := z.Create("days/" + d + "/journal.md")
		if e != nil {
			return e
		}
		if _, e = io.WriteString(md, noteMD(d, n, db.s, paths)); e != nil {
			return e
		}
		for _, a := range n.Files {
			if written[a.SHA] {
				continue
			}
			written[a.SHA] = true
			if damaged != nil && verifyObject(db.file(d, a), a) != nil {
				*damaged = append(*damaged, d+"  "+a.Name)
				continue
			}
			dest, e := z.CreateHeader(&zip.FileHeader{Name: paths[a.SHA], Method: zip.Store, Modified: time.Now()})
			if e != nil {
				return e
			}
			f, e := os.Open(db.file(d, a))
			if e != nil {
				return e
			}
			h := sha256.New()
			sz, e := io.Copy(io.MultiWriter(dest, h), f)
			f.Close()
			if e != nil {
				return e
			}
			if sz != a.Size || hex.EncodeToString(h.Sum(nil)) != a.SHA {
				return fmt.Errorf("첨부 원본이 변경되었습니다. %s", a.Name)
			}
		}
	}
	if damaged != nil && len(*damaged) > 0 {
		list, e := z.Create("누락된 파일.txt")
		if e != nil {
			return e
		}
		if _, e = io.WriteString(list, strings.Join(*damaged, "\n")+"\n"); e != nil {
			return e
		}
	}
	return z.Close()
}
func (db *Store) backup(dir, prefix string) (string, error) { return db.archive(dir, prefix, nil) }
func (db *Store) archive(dir, prefix string, damaged *[]string) (string, error) {
	dir = expandHome(dir)
	if !filepath.IsAbs(dir) {
		return "", errors.New("백업 폴더는 전체 경로를 지정하세요")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	f, e := os.CreateTemp(dir, ".creating-")
	if e != nil {
		return "", e
	}
	defer os.Remove(f.Name())
	name := filepath.Join(dir, prefix+"-"+time.Now().Format("20060102-150405")+"-"+id()[:6]+".zip")
	e = db.writeArchive(f, damaged)
	if e == nil {
		e = f.Sync()
	}
	ec := f.Close()
	if e != nil {
		return "", e
	}
	if ec != nil {
		return "", ec
	}
	if e = os.Rename(f.Name(), name); e != nil {
		return "", e
	}
	return name, nil
}
func (db *Store) restore(r io.Reader) (string, error) {
	t, e := os.MkdirTemp(db.root, ".restore-")
	if e != nil {
		return "", e
	}
	defer os.RemoveAll(t)
	archive := filepath.Join(t, "restore.zip")
	if _, _, e = writeBlob(archive, r, maxBackup); e != nil {
		return "", e
	}
	z, e := zip.OpenReader(archive)
	if e != nil {
		return "", errors.New("올바른 Dayfolio 백업 ZIP을 선택하세요")
	}
	defer z.Close()
	index := map[string]*zip.File{}
	for _, f := range z.File {
		if index[f.Name] != nil {
			return "", errors.New("백업에 같은 이름의 항목이 있습니다")
		}
		index[f.Name] = f
	}
	jf := index["journal.json"]
	if jf == nil || jf.UncompressedSize64 > maxState {
		return "", errors.New("백업의 일지 정보가 올바르지 않습니다")
	}
	rd, e := jf.Open()
	if e != nil {
		return "", e
	}
	b, e := io.ReadAll(io.LimitReader(rd, maxState+1))
	rd.Close()
	if e != nil || len(b) > maxState {
		return "", errors.New("일지 정보가 손상되었습니다")
	}
	var s State
	if json.Unmarshal(b, &s) != nil || s.validate() != nil {
		return "", errors.New("복원할 수 없는 일지 형식입니다")
	}
	// Never extract user-supplied paths. Only restore referenced blobs with fresh local IDs.
	tmp := Store{root: t}
	var sum int64
	paths := zipNames(s)
	unique := map[string]File{}
	for d, n := range s.Entries {
		for i, f := range n.Files {
			a := index[paths[f.SHA]]
			if s.Version == 1 {
				a = index[zipPath(d, f)]
			}
			f.ID = id()
			n.Files[i] = f
			if _, ok := unique[f.SHA]; ok && s.Version == 2 {
				continue
			}
			sum += f.Size
			if sum > maxBackup || a == nil || a.UncompressedSize64 != uint64(f.Size) {
				return "", fmt.Errorf("첨부파일을 확인할 수 없습니다. %s", f.Name)
			}
			src, e := a.Open()
			if e != nil {
				return "", e
			}
			dst := tmp.file(d, f)
			if _, ok := unique[f.SHA]; ok {
				dst = tmp.path("dup-" + id())
			}
			size, sha, e := writeBlob(dst, src, f.Size)
			if dst != tmp.file(d, f) {
				os.Remove(dst)
			}
			unique[f.SHA] = f
			src.Close()
			if e != nil || size != f.Size || sha != f.SHA {
				return "", fmt.Errorf("파일 무결성 확인 실패. %s", f.Name)
			}
		}
	}
	// A lost original must not block restoring the good backup that brings it back.
	var damaged []string
	old, e := db.archive(db.path("rollback"), "before-restore", &damaged)
	if e != nil {
		return "", e
	}
	s.Version = 2
	added := []string{}
	committed := false
	defer func() {
		if !committed {
			for _, p := range added {
				_ = os.Remove(p)
			}
		}
	}()
	for _, f := range unique {
		fresh, e := db.place(tmp.file("", f), f)
		if e != nil {
			return "", e
		}
		if fresh {
			added = append(added, db.file("", f))
		}
	}
	if e := db.commit(s); e != nil {
		return "", e
	}
	committed = true
	return old, nil
}
