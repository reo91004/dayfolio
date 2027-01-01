package main

import (
	"cmp"
	"errors"
	"regexp"
	"slices"
	"strings"
)

// Section is one item of the list that all days follow, or a template: one that lists the items of the days
// that chose it. A day chooses it with a Part of the same ID.
type Section struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Off   bool   `json:"off,omitempty"`   // always so for a template, which versions before 1.10 take for an item
	Items string `json:"items,omitempty"` // of a template: the IDs in their order, with spaces between
}

// Part is what differs from the list on one day, and the text of an item beside Work and Learn. The one
// of a template is the day's choice, unless it has a text: then version 1.9 took the template for an item.
// A note on a paper is a part as well, see onPaper.
type Part struct {
	ID    string `json:"id"`
	Title string `json:"title,omitempty"`
	Text  string `json:"text,omitempty"`
	Off   bool   `json:"off,omitempty"`
}

// The list as long as nobody changed it. A journal stores none then.
var standardSections = []Section{{ID: "work", Title: "오늘 한 일"}, {ID: "learn", Title: "배운 점과 질문"}, {ID: "tasks", Title: "다음 할 일"}, {ID: "lectures", Title: "강의"}, {ID: "files", Title: "첨부 자료"}}

const maxSections = 20

func allSections(list []Section) []Section {
	if len(list) == 0 {
		return standardSections
	}
	return list
}

func storedSections(list []Section) []Section {
	if slices.Equal(list, standardSections) {
		return nil
	}
	return list
}

func isTemplate(id string) bool { return strings.HasPrefix(id, "template-") }

// itemsOf leaves the templates out.
func itemsOf(list []Section) []Section {
	return slices.DeleteFunc(slices.Clone(list), func(x Section) bool { return isTemplate(x.ID) })
}

// A part of a paper is named after it, with the start of its sha256: note-<12 of it>-<12 random>. The title is the
// label. The text is a quote of the passage with a link to its place, #pdf-<12 of it>-<page>[-<which one on the
// page>], and below it the comment. A note- that ends in -box or -line is a box around its passage or a line through it. The
// passage of a cut- is hidden, and its comment stands in the place. own- is not used.
var paperPart = regexp.MustCompile(`^(note|cut|own)-[0-9a-f]{12}-`)

func (p Part) onPaper() bool { return paperPart.MatchString(p.ID) }

// outline is a table of contents that people write for a project, outline-<project>, or for none, outline-all. Any more
// of a project end in _<12 random>. The day is only the one on which it was begun, so it is no item of it. A line of
// three dashes ends a page. The links lead to pages of papers: [p.3](#pdf-<12 of sha>-<page>).
func (p Part) outline() bool { return strings.HasPrefix(p.ID, "outline-") }

// outlined is the name of the project that an outline is for.
func (s State) outlined(p Part) string {
	for _, x := range s.Projects {
		if own := "outline-" + x.ID; p.ID == own || len(p.ID) == len(own)+13 && strings.HasPrefix(p.ID, own+"_") {
			return x.Name
		}
	}
	return ""
}

var outlineItem = regexp.MustCompile(`^ *(?:\d+[.)]|-) `)

// outlineMarkdown puts each body of an outline, whose lines begin with nine spaces, where Markdown wants it: after an empty
// line and below the words that it belongs to.
func outlineMarkdown(text string) string {
	lines, room, inBody := strings.Split(text, "\n"), "", false
	for i, l := range lines {
		words, body := strings.CutPrefix(l, "         ")
		switch {
		case l == "---":
			room, lines[i] = "", "\n---" // right below words it would make them a heading
		case !body:
			room = strings.Repeat(" ", len(outlineItem.FindString(l)))
		case inBody:
			lines[i] = room + words
		default:
			lines[i] = "\n" + room + words
		}
		inBody = body
	}
	return strings.Join(lines, "\n")
}
func (v Entry) outlines() []Part {
	return slices.DeleteFunc(slices.Clone(v.Parts), func(p Part) bool { return !p.outline() || strings.TrimSpace(p.Text) == "" })
}

// notes are the parts that belong to papers. They are no items of the day, so what goes to others never has them.
func (v Entry) notes() []Part {
	notes := slices.DeleteFunc(slices.Clone(v.Parts), func(p Part) bool { return !p.onPaper() })
	for i, p := range notes {
		// Whether there are own words tells it, also after a change in an older app or on two computers.
		if strings.HasPrefix(p.ID, "cut-") {
			notes[i].Title = "가림"
			if _, _, comment := p.passage(); comment != "" {
				notes[i].Title = "내 말"
			}
		}
	}
	return notes
}

// passage takes a note apart: what it quotes, the page of that, and the comment.
func (p Part) passage() (passage, page, comment string) {
	lines, n := strings.Split(p.Text, "\n"), 0
	for ; n < len(lines) && page == "" && strings.HasPrefix(lines[n], ">"); n++ {
		if m := paperLink.FindStringSubmatch(lines[n]); m == nil {
			passage += " " + strings.TrimSpace(lines[n][1:])
		} else {
			page = m[1] // the link ends the quote
		}
	}
	return strings.TrimSpace(passage), page, strings.TrimSpace(strings.Join(lines[n:], "\n"))
}

func (p Part) choice() bool { return isTemplate(p.ID) && p.Text == "" }

func sectionIn(list []Section, id string) int {
	return slices.IndexFunc(list, func(x Section) bool { return x.ID == id })
}

func partIn(list []Part, id string) int {
	return slices.IndexFunc(list, func(x Part) bool { return x.ID == id })
}

func validSections(list []Section) error {
	seen := map[string]bool{}
	for _, x := range list {
		if !ident.MatchString(x.ID) || seen[x.ID] || x.Title == "" || x.Title != strings.TrimSpace(x.Title) || !validTitle(x.Title) {
			return errors.New(badTitle)
		}
		for _, id := range strings.Fields(x.Items) {
			if !isTemplate(x.ID) || !ident.MatchString(id) {
				return errors.New(badTitle)
			}
		}
		seen[x.ID] = true
	}
	if len(list) > 0 && slices.ContainsFunc(standardSections, func(x Section) bool { return !seen[x.ID] }) {
		return errors.New("기본 항목은 지울 수 없습니다")
	}
	return nil
}

// title is what the day calls an item.
func (s State) title(v Entry, id string) string {
	if i := partIn(v.Parts, id); i >= 0 && v.Parts[i].Title != "" {
		return v.Parts[i].Title
	}
	list := allSections(s.Sections)
	if i := sectionIn(list, id); i >= 0 {
		return list[i].Title
	}
	return "이름 없는 항목"
}

// follows returns the items as the day has them: those of its template in that order, and the others off.
func (s State) follows(v Entry) []Section {
	list := itemsOf(allSections(s.Sections))
	for _, t := range s.Sections {
		if i := partIn(v.Parts, t.ID); i < 0 || t.Items == "" || !v.Parts[i].choice() {
			continue
		}
		out := []Section{}
		for _, id := range strings.Fields(t.Items) {
			if i := sectionIn(list, id); i >= 0 {
				x := list[i]
				x.Off = false
				out, list = append(out, x), slices.Delete(list, i, i+1)
			}
		}
		for _, x := range list {
			x.Off = true
			out = append(out, x)
		}
		return out
	}
	return list
}

// layout returns the items of a day in their order. One that holds something is always among them.
func (s State) layout(v Entry) (out []Section) {
	list := s.follows(v)
	has := map[string]bool{"work": v.Work != "", "learn": v.Learn != "", "tasks": len(v.Tasks) > 0, "lectures": len(v.Lectures) > 0, "files": len(v.Files) > 0}
	for _, p := range v.Parts {
		has[p.ID] = has[p.ID] || p.Text != ""
	}
	for _, x := range list {
		off := x.Off
		if i := partIn(v.Parts, x.ID); i >= 0 {
			off = v.Parts[i].Off
		}
		if !off || has[x.ID] {
			out = append(out, Section{ID: x.ID, Title: s.title(v, x.ID)})
		}
	}
	for _, p := range v.Parts {
		if sectionIn(list, p.ID) < 0 && !p.choice() && !p.onPaper() && !p.outline() && (!p.Off || has[p.ID]) {
			out = append(out, Section{ID: p.ID, Title: s.title(v, p.ID)})
		}
	}
	return out
}

// extras are the day's texts beside Work and Learn, under their titles.
func (s State) extras(v Entry) (out []Part) {
	for _, x := range s.layout(v) {
		if i := partIn(v.Parts, x.ID); i >= 0 && strings.TrimSpace(v.Parts[i].Text) != "" {
			out = append(out, Part{ID: x.ID, Title: x.Title, Text: v.Parts[i].Text})
		}
	}
	return out
}

// keepSections keeps a removed item switched off while some day has text in it, so its title stays known.
func (s *State) keepSections(old []Section) {
	list := slices.Clone(allSections(s.Sections))
	for _, x := range old {
		if sectionIn(list, x.ID) >= 0 {
			continue
		}
		for _, v := range s.Entries {
			if i := partIn(v.Parts, x.ID); i >= 0 && v.Parts[i].Text != "" {
				x.Off = true
				list = append(list, x)
				break
			}
		}
	}
	s.Sections = storedSections(list)
}

// pick is the three-way merge of one value. Changed on both sides, it becomes the remote one.
func pick[T comparable](base, local, remote T) T {
	if remote == base {
		return local
	}
	return remote
}

func mergeSections(base, local, remote []Section) []Section {
	b, l, r := allSections(base), allSections(local), allSections(remote)
	was, mine, theirs := fillItems(b, l, r), fillItems(l, r, b), fillItems(r, l, b)
	out := mergeList(was, mine, theirs, func(x Section) string { return x.ID })
	for i, x := range out {
		if b, l, r := sectionIn(was, x.ID), sectionIn(mine, x.ID), sectionIn(theirs, x.ID); b >= 0 && l >= 0 && r >= 0 {
			b, l, r := was[b], mine[l], theirs[r]
			out[i] = Section{x.ID, pick(b.Title, l.Title, r.Title), pick(b.Off, l.Off, r.Off), pick(b.Items, l.Items, r.Items)}
		}
	}
	return storedSections(out)
}

// fillItems gives back to templates what a version before 1.10 dropped when it wrote the list.
func fillItems(list []Section, known ...[]Section) []Section {
	list = slices.Clone(list)
	for i, x := range list {
		for _, k := range known {
			if j := sectionIn(k, x.ID); j >= 0 {
				list[i].Items = cmp.Or(list[i].Items, k[j].Items)
			}
		}
	}
	return list
}

func mergeParts(base, local, remote []Part) []Part {
	if slices.Equal(local, remote) || slices.Equal(remote, base) {
		return slices.Clone(local)
	}
	if slices.Equal(local, base) {
		return slices.Clone(remote)
	}
	var out []Part
	for _, p := range slices.Concat(remote, local) {
		if partIn(out, p.ID) >= 0 {
			continue
		}
		b, l, r := partIn(base, p.ID), partIn(local, p.ID), partIn(remote, p.ID)
		// A day has one template, and the choice that got here first stays.
		if p.choice() && slices.ContainsFunc(out, Part.choice) {
			continue
		}
		was := Part{ID: p.ID}
		if b >= 0 {
			was = base[b]
		}
		// Where a part is gone its text was removed. Its title still names what the other side wrote.
		mine, theirs := was, was
		mine.Text, theirs.Text = "", ""
		if l >= 0 {
			mine = local[l]
		}
		if r >= 0 {
			theirs = remote[r]
		}
		// Removed on one side and left alone on the other.
		if b >= 0 && (l < 0 && theirs == was || r < 0 && mine == was) {
			continue
		}
		// A comment is nothing without its passage, so a note that one side changed stays whole.
		if b >= 0 && p.onPaper() && (l < 0 || r < 0) {
			out = append(out, p)
			continue
		}
		out = append(out, Part{p.ID, pick(was.Title, mine.Title, theirs.Title), mergeText(was.Text, mine.Text, theirs.Text), pick(was.Off, mine.Off, theirs.Off)})
	}
	return out
}

func mergeProjects(base, local, remote []Project) []Project {
	in := func(list []Project, id string) int {
		return slices.IndexFunc(list, func(p Project) bool { return p.ID == id })
	}
	// A child that only moved up because its parent was deleted does not outlive its own deletion elsewhere.
	kept := func(side, other []Project) []Project {
		return slices.DeleteFunc(slices.Clone(side), func(p Project) bool {
			i := in(base, p.ID)
			if i < 0 || base[i].Parent == "" || in(other, p.ID) >= 0 || in(side, base[i].Parent) >= 0 {
				return false
			}
			moved := base[i]
			moved.Parent = p.Parent
			return moved == p
		})
	}
	out := mergeList(base, kept(local, remote), kept(remote, local), func(p Project) string { return p.ID })
	for i, p := range out {
		b, l, r := in(base, p.ID), in(local, p.ID), in(remote, p.ID)
		if b >= 0 && l >= 0 && r >= 0 {
			was, mine, theirs := base[b], local[l], remote[r]
			out[i] = Project{ID: p.ID, Name: pick(was.Name, mine.Name, theirs.Name), Color: pick(was.Color, mine.Color, theirs.Color), Parent: pick(was.Parent, mine.Parent, theirs.Parent)}
		}
	}
	return out
}

// joinBase is what journals without a common version start from: the projects every new journal has that
// are unused here, and those that both sides hold, so that a change on one of them is seen as one.
func joinBase(untouched, a, b []Project) []Project {
	out := slices.Clone(untouched)
	for _, p := range firstProjects {
		same := func(x Project) bool { return x.ID == p.ID }
		if !slices.ContainsFunc(out, same) && slices.ContainsFunc(a, same) && slices.ContainsFunc(b, same) {
			out = append(out, p)
		}
	}
	return out
}

// itemFormat marks what this version writes to the other computers.
const itemFormat = 3

// syncFormat marks what this computer remembers of the others. An older one is fetched anew: 2 since the
// journal has parents and parts, 3 since it has templates, 4 since it has period goals.
const syncFormat = 4

// restore gives back the fields an older writer did not know, using the local copy.
func restore(v, known journalItem) journalItem {
	if v.V < 3 && v.Date == "" {
		v.Goals = mergeGoals(nil, v.Goals, known.Goals)
	}
	if v.V >= 2 {
		return v
	}
	if v.Date != "" {
		// An upgraded computer may have added some of its own since.
		v.Entry.Parts = mergeParts(nil, v.Entry.Parts, known.Entry.Parts)
		return v
	}
	v.Projects, v.Sections = slices.Clone(v.Projects), mergeSections(nil, v.Sections, known.Sections)
	for i, p := range v.Projects {
		if j := slices.IndexFunc(known.Projects, func(k Project) bool { return k.ID == p.ID }); j >= 0 {
			v.Projects[i].Parent = cmp.Or(p.Parent, known.Projects[j].Parent)
		}
	}
	return v
}
