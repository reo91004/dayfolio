package main

import (
	"cmp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A day can change on two devices, or in the window and on another device, before they meet.
// The merges here know the version both started from, so nothing that somebody wrote is dropped.

const mergeLine = "── 다른 곳에서 따로 고친 내용 ──"
const mergeEnd = "── 여기까지 ──"

// mergeText joins two versions line by line. Lines that both changed differently are both kept.
func mergeText(base, local, remote string) string {
	if local == remote || remote == base {
		return local
	}
	if local == base {
		return remote
	}
	was := lines(base)
	return strings.Join(walkChanges(was, lines(local), lines(remote), func(from, to int, mine, theirs []edit) []string {
		l, r := apply(was, from, to, mine), apply(was, from, to, theirs)
		switch {
		case len(mine) == 0:
			return r
		case len(theirs) == 0:
			return l
		case len(l) == 0: // one side removed all of it: only what the other wrote stays
			return written(nil, theirs)
		case len(r) == 0:
			return written(nil, mine)
		case hasLines(l, r):
			return l
		case hasLines(r, l):
			return r
		case strings.TrimSpace(strings.Join(was[from:to], "")) == "":
			return append(slices.Clone(r), l...) // both only wrote something new here
		}
		out := append(append(slices.Clone(r), mergeLine), l...)
		if to < len(was) {
			out = append(out, mergeEnd)
		}
		return out
	}), "\n")
}

// walkChanges rebuilds a text that two sides changed. join gets every place [from, to) of the old
// text that changed, with the edits of both sides that overlap it, and returns its new lines.
func walkChanges(was, local, remote []string, join func(from, to int, mine, theirs []edit) []string) []string {
	mine, theirs := changes(was, local), changes(was, remote)
	out := []string{}
	at := 0
	for len(mine)+len(theirs) > 0 {
		// The next place that changed: new lines between two old ones, or old lines that changed,
		// with every edit on both sides that overlaps them.
		first := slices.MinFunc(append(slices.Clip(mine[:min(1, len(mine))]), theirs[:min(1, len(theirs))]...), func(a, b edit) int {
			return cmp.Or(cmp.Compare(a.from, b.from), cmp.Compare(a.to, b.to))
		})
		from, to := first.from, first.to
		here := func(e []edit) bool {
			return len(e) > 0 && (e[0].from < to || e[0].from == from && e[0].to == to)
		}
		m, t := 0, 0
		for here(mine[m:]) || here(theirs[t:]) {
			if here(mine[m:]) {
				to, m = max(to, mine[m].to), m+1
			} else {
				to, t = max(to, theirs[t].to), t+1
			}
		}
		out = append(append(out, was[at:from]...), join(from, to, mine[:m], theirs[:t])...)
		at, mine, theirs = to, mine[m:], theirs[t:]
	}
	return append(out, was[at:]...)
}

func lines(s string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(s, "\n")
}

// hasLines compares whole lines: "5 mg" is not part of "15 mg".
func hasLines(all, part []string) bool {
	return strings.Contains("\n"+strings.Join(all, "\n")+"\n", "\n"+strings.Join(part, "\n")+"\n")
}

// edit says that the lines [from, to) of the old text became text.
type edit struct {
	from, to int
	text     []string
}

// written adds the new text of the edits.
func written(out []string, edits []edit) []string {
	for _, e := range edits {
		out = append(out, e.text...)
	}
	return out
}

// apply returns the old lines [from, to) after the edits, which all lie inside.
func apply(was []string, from, to int, edits []edit) []string {
	out := []string{}
	for _, e := range edits {
		out = append(append(out, was[from:e.from]...), e.text...)
		from = e.to
	}
	return append(out, was[from:to]...)
}

// changes finds the edits between two texts from their longest common subsequence of lines.
func changes(was, now []string) []edit {
	head := 0
	for head < len(was) && head < len(now) && was[head] == now[head] {
		head++
	}
	tail := 0
	for tail < len(was)-head && tail < len(now)-head && was[len(was)-1-tail] == now[len(now)-1-tail] {
		tail++
	}
	a, b := was[head:len(was)-tail], now[head:len(now)-tail]
	if len(a)+len(b) == 0 {
		return nil
	}
	if len(a)*len(b) > 4<<20 { // too long to compare: one edit
		return []edit{{head, head + len(a), b}}
	}
	common := make([][]int32, len(a)+1)
	for i := range common {
		common[i] = make([]int32, len(b)+1)
	}
	for i := len(a) - 1; i >= 0; i-- {
		for j := len(b) - 1; j >= 0; j-- {
			if a[i] == b[j] {
				common[i][j] = common[i+1][j+1] + 1
			} else {
				common[i][j] = max(common[i+1][j], common[i][j+1])
			}
		}
	}
	out := []edit{}
	for i, j := 0, 0; i < len(a) || j < len(b); {
		if i < len(a) && j < len(b) && a[i] == b[j] {
			i++
			j++
			continue
		}
		x, y := i, j
		for (i < len(a) || j < len(b)) && !(i < len(a) && j < len(b) && a[i] == b[j]) {
			if j == len(b) || i < len(a) && common[i+1][j] >= common[i][j+1] {
				i++
			} else {
				j++
			}
		}
		out = append(out, edit{head + x, head + i, b[y:j]})
	}
	return out
}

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
// the other left it alone. The order is the remote one, unless only the local one changed.
func mergeList[T comparable](base, local, remote []T, key func(T) string) []T {
	if slices.Equal(local, remote) || slices.Equal(remote, base) {
		return append([]T{}, local...)
	}
	if slices.Equal(local, base) {
		return append([]T{}, remote...)
	}
	wasOrder, was := indexed(base, key)
	mineOrder, mine := indexed(local, key)
	theirOrder, theirs := indexed(remote, key)
	kept, value := []string{}, map[string]T{}
	for _, k := range theirOrder {
		old, known := was[k]
		m, here := mine[k]
		if here && known && theirs[k] == old {
			kept, value[k] = append(kept, k), m
		} else if here || !known || theirs[k] != old {
			kept, value[k] = append(kept, k), theirs[k]
		}
	}
	for _, k := range mineOrder {
		old, known := was[k]
		if _, there := theirs[k]; !there && (!known || mine[k] != old) {
			kept, value[k] = append(kept, k), mine[k]
		}
	}
	if slices.Equal(theirOrder, wasOrder) {
		order := map[string]int{}
		for i, k := range theirOrder { // what was removed here and changed there goes to the end
			order[k] = len(mineOrder) + i
		}
		for i, k := range mineOrder {
			order[k] = i
		}
		slices.SortFunc(kept, func(a, b string) int { return cmp.Compare(order[a], order[b]) })
	}
	out := []T{}
	for _, k := range kept {
		out = append(out, value[k])
	}
	return out
}

// mergeFiles lets a removal win, because the other side may only know the name of a file it never
// received. The same contents attached again are a new file with another ID.
func mergeFiles(base, local, remote Entry) []File {
	in := func(list []File, f File) bool {
		return slices.ContainsFunc(list, func(x File) bool { return x.ID == f.ID })
	}
	// A paper that one side wrote a note on meanwhile counts as new there, as the note would lose its paper.
	wrote := func(side, other Entry, f File) bool {
		return in(side.Files, f) && !in(other.Files, f) && slices.ContainsFunc(side.Parts, func(p Part) bool {
			i := partIn(base.Parts, p.ID)
			return p.onPaper() && strings.Contains(p.ID, "-"+f.SHA[:min(12, len(f.SHA))]+"-") && (i < 0 || base.Parts[i] != p)
		})
	}
	was := slices.DeleteFunc(slices.Clone(base.Files), func(f File) bool { return wrote(local, remote, f) || wrote(remote, local, f) })
	left := func(side, other []File) []File {
		return slices.DeleteFunc(slices.Clone(side), func(f File) bool { return in(was, f) && !in(other, f) })
	}
	return mergeList(was, left(local.Files, remote.Files), left(remote.Files, local.Files), func(f File) string { return f.SHA })
}

func mergeEntry(base, local, remote Entry) Entry {
	return Entry{
		Work:  mergeText(base.Work, local.Work, remote.Work),
		Learn: mergeText(base.Learn, local.Learn, remote.Learn),
		Parts: mergeParts(base.Parts, local.Parts, remote.Parts),
		Tasks: mergeList(base.Tasks, local.Tasks, remote.Tasks, func(t Task) string { return t.Text }),
		// Notes on a lecture changed on both sides stay as two lectures.
		Lectures: mergeList(base.Lectures, local.Lectures, remote.Lectures, func(l Lecture) string { return l.URL + "\x00" + l.Title + "\x00" + l.Progress }),
		Projects: mergeList(base.Projects, local.Projects, remote.Projects, func(p string) string { return p }),
		Files:    mergeFiles(base, local, remote),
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
	return a.Work == b.Work && a.Learn == b.Learn && slices.Equal(a.Parts, b.Parts) && slices.Equal(a.Tasks, b.Tasks) && slices.Equal(a.Lectures, b.Lectures) &&
		slices.Equal(a.Projects, b.Projects) && slices.Equal(a.Files, b.Files)
}

// blank days have nothing to read. They can still say which items they show, see empty.
func (v Entry) blank() bool {
	for _, p := range v.Parts {
		if strings.TrimSpace(p.Text) != "" {
			return false
		}
	}
	return strings.TrimSpace(v.Work+v.Learn) == "" && len(v.Tasks)+len(v.Files)+len(v.Projects)+len(v.Lectures) == 0
}

func (v Entry) empty() bool { return v.blank() && len(v.Parts) == 0 }

// put stores a day, or removes it when nothing is left in it.
func (s *State) put(d string, v Entry) {
	if v.empty() {
		delete(s.Entries, d)
	} else {
		s.Entries[d] = v
	}
}

// fixParents takes off a parent that is gone or leads in a circle. A merge can make one, and the journal must still open.
func fixParents(ps []Project) []Project {
	up := map[string]string{}
	for _, p := range ps {
		up[p.ID] = p.Parent
	}
	out := slices.Clone(ps)
	for i, p := range ps {
		at := p.Parent
		for n := 0; n < len(ps) && at != "" && at != p.ID; n++ {
			at = up[at]
		}
		// Every member of a circle loses its parent, so all computers end up alike.
		if _, known := up[p.Parent]; !known || at == p.ID {
			out[i].Parent = ""
		}
	}
	return out
}

// dropUnknownProjects takes tags of deleted projects off the entries and parents that cannot be off the projects.
func (s *State) dropUnknownProjects() {
	s.Projects = fixParents(s.Projects)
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
