package main

import (
	"slices"
	"strconv"
	"strings"
	"time"
)

// A day can change on two devices, or in the window and on another device, before they meet.
// The merges here know the version both started from, so nothing that somebody wrote is dropped.

const mergeLine = "\n\n── 다른 곳에서 따로 고친 내용 ──\n\n"

func mergeText(base, local, remote string) string {
	switch {
	case local == remote || remote == base:
		return local
	case local == base || strings.TrimSpace(local) == "" || hasLines(remote, local):
		return remote
	case strings.TrimSpace(remote) == "" || hasLines(local, remote):
		return local
	}
	// Both only wrote more below the same text.
	mine, here := strings.CutPrefix(local, base)
	theirs, there := strings.CutPrefix(remote, base)
	newLine := strings.HasSuffix(base, "\n") || strings.HasPrefix(mine, "\n") && strings.HasPrefix(theirs, "\n")
	if here && there && newLine {
		return remote + "\n" + strings.TrimLeft(mine, "\n")
	}
	return remote + mergeLine + local
}

// hasLines compares whole lines: "5 mg" is not part of "15 mg".
func hasLines(all, part string) bool { return strings.Contains("\n"+all+"\n", "\n"+part+"\n") }

// indexed numbers repeated keys, so two tasks with the same text stay two.
func indexed[T any](list []T, key func(T) string) ([]string, map[string]T) {
	order, at, seen := []string{}, map[string]T{}, map[string]int{}
	for _, v := range list {
		k := key(v)
		seen[k]++
		if seen[k] > 1 {
			k += "\x00" + strconv.Itoa(seen[k])
		}
		order = append(order, k)
		at[k] = v
	}
	return order, at
}

// mergeList keeps what either side added or changed. An item is gone when one side removed it and
// the other left it alone.
func mergeList[T comparable](base, local, remote []T, key func(T) string) []T {
	if slices.Equal(local, remote) || slices.Equal(remote, base) {
		return append([]T{}, local...)
	}
	if slices.Equal(local, base) {
		return append([]T{}, remote...)
	}
	_, was := indexed(base, key)
	mineOrder, mine := indexed(local, key)
	theirOrder, theirs := indexed(remote, key)
	out := []T{}
	for _, k := range theirOrder {
		old, known := was[k]
		m, here := mine[k]
		switch {
		case here && known && theirs[k] == old:
			out = append(out, m)
		case here || !known || theirs[k] != old:
			out = append(out, theirs[k])
		}
	}
	for _, k := range mineOrder {
		old, known := was[k]
		if _, there := theirs[k]; !there && (!known || mine[k] != old) {
			out = append(out, mine[k])
		}
	}
	return out
}

func mergeProjects(base, local, remote []Project) []Project {
	return mergeList(base, local, remote, func(p Project) string { return p.ID })
}

// mergeFiles lets a removal win. The other side may only know the name of a file it never received.
func mergeFiles(base, local, remote []File) []File {
	in := func(list []File, f File) bool {
		return slices.ContainsFunc(list, func(x File) bool { return x.SHA == f.SHA })
	}
	return slices.DeleteFunc(mergeList(base, local, remote, func(f File) string { return f.SHA }), func(f File) bool {
		return in(base, f) && !(in(local, f) && in(remote, f))
	})
}

func mergeEntry(base, local, remote Entry) Entry {
	return Entry{
		Work:  mergeText(base.Work, local.Work, remote.Work),
		Learn: mergeText(base.Learn, local.Learn, remote.Learn),
		Tasks: mergeList(base.Tasks, local.Tasks, remote.Tasks, func(t Task) string { return t.Text }),
		// Notes on a lecture changed on both sides stay as two lectures.
		Lectures: mergeList(base.Lectures, local.Lectures, remote.Lectures, func(l Lecture) string { return l.URL + "\x00" + l.Title + "\x00" + l.Progress }),
		Projects: mergeList(base.Projects, local.Projects, remote.Projects, func(p string) string { return p }),
		Files:    mergeFiles(base.Files, local.Files, remote.Files),
		Updated:  later(local.Updated, remote.Updated),
	}
}

func later(a, b string) string {
	x, _ := time.Parse(time.RFC3339, a)
	y, _ := time.Parse(time.RFC3339, b)
	if x.After(y) {
		return a
	}
	return b
}

// sameEntry ignores when the entry was saved.
func sameEntry(a, b Entry) bool {
	return a.Work == b.Work && a.Learn == b.Learn && slices.Equal(a.Tasks, b.Tasks) && slices.Equal(a.Lectures, b.Lectures) &&
		slices.Equal(a.Projects, b.Projects) && slices.Equal(a.Files, b.Files)
}
func (v Entry) blank() bool {
	return strings.TrimSpace(v.Work+v.Learn) == "" && len(v.Tasks)+len(v.Files)+len(v.Projects)+len(v.Lectures) == 0
}

// put stores a day, or removes it when nothing is left in it.
func (s *State) put(d string, v Entry) {
	if v.blank() {
		delete(s.Entries, d)
	} else {
		s.Entries[d] = v
	}
}

// dropUnknownProjects takes tags of deleted projects off the entries.
func (s *State) dropUnknownProjects() {
	for d, v := range s.Entries {
		gone := func(x string) bool {
			return !slices.ContainsFunc(s.Projects, func(p Project) bool { return p.ID == x })
		}
		if slices.ContainsFunc(v.Projects, gone) {
			v.Projects = slices.DeleteFunc(slices.Clone(v.Projects), gone)
			s.put(d, v)
		}
	}
}
