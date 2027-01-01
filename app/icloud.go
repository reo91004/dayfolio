package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
)

// iCloud Drive is a plain folder that the system copies between Macs. It cannot refuse a late write and
// keeps two files when two Macs write one, so each computer writes only its own folder and reads all of them:
//
//	Dayfolio/<copy>/<computer>/<date> or projects   one version of a day, sealed
//	Dayfolio/<copy>/files/<name>                    attachments and what was said about papers, sealed, written once
//	Dayfolio/<copy>.cleared                         the user deleted that copy
//
// The seal's key comes from the copy's name. It shows a half-arrived file, and keeps nothing secret from
// whoever can open this iCloud Drive.
//
// Every version carries a clock that says which versions it includes. A file that is missing or cannot be
// read says nothing: only a clock or the .cleared mark removes anything.

var (
	cloudFolder = defaultCloudFolder()
	cloudOS     = runtime.GOOS == "darwin" // tests turn it on elsewhere
	cloudWait   = 10 * time.Second         // for downloads that an exchange asked for
	cloudFetch  = func(path string) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = exec.CommandContext(ctx, "/usr/bin/brctl", "download", path).Run()
	}
)

func defaultCloudFolder() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "Dayfolio")
}

// cloudAvailable reports that this is a Mac with iCloud Drive on.
func cloudAvailable() bool {
	i, e := os.Stat(filepath.Dir(cloudFolder))
	return cloudOS && e == nil && i.IsDir()
}

var errCloudGone = errors.New("iCloud Drive에 있던 일지 사본이 지워졌습니다. 동기화를 다시 켜면 이 기기의 일지를 올립니다")
var errNoCloud = errors.New("iCloud Drive를 찾을 수 없습니다. 시스템 설정에서 iCloud Drive를 켜 주세요")

// A copy is named after the time it was made, so that all computers settle on the oldest one.
var copyName = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}-[a-f0-9]{8}$`)

func cloudKey(copyID string) journalKey {
	k := sha256.Sum256([]byte("icloud " + copyID))
	return k[:]
}

// clock counts the versions of one day by the computer that wrote them.
type clock map[string]int

func (a clock) within(b clock) bool {
	for k, v := range a {
		if v > b[k] {
			return false
		}
	}
	return true
}
func (a clock) join(b clock) clock {
	out := clock{}
	maps.Copy(out, a)
	for k, v := range b {
		out[k] = max(out[k], v)
	}
	return out
}
func (a clock) sum() (n int) {
	for _, v := range a {
		n += v
	}
	return n
}

type cloudVersion struct {
	VV   clock
	Item journalItem
}

// cloudDay is what this computer knows about the version it has of a day. The text is in JournalSync.
type cloudDay struct {
	VV    clock
	After clock // the project list that this version's tags belong to
	// The latest versions this computer had before its own edits, or got from others. Another computer
	// that changed one of them merges against it.
	Base []cloudVersion
	V    int // itemFormat of the version that kept this computer's text of it, none up to 1.8.2
}

// cloudRecord is what one file holds.
type cloudRecord struct {
	cloudDay
	Item journalItem
}

// content is what two versions are compared by. When a day was saved does not matter.
func content(v journalItem) []byte {
	v.Entry.Updated = ""
	if v.Date != "" && v.Entry.empty() {
		v.Entry = Entry{}
	}
	v.V = 0
	if len(v.Goals) == 0 {
		v.Goals = nil
	}
	if len(v.Sections) == 0 {
		v.Sections = nil
	}
	if len(v.Entry.Parts) == 0 {
		v.Entry.Parts = nil
	}
	if len(v.Entry.Tasks) == 0 {
		v.Entry.Tasks = nil
	}
	if len(v.Entry.Projects) == 0 {
		v.Entry.Projects = nil
	}
	if len(v.Entry.Files) == 0 {
		v.Entry.Files = nil
	}
	b, _ := json.Marshal(v)
	return b
}

func containsAll[T comparable](all, part []T) bool {
	n := map[T]int{}
	for _, v := range all {
		n[v]++
	}
	for _, v := range part {
		if n[v]--; n[v] < 0 {
			return false
		}
	}
	return true
}

// covers reports that nothing in b is missing from a, apart from the order.
func covers(a, b journalItem) bool {
	x, y := a.Entry, b.Entry
	for _, p := range y.Parts {
		i := partIn(x.Parts, p.ID)
		if i < 0 || x.Parts[i].Title != p.Title || x.Parts[i].Off != p.Off || !containsAll(lines(x.Parts[i].Text), lines(p.Text)) {
			return false
		}
	}
	return containsAll(a.Goals, b.Goals) && containsAll(a.Projects, b.Projects) && containsAll(a.Sections, b.Sections) && containsAll(lines(x.Work), lines(y.Work)) && containsAll(lines(x.Learn), lines(y.Learn)) &&
		containsAll(x.Tasks, y.Tasks) && containsAll(x.Lectures, y.Lectures) && containsAll(x.Projects, y.Projects) && containsAll(x.Files, y.Files)
}

// merge joins two versions against the newest one that both include. The same two give the same result
// on every computer. Projects that no day uses stand in when a new journal joins.
func merge(a, b cloudRecord, untouched []Project) journalItem {
	if bytes.Compare(content(a.Item), content(b.Item)) > 0 {
		a, b = b, a
	}
	base := cloudVersion{Item: journalItem{Projects: untouched}}
	for _, v := range append(slices.Clone(a.Base), b.Base...) {
		if v.VV.within(a.VV) && v.VV.within(b.VV) && (v.VV.sum() > base.VV.sum() ||
			v.VV.sum() == base.VV.sum() && bytes.Compare(content(v.Item), content(base.Item)) > 0) {
			base = v
		}
	}
	if a.Item.Date == "" {
		if base.VV == nil {
			base.Item.Projects = joinBase(untouched, a.Item.Projects, b.Item.Projects)
		}
		return journalItem{Goals: mergeGoals(base.Item.Goals, a.Item.Goals, b.Item.Goals), Projects: mergeProjects(base.Item.Projects, a.Item.Projects, b.Item.Projects), Sections: mergeSections(base.Item.Sections, a.Item.Sections, b.Item.Sections)}
	}
	v := mergeEntry(base.Item.Entry, a.Item.Entry, b.Item.Entry)
	if v.empty() {
		v = Entry{}
	}
	return journalItem{Date: a.Item.Date, Entry: v}
}

const keptBases = 4

// bases joins lists of versions, newest first.
func bases(lists ...[]cloudVersion) []cloudVersion {
	all := slices.Concat(lists...)
	slices.SortStableFunc(all, func(a, b cloudVersion) int { return b.VV.sum() - a.VV.sum() })
	return slices.CompactFunc(all, func(a, b cloudVersion) bool { return maps.Equal(a.VV, b.VV) })
}

// latestBases keeps the newest versions, and for every computer the newest one that it has too. That
// one is needed when it comes back with changes made meanwhile.
func latestBases(all []cloudVersion, theirs map[string]cloudRecord) []cloudVersion {
	out := slices.Clone(all[:min(len(all), keptBases)])
	for _, r := range theirs {
		if i := slices.IndexFunc(all, func(v cloudVersion) bool { return v.VV.within(r.VV) }); i >= 0 {
			out = append(out, all[i])
		}
	}
	return bases(out)
}

// fold makes one version of all those of a day.
func fold(list []cloudRecord, device string, untouched []Project) cloudRecord {
	// An old version's record is completed from the newest one that knows everything, before clocks drop any.
	list = slices.Clone(list)
	for _, version := range []int{2, 3} {
		marked := slices.DeleteFunc(slices.Clone(list), func(r cloudRecord) bool { return r.Item.V < version })
		if len(marked) > 0 {
			newest := slices.MaxFunc(marked, func(a, b cloudRecord) int { return a.VV.sum() - b.VV.sum() })
			for i := range list {
				list[i].Item = restore(list[i].Item, newest.Item)
			}
		}
	}
	for i := range list {
		for _, r := range list {
			list[i].Item.Sections = fillItems(list[i].Item.Sections, r.Item.Sections)
		}
	}
	latest := slices.DeleteFunc(slices.Clone(list), func(a cloudRecord) bool {
		return slices.ContainsFunc(list, func(b cloudRecord) bool { return a.VV.within(b.VV) && !b.VV.within(a.VV) })
	})
	slices.SortStableFunc(latest, func(a, b cloudRecord) int { return bytes.Compare(content(a.Item), content(b.Item)) })
	// This computer's version comes from its journal and from its file. Merged twice, it would add its lines twice.
	latest = slices.CompactFunc(latest, func(a, b cloudRecord) bool {
		return maps.Equal(a.VV, b.VV) && bytes.Equal(content(a.Item), content(b.Item))
	})
	out := latest[0]
	for _, next := range latest[1:] {
		vv, after, base := out.VV.join(next.VV), out.After.join(next.After), bases(out.Base, next.Base)
		switch same := maps.Equal(out.VV, next.VV); {
		case bytes.Equal(content(out.Item), content(next.Item)):
		case same && covers(out.Item, next.Item):
		case same && covers(next.Item, out.Item):
			out.Item = next.Item
		default:
			out.Item = merge(out, next, untouched)
			// Two computers made different versions under one clock. Their merge is a new one.
			if same {
				vv = vv.join(clock{device: vv[device] + 1})
			}
		}
		out.VV, out.After, out.Base = vv, after, base
	}
	for _, v := range list {
		out.Base = bases(out.Base, v.Base)
	}
	out.Item.V = format(!slices.ContainsFunc(list, func(r cloudRecord) bool { return r.Item.V >= 2 }), out.Item)
	return out
}

func markPath(copyID string) string { return filepath.Join(cloudFolder, copyID+".cleared") }

// cloudList returns the names in a folder. True means that iCloud has not brought the file here yet.
// Before macOS 14 such a file is named ".name.icloud".
func cloudList(dir string) (map[string]bool, error) {
	entries, e := os.ReadDir(dir)
	if e != nil && !os.IsNotExist(e) {
		return nil, errors.New("iCloud Drive의 폴더를 읽지 못했습니다. " + e.Error())
	}
	out := map[string]bool{}
	for _, v := range entries {
		name := v.Name()
		if real, ok := strings.CutSuffix(name, ".icloud"); ok && strings.HasPrefix(real, ".") {
			if _, here := out[real[1:]]; !here {
				out[real[1:]] = true
			}
		} else if !strings.HasPrefix(name, ".") {
			i, e := v.Info()
			out[name] = e != nil || dataless(i)
		}
	}
	return out, nil
}

// cloudCopies lists the copies that some computer has written and nobody deleted, oldest first, and
// the deleted ones.
func cloudCopies() (live []string, gone map[string]bool, e error) {
	names, e := cloudList(cloudFolder)
	if e != nil {
		return nil, nil, e
	}
	gone = map[string]bool{}
	for name := range names {
		if v, ok := strings.CutSuffix(name, ".cleared"); ok {
			gone[v] = true
		}
	}
	for name := range names {
		if !copyName.MatchString(name) || gone[name] {
			continue
		}
		inside, e := cloudList(filepath.Join(cloudFolder, name))
		if e != nil {
			return nil, nil, e
		}
		for device := range inside {
			if device == "files" {
				continue
			}
			if days, _ := cloudList(filepath.Join(cloudFolder, name, device)); len(days) > 0 {
				live = append(live, name)
				break
			}
		}
	}
	slices.Sort(live)
	return live, gone, nil
}

// joinCloud picks the copy to sync with. A copy that this computer knows stays until the first
// exchange finds an older one.
func joinCloud(s JournalSync) (journalKey, chain, error) {
	if !cloudAvailable() {
		return nil, chain{}, errNoCloud
	}
	live, gone, e := cloudCopies()
	if e != nil {
		return nil, chain{}, e
	}
	v := s.Chain.Root
	if s.Where != "icloud" || gone[v] {
		v = ""
	}
	if v == "" && len(live) > 0 {
		v = live[0]
	}
	if v == "" {
		v = time.Now().UTC().Format("20060102T150405") + "-" + id()[:8]
	}
	return cloudKey(v), chain{Root: v}, os.MkdirAll(filepath.Join(cloudFolder, v), 0700)
}

// cloudRead collects the versions of every computer. Files that are still on their way are asked
// for, waited for a little, and otherwise left for the next exchange.
func cloudRead(ctx context.Context, copyID string) (found map[string]map[string]cloudRecord, waiting int, e error) {
	dir := filepath.Join(cloudFolder, copyID)
	devices, e := cloudList(dir)
	if e != nil {
		return nil, 0, e
	}
	asked := map[string]bool{}
	until := time.Now().Add(cloudWait)
	for {
		found, waiting = map[string]map[string]cloudRecord{}, 0
		for device := range devices {
			if device == "files" {
				continue
			}
			names, e := cloudList(filepath.Join(dir, device))
			if e != nil {
				return nil, 0, e
			}
			for name, remote := range names {
				path := filepath.Join(dir, device, name)
				var r cloudRecord
				var data []byte
				if remote {
					if !asked[path] {
						asked[path] = true
						cloudFetch(path)
					}
				} else if data, e = os.ReadFile(path); e == nil {
					data, e = cloudKey(copyID).open("icloud", data)
				}
				if remote || e != nil || json.Unmarshal(data, &r) != nil || r.Item.Date != "" && !validDate(r.Item.Date) {
					waiting++
					continue
				}
				if found[r.Item.Date] == nil {
					found[r.Item.Date] = map[string]cloudRecord{}
				}
				found[r.Item.Date][device+"/"+name] = r
			}
		}
		if waiting == 0 || len(asked) == 0 || !time.Now().Before(until) {
			return found, waiting, nil
		}
		select {
		case <-ctx.Done():
			return nil, 0, ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}

func dayName(date string) string {
	if date == "" {
		return "projects"
	}
	return date
}

// cloudExchange merges what every computer wrote with this journal and writes the result into this
// computer's folder. The journal is saved first, then what is known about it, then the files: after a
// crash between any two, the next exchange finishes the job.
func (db *Store) cloudExchange(ctx context.Context) error {
	db.Lock()
	from := db.journal
	db.Unlock()
	if !cloudAvailable() {
		return errNoCloud
	}
	live, gone, e := cloudCopies()
	if e != nil {
		return e
	}
	copyID, old := from.Chain.Root, ""
	if gone[copyID] {
		// Only this computer's files. A newer copy is not touched.
		if from.Device != "" {
			_ = os.RemoveAll(filepath.Join(cloudFolder, copyID, from.Device))
		}
		return errors.Join(errCloudGone, db.stopSync(from.Key, errCloudGone.Error(), false))
	}
	if len(live) > 0 && live[0] < copyID {
		old, copyID = copyID, live[0]
	}
	found, waiting, e := cloudRead(ctx, copyID)
	if e != nil {
		return e
	}
	// A file of this computer that is not here may be newer than what it remembers, as after a restore
	// of the whole disk. Writing now could replace it.
	if from.Device != "" {
		own, e := cloudList(filepath.Join(cloudFolder, copyID, from.Device))
		if e != nil {
			return e
		}
		for _, remote := range own {
			if remote {
				return errors.New("이 Mac의 기록을 iCloud에서 내려받는 중입니다. 잠시 뒤 ‘지금 동기화’를 누르세요")
			}
		}
	}

	db.Lock()
	defer db.Unlock()
	if !db.still(from.Key) {
		return errStopped
	}
	s, n := db.journal.copy(), db.clone()
	// This computer's own files are ahead of what it remembers: its data was put back to an earlier
	// state, or copied from another computer. As a new computer it merges instead of overwriting.
	for date, list := range found {
		for path, r := range list {
			if s.Device != "" && strings.HasPrefix(path, s.Device+"/") && r.VV[s.Device] > s.Days[date].VV[s.Device] {
				s.Device, s.Days, s.Entries, s.Projects, s.Sections, s.Goals = "", map[string]cloudDay{}, map[string]Entry{}, nil, nil, nil
			}
		}
	}
	if s.Device == "" {
		s.Device = id()
	}
	dates := map[string]bool{}
	for _, m := range []map[string]Entry{n.Entries, s.Entries} {
		for d := range m {
			dates[d] = true
		}
	}
	for d := range found {
		dates[d] = true
	}
	delete(dates, "")
	untouched := db.untouchedProjects()
	// The project list comes first: a day waits until the list that its tags belong to has arrived.
	for _, date := range append([]string{""}, slices.Sorted(maps.Keys(dates))...) {
		day, known := s.Days[date]
		mine, agreed := journalItem{Date: date, V: itemFormat}, journalItem{Date: date, V: itemFormat}
		if date == "" {
			mine.Projects, agreed.Projects = n.Projects, s.Projects
			mine.Sections, agreed.Sections = n.Sections, s.Sections
			mine.Goals, agreed.Goals = n.Goals, s.Goals
		} else {
			mine.Entry, agreed.Entry = n.Entries[date], s.Entries[date]
		}
		if known {
			// Text kept by an older version is completed like that version's record, before clocks compare.
			mine.V, agreed.V = day.V, day.V
		}
		if known && !bytes.Equal(content(mine), content(agreed)) || !known && (date == "" || !mine.Entry.empty()) {
			if day.VV != nil {
				day.Base = bases(day.Base, []cloudVersion{{day.VV, agreed}})
			}
			day.VV = day.VV.join(clock{s.Device: day.VV[s.Device] + 1})
			if date != "" {
				day.After = s.Days[""].VV
			}
		}
		list := []cloudRecord{}
		if day.VV != nil {
			list = append(list, cloudRecord{day, mine})
		}
		for _, path := range slices.Sorted(maps.Keys(found[date])) {
			if r := found[date][path]; r.After.within(s.Days[""].VV) {
				list = append(list, r)
			}
		}
		if len(list) == 0 {
			continue
		}
		got := fold(list, s.Device, untouched)
		if !maps.Equal(got.VV, day.VV) || !bytes.Equal(content(got.Item), content(mine)) {
			got.Base = bases(got.Base, []cloudVersion{{got.VV, got.Item}})
		}
		got.Base = latestBases(got.Base, found[date])
		got.V = got.Item.V
		s.Days[date] = got.cloudDay
		if date == "" {
			n.Projects, s.Projects = got.Item.Projects, got.Item.Projects
			n.Sections, s.Sections = got.Item.Sections, got.Item.Sections
			n.Goals, s.Goals = got.Item.Goals, got.Item.Goals
		} else {
			if !bytes.Equal(content(got.Item), content(mine)) {
				n.put(date, got.Item.Entry)
			}
			s.Entries[date] = got.Item.Entry
		}
	}
	n.dropUnknownProjects()
	if !sameState(n, db.s) {
		db.sync.own = true
		e = db.commit(n)
		db.sync.own = false
		if e != nil {
			return e
		}
	}
	key := cloudKey(copyID)
	if old != "" {
		db.sync.stored = map[string]int64{}
	}
	s.Key, s.Vault, s.Chain = key, copyID, chain{Root: copyID}
	if e = db.saveSync(s); e != nil {
		return e
	}

	dir := filepath.Join(cloudFolder, copyID, s.Device)
	for date, day := range s.Days {
		name := dayName(date)
		item := journalItem{Date: date, Entry: s.Entries[date], V: day.V}
		if date == "" {
			item = journalItem{Projects: s.Projects, Sections: s.Sections, Goals: s.Goals, V: day.V}
		}
		// A file of its own that cannot be read is written again.
		if r, there := found[date][s.Device+"/"+name]; there && maps.Equal(r.VV, day.VV) && bytes.Equal(content(r.Item), content(item)) {
			continue
		}
		b, _ := json.Marshal(cloudRecord{day, item})
		if e = atom(filepath.Join(dir, name), key.seal("icloud", b)); e != nil {
			return e
		}
	}
	if old != "" {
		_ = os.RemoveAll(filepath.Join(cloudFolder, old, s.Device))
	}
	files, e := cloudList(filepath.Join(cloudFolder, copyID, "files"))
	if e != nil {
		return e
	}
	db.sync.stored, db.sync.waiting = map[string]int64{}, waiting
	for name := range files {
		db.sync.stored[name] = 0
	}
	db.sync.talks = talksListed(slices.AppendSeq([]string{}, maps.Keys(files)))
	return nil
}

// cloud keeps attachments in the folder of the copy.
type cloud struct{ copyID string }

func (c cloud) file(name string) string { return filepath.Join(cloudFolder, c.copyID, "files", name) }

func (c cloud) putFile(_ context.Context, _, name string, _ int64, src io.Reader) error {
	dir := filepath.Dir(c.file(name))
	if e := os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	f, e := os.CreateTemp(dir, ".tmp-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	_, e = io.Copy(f, src)
	if e = errors.Join(e, f.Sync(), f.Close()); e != nil {
		return e
	}
	return os.Rename(f.Name(), c.file(name))
}

func (c cloud) getFile(ctx context.Context, _, name string) (io.ReadCloser, error) {
	ctx, cancel := context.WithTimeout(ctx, cloudWait)
	defer cancel()
	for asked := false; ; {
		names, e := cloudList(filepath.Dir(c.file(name)))
		if e != nil {
			return nil, e
		}
		remote, there := names[name]
		if there && !remote {
			return os.Open(c.file(name))
		}
		if there && !asked {
			asked = true
			cloudFetch(c.file(name))
			continue
		}
		if there {
			select {
			case <-ctx.Done():
			case <-time.After(200 * time.Millisecond):
				continue
			}
		}
		return nil, errors.New("iCloud에서 아직 내려받지 못한 첨부 파일이 있습니다")
	}
}

// drop keeps every attachment: a computer that is away may still need it.
func (cloud) drop(context.Context, JournalSync, []VaultRef) error { return nil }

func (c cloud) dropTalks(_ context.Context, _ JournalSync, names []string) error {
	for _, name := range names {
		if e := os.Remove(c.file(name)); e != nil && !os.IsNotExist(e) {
			return e
		}
	}
	return nil
}

// clear marks the copy that this computer knows as deleted and removes it. A newer copy has another name.
func (c cloud) clear(context.Context, JournalSync) error {
	if !cloudAvailable() {
		return errNoCloud
	}
	_, gone, e := cloudCopies()
	if e != nil {
		return e
	}
	if !copyName.MatchString(c.copyID) || gone[c.copyID] {
		return errCloudGone
	}
	if e = atom(markPath(c.copyID), nil); e != nil {
		return e
	}
	if e = os.RemoveAll(filepath.Join(cloudFolder, c.copyID)); e != nil {
		return e
	}
	// Folders that computers left when they moved to an older copy hold nothing but attachments.
	names, e := cloudList(cloudFolder)
	if e != nil {
		return e
	}
	for name := range names {
		if inside, e := cloudList(filepath.Join(cloudFolder, name)); copyName.MatchString(name) && e == nil {
			used := false
			for device := range inside {
				days, _ := cloudList(filepath.Join(cloudFolder, name, device))
				used = used || device != "files" && len(days) > 0
			}
			if !used {
				e = os.RemoveAll(filepath.Join(cloudFolder, name))
				if e != nil {
					return e
				}
			}
		}
	}
	return nil
}
