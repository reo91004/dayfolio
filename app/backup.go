package main

import (
	"archive/zip"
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

// writeArchive leaves missing and altered originals out of the journal and returns their names. What is
// left of them is kept beside it, so the archive can always be restored.
func (db *Store) writeArchive(w io.Writer) ([]string, error) {
	s, damaged := db.s, []string{}
	broken, checked := map[string]File{}, map[string]bool{}
	s.Entries = map[string]Entry{}
	for d, n := range db.s.Entries {
		files := []File{}
		for _, f := range n.Files {
			if !checked[f.SHA] {
				checked[f.SHA] = true
				if verifyObject(db.file(d, f), f) != nil {
					broken[f.SHA] = f
				}
			}
			if _, bad := broken[f.SHA]; bad {
				damaged = append(damaged, d+"  "+f.Name)
			} else {
				files = append(files, f)
			}
		}
		n.Files = files
		s.Entries[d] = n
	}
	z := zip.NewWriter(w)
	j, e := z.Create("journal.json")
	if e != nil {
		return nil, e
	}
	if e = json.NewEncoder(j).Encode(s); e != nil {
		return nil, e
	}
	paths := zipNames(s)
	written := map[string]bool{}
	for d, n := range s.Entries {
		if n.blank() {
			continue
		}
		md, e := z.Create("days/" + d + "/journal.md")
		if e != nil {
			return nil, e
		}
		if _, e = io.WriteString(md, noteMD(d, n, s, paths)); e != nil {
			return nil, e
		}
		for _, a := range n.Files {
			if written[a.SHA] {
				continue
			}
			written[a.SHA] = true
			dest, e := z.CreateHeader(&zip.FileHeader{Name: paths[a.SHA], Method: zip.Store, Modified: time.Now()})
			if e != nil {
				return nil, e
			}
			f, e := os.Open(db.file(d, a))
			if e != nil {
				return nil, e
			}
			_, e = io.Copy(dest, f)
			f.Close()
			if e != nil {
				return nil, e
			}
		}
	}
	for sha, a := range broken {
		f, e := os.Open(db.path("objects", sha))
		if os.IsNotExist(e) {
			continue
		}
		if e != nil {
			return nil, e
		}
		dest, e := z.Create("손상된 파일/" + sha[:8] + "-" + a.Name)
		if e == nil {
			_, e = io.Copy(dest, f)
		}
		f.Close()
		if e != nil {
			return nil, e
		}
	}
	if len(broken) > 0 {
		list, e := z.Create("누락된 파일.txt")
		if e != nil {
			return nil, e
		}
		if _, e = io.WriteString(list, strings.Join(damaged, "\n")+"\n"); e != nil {
			return nil, e
		}
	}
	return damaged, z.Close()
}
func (db *Store) backup(dir, prefix string) (string, []string, error) {
	dir = expandHome(dir)
	if !filepath.IsAbs(dir) {
		return "", nil, errors.New("백업 폴더는 전체 경로를 지정하세요")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", nil, err
	}
	f, e := os.CreateTemp(dir, ".creating-")
	if e != nil {
		return "", nil, e
	}
	defer os.Remove(f.Name())
	name := filepath.Join(dir, prefix+"-"+time.Now().Format("20060102-150405")+"-"+id()[:6]+".zip")
	damaged, e := db.writeArchive(f)
	if e == nil {
		e = f.Sync()
	}
	ec := f.Close()
	if e != nil {
		return "", nil, e
	}
	if ec != nil {
		return "", nil, ec
	}
	if e = os.Rename(f.Name(), name); e != nil {
		return "", nil, e
	}
	return name, damaged, nil
}

// restore returns the safety backup it made and the files that backup could not keep intact.
func (db *Store) restore(r io.Reader) (string, []string, error) {
	t, e := os.MkdirTemp(db.root, ".restore-")
	if e != nil {
		return "", nil, e
	}
	defer os.RemoveAll(t)
	archive := filepath.Join(t, "restore.zip")
	if _, _, e = writeBlob(archive, r, maxBackup); e != nil {
		return "", nil, e
	}
	z, e := zip.OpenReader(archive)
	if e != nil {
		return "", nil, errors.New("올바른 Dayfolio 백업 ZIP을 선택하세요")
	}
	defer z.Close()
	index := map[string]*zip.File{}
	for _, f := range z.File {
		if index[f.Name] != nil {
			return "", nil, errors.New("백업에 같은 이름의 항목이 있습니다")
		}
		index[f.Name] = f
	}
	jf := index["journal.json"]
	if jf == nil || jf.UncompressedSize64 > maxState {
		return "", nil, errors.New("백업의 일지 정보가 올바르지 않습니다")
	}
	rd, e := jf.Open()
	if e != nil {
		return "", nil, e
	}
	b, e := io.ReadAll(io.LimitReader(rd, maxState+1))
	rd.Close()
	if e != nil || len(b) > maxState {
		return "", nil, errors.New("일지 정보가 손상되었습니다")
	}
	var s State
	e = json.Unmarshal(b, &s)
	s.Projects = fixParents(s.Projects)
	if e != nil || s.validate() != nil {
		return "", nil, errors.New("복원할 수 없는 일지 형식입니다")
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
				return "", nil, fmt.Errorf("첨부파일을 확인할 수 없습니다. %s", f.Name)
			}
			src, e := a.Open()
			if e != nil {
				return "", nil, e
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
				return "", nil, fmt.Errorf("파일 무결성 확인 실패. %s", f.Name)
			}
		}
	}
	// A lost original must not block restoring the good backup that brings it back.
	old, damaged, e := db.backup(db.path("rollback"), "before-restore")
	if e != nil {
		return "", nil, e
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
			return "", nil, e
		}
		if fresh {
			added = append(added, db.file("", f))
		}
	}
	// Days that the backup does not have must not disappear from the other devices.
	stopped := db.journal.On
	if e := db.saveSync(db.journal.fresh()); e != nil {
		return "", nil, e
	}
	if db.sync.missing = nil; stopped {
		db.sync.err = "백업을 복원해 동기화를 껐습니다. 다시 켜면 " + placeName(db.journal.Where) + "의 일지와 합칩니다"
	}
	// What was remembered about Notion no longer fits the journal. Turning it on again joins both.
	if db.mirror.On || db.mirror.Days != nil {
		db.mirror.Days = nil
		if e := db.notionOff(); e != nil {
			return "", nil, e
		}
	}
	if e := db.commit(s); e != nil {
		return "", nil, e
	}
	committed = true
	return old, damaged, nil
}
