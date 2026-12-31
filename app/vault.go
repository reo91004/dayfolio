package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
)

// Vault is one member's journal as their own devices share it. The app encrypts names and contents,
// so the server only keeps the pieces in order. It has its own folder and lock, apart from the spaces.
type Vault struct {
	ID    string
	Seq   int64 // of the last change
	Items map[string]VaultItem
	Files map[string]int64 // attachments, and what was said about papers, and their sizes
	// The ID of the key that opens it. A server that went back to 1.5 drops it from the account.
	Key string
}
type VaultItem struct {
	Seq  int64
	Data []byte
	// Each device's last request that changed it. A device that got no answer learns here whether its own arrived.
	Pushes map[string]string
}

// VaultRef names one item in a request. Its contents follow in the request body.
type VaultRef struct {
	Name string
	Seq  int64 // the change this one was based on
	Size int64
}

// WrappedKey is the key of a member's journal, locked with a password the server never sees.
type WrappedKey struct {
	ID         string // tells keys apart without revealing them
	Salt, Data []byte
	Rounds     int
}

func (k WrappedKey) valid() bool {
	return hashRE.MatchString(k.ID) && len(k.Salt) == 16 && len(k.Data) == 60 && k.Rounds > 0
}

const vaultText = 32 << 20
const vaultFiles = 2 << 30
const vaultCount = 20000 // days, and attachments
const vaultPage = 8 << 20

// A single day can be as large as the window may send.
const vaultPush = 24 << 20

var errVault = errors.New("서버에 있는 일지 사본이 바뀌었습니다")

func (h *Hub) vaultDir(me string) string { return filepath.Join(h.root, "journals", me) }

// vault reads a member's journal, or starts an empty one. The caller holds h.vaults.
func (h *Hub) vault(me string) (Vault, error) {
	var v Vault
	path := filepath.Join(h.vaultDir(me), "journal.json")
	if e := readConfig(path, &v); e != nil {
		return v, errors.New("서버에 있는 일지 사본을 읽을 수 없습니다")
	}
	if v.ID == "" {
		v = Vault{ID: id(), Items: map[string]VaultItem{}, Files: map[string]int64{}}
		return v, h.saveVault(me, v)
	}
	return v, nil
}
func (h *Hub) saveVault(me string, v Vault) error {
	b, e := json.Marshal(v)
	if e != nil || atom(filepath.Join(h.vaultDir(me), "journal.json"), b) != nil {
		return errors.New("서버 디스크에 저장할 수 없습니다")
	}
	return nil
}

// newVaultKey checks that a new password comes with the key that opens the member's journal. The
// caller holds h.
func (h *Hub) newVaultKey(me string, k WrappedKey) error {
	if !k.valid() {
		return errors.New("일지 암호화 정보가 올바르지 않습니다")
	}
	if old := h.db.Passwords[me].Journal.ID; old == k.ID {
		return nil
	}
	h.vaults.Lock()
	defer h.vaults.Unlock()
	v, e := h.vault(me)
	if e != nil {
		return e
	}
	if v.Key != k.ID {
		if len(v.Items) > 0 {
			return errors.New("동기화한 일지가 서버에 있습니다. 동기화를 켠 기기에서 비밀번호를 바꾸거나, 서버에 있는 일지 사본을 먼저 지우세요")
		}
		// Devices that still hold the old key must not add to a journal that nobody else could read.
		v.ID, v.Key = id(), k.ID
	}
	return h.saveVault(me, v)
}

// journal answers a member's devices. Each change carries the number of the change it was based on,
// so two devices can never overwrite each other.
func (h *Hub) journal(me, device string, key WrappedKey, q HubRequest, r io.Reader) (Obj, *os.File, error) {
	dir := filepath.Join(h.vaultDir(me), "files")
	var bodies [][]byte
	var temp string
	switch q.Op {
	case "journal-put":
		if !ident.MatchString(q.Push) {
			return nil, nil, errors.New("일지 요청이 올바르지 않습니다")
		}
		var sum int64
		for _, it := range q.Items {
			if sum += it.Size; !hashRE.MatchString(it.Name) || it.Size < 0 || sum > vaultPush {
				return nil, nil, errors.New("동기화할 내용이 너무 큽니다")
			}
			b := make([]byte, it.Size)
			if _, e := io.ReadFull(r, b); e != nil {
				return nil, nil, errors.New("일지를 끝까지 받지 못했습니다")
			}
			bodies = append(bodies, b)
		}
	case "journal-file-put":
		if len(q.Items) != 1 || !hashRE.MatchString(q.Items[0].Name) && !talksName.MatchString(q.Items[0].Name) || q.Items[0].Size < 0 || q.Items[0].Size > sealedSize(shareFileLimit) {
			return nil, nil, errors.New("동기화할 파일이 너무 큽니다")
		}
		if free, e := diskFree(h.root); e == nil && free < 5<<30 {
			return nil, nil, errors.New("서버 저장 공간이 부족합니다. 서버 관리자에게 알려 주세요")
		}
		temp = filepath.Join(dir, ".receiving-"+id())
		defer os.Remove(temp)
		if n, _, e := writeBlob(temp, io.LimitReader(r, q.Items[0].Size), q.Items[0].Size); e != nil || n != q.Items[0].Size {
			return nil, nil, errors.New("파일을 끝까지 받지 못했습니다")
		}
	}
	h.vaults.Lock()
	defer h.vaults.Unlock()
	v, e := h.vault(me)
	if e != nil {
		return nil, nil, e
	}
	if q.Op != "journal" && q.Vault != v.ID {
		return nil, nil, errVault
	}
	switch q.Op {
	case "journal":
		if key.ID != "" && v.Key != key.ID {
			v.Key = key.ID
			if e = h.saveVault(me, v); e != nil {
				return nil, nil, e
			}
		}
		names := []string{}
		for k, it := range v.Items {
			if it.Seq > q.Since {
				names = append(names, k)
			}
		}
		slices.SortFunc(names, func(a, b string) int { return cmp.Compare(v.Items[a].Seq, v.Items[b].Seq) })
		page, size := map[string]VaultItem{}, 0
		seq := v.Seq
		for i, k := range names {
			page[k] = v.Items[k]
			if size += len(v.Items[k].Data); size > vaultPage && i < len(names)-1 {
				seq = v.Items[k].Seq
				break
			}
		}
		// Versions up to 1.24 delete every file they get to know here and do not use.
		files, talks := map[string]int64{}, []string{}
		for k, n := range v.Files {
			if talksName.MatchString(k) {
				talks = append(talks, k)
			} else {
				files[k] = n
			}
		}
		return Obj{"id": v.ID, "seq": seq, "more": seq < v.Seq, "items": page, "files": files, "talks": talks, "key": key}, nil, nil
	case "journal-put":
		saved, late := map[string]int64{}, 0
		for i, it := range q.Items {
			if v.Items[it.Name].Seq != it.Seq {
				late++
				continue
			}
			v.Seq++
			pushes := v.Items[it.Name].Pushes
			if pushes == nil {
				pushes = map[string]string{}
			}
			pushes[device] = q.Push
			v.Items[it.Name] = VaultItem{v.Seq, bodies[i], pushes}
			saved[it.Name] = v.Seq
		}
		sum := 0
		for _, it := range v.Items {
			sum += len(it.Data)
		}
		if sum > vaultText || len(v.Items) > vaultCount {
			return nil, nil, errors.New("동기화할 수 있는 글의 한도(32 MB)를 넘었습니다")
		}
		return Obj{"seq": v.Seq, "saved": saved, "late": late}, nil, h.saveVault(me, v)
	case "journal-file-put":
		it := q.Items[0]
		sum := it.Size - v.Files[it.Name]
		for _, n := range v.Files {
			sum += n
		}
		if sum > vaultFiles || len(v.Files) >= vaultCount {
			return nil, nil, errors.New("동기화할 수 있는 첨부 파일의 한도(2 GB)를 넘었습니다")
		}
		if os.Rename(temp, filepath.Join(dir, it.Name)) != nil {
			return nil, nil, errors.New("서버 디스크에 저장할 수 없습니다")
		}
		v.Files[it.Name] = it.Size
		return Obj{}, nil, h.saveVault(me, v)
	case "journal-file":
		name := ""
		if len(q.Items) == 1 {
			name = q.Items[0].Name
		}
		if _, ok := v.Files[name]; !ok {
			return nil, nil, errors.New("서버에 아직 없는 파일입니다")
		}
		src, e := os.Open(filepath.Join(dir, name))
		if e != nil {
			return nil, nil, errors.New("서버에 있는 파일을 열 수 없습니다")
		}
		return nil, src, nil
	case "journal-drop":
		gone := []string{}
		for _, it := range q.Items {
			// Another device may have attached one of these files again since the caller looked. The name of what was said
			// about a paper is never used again.
			if q.Since != v.Seq && !talksName.MatchString(it.Name) {
				continue
			}
			if _, ok := v.Files[it.Name]; ok {
				delete(v.Files, it.Name)
				gone = append(gone, it.Name)
			}
		}
		if e = h.saveVault(me, v); e == nil {
			for _, name := range gone {
				os.Remove(filepath.Join(dir, name))
			}
		}
		return Obj{}, nil, e
	case "journal-clear":
		if e = os.RemoveAll(h.vaultDir(me)); e != nil {
			return nil, nil, errors.New("서버에 있는 일지 사본을 지우지 못했습니다")
		}
		return Obj{}, nil, nil
	}
	return nil, nil, errors.New("지원하지 않는 서버 작업입니다")
}
