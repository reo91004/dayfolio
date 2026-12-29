package main

// Dayfolio's text is plain text that often holds some Markdown. A Notion page holds Notion-flavored
// Markdown, which Notion rewrites in its own way. The code here turns one into the other, finds the
// parts of a page that belong to a day and changes only the lines that differ.

import (
	"regexp"
	"slices"
	"strings"
)

// The headings of a day's page. The first three go both ways, the others only to Notion.
var noteHeads = [...]string{"오늘 한 일", "배운 점과 질문", "다음 할 일", "강의", "첨부 자료"}

const (
	noteWork = iota
	noteLearn
	noteTasks
	noteTwoWay
)

// dayText is a day as lines of plain text under each heading.
type dayText [len(noteHeads)][]string

// Markdown that stays Markdown. Everything else that Notion could read as formatting is escaped, so
// the page shows the characters that were typed.
var (
	mdVerbatim = regexp.MustCompile("^(\\$`[^`]+`\\$|`[^`]+`|</?(span|br|b|i|s|u|quote|date|h[3-6]|mention(-[a-z-]+)?)(\\s+[a-zA-Z-]+=\"[^\"<>\\\\`]*\")*\\s*/?>)")
	mdEntity   = regexp.MustCompile(`^&(lt|gt|amp);`)
	mdPair     = regexp.MustCompile(`^(\*\*|~~)([^*~]+)(\*\*|~~)`)
	mdLink     = regexp.MustCompile("^\\[([^][]*)\\](\\(https?://[^\\s()<>\\\\`]*\\))")
	mdNumber   = regexp.MustCompile(`^[0-9]+[.)]( |$)`)
	mdKept     = regexp.MustCompile(`^(#{3,6} |> )`)
)

const mdSpecial = "\\*_~`$<>[]{}|^"

func encodeInline(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		rest := s[i:]
		if m := mdVerbatim.FindString(rest); m != "" {
			b.WriteString(m)
			i += len(m)
		} else if m := mdPair.FindStringSubmatch(rest); m != nil && m[1] == m[3] {
			b.WriteString(m[1] + encodeInline(m[2]) + m[1])
			i += len(m[0])
		} else if m := mdLink.FindStringSubmatch(rest); m != nil {
			b.WriteString("[" + encodeInline(m[1]) + "]" + m[2])
			i += len(m[0])
		} else {
			// "&lt;" that was typed must not turn into "<".
			if strings.IndexByte(mdSpecial, s[i]) >= 0 || mdEntity.MatchString(rest) {
				b.WriteByte('\\')
			}
			b.WriteByte(s[i])
			i++
		}
	}
	return b.String()
}

func asciiPunct(c byte) bool {
	return c > ' ' && c < 127 && !(c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z')
}

func decodeInline(s string) string {
	// An odd backslash at the end is Notion's line break.
	if (len(s)-len(strings.TrimRight(s, `\`)))%2 == 1 {
		s = s[:len(s)-1]
	}
	var b strings.Builder
	for i := 0; i < len(s); {
		if s[i] == '\\' && i+1 < len(s) && asciiPunct(s[i+1]) {
			b.WriteByte(s[i+1])
			i += 2
			continue
		}
		if m := mdEntity.FindStringSubmatch(s[i:]); m != nil {
			b.WriteString(map[string]string{"lt": "<", "gt": ">", "amp": "&"}[m[1]])
			i += len(m[0])
			continue
		}
		if s[i] == '`' {
			if end := strings.IndexByte(s[i+1:], '`'); end > 0 {
				b.WriteString(s[i : i+end+2])
				i += end + 2
				continue
			}
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}

// fenced marks the lines of closed code and equation blocks, which are copied as they are.
func fenced(lines []string) []bool {
	out := make([]bool, len(lines))
	for i := 0; i < len(lines); i++ {
		open := strings.TrimSpace(lines[i])
		var end string
		if open == "$$" {
			end = "$$"
		} else if strings.HasPrefix(open, "```") && !strings.Contains(open[3:], "`") {
			end = "```"
		} else {
			continue
		}
		for j := i + 1; j < len(lines); j++ {
			if strings.TrimSpace(lines[j]) == end {
				for ; i <= j; i++ {
					out[i] = true
				}
				i = j
				break
			}
		}
	}
	return out
}

// encodeLines gives one line of Markdown for each line of text.
func encodeLines(text []string) []string {
	code := fenced(text)
	out := make([]string, len(text))
	for i, line := range text {
		if code[i] {
			out[i] = line
			continue
		}
		rest := strings.TrimLeft(line, " \t")
		if rest == "" {
			out[i] = "<p />"
			continue
		}
		head := line[:len(line)-len(rest)]
		switch {
		case mdKept.MatchString(rest):
			m := mdKept.FindString(rest)
			head, rest = head+m, rest[len(m):]
		case rest[0] == '#' || strings.HasPrefix(rest, "+ ") || strings.Trim(rest, "-=_ ") == "":
			if strings.IndexByte(mdSpecial, rest[0]) < 0 {
				head, rest = head+`\`+rest[:1], rest[1:]
			}
		case mdNumber.MatchString(rest):
			n := strings.IndexAny(rest, ".)")
			head, rest = head+rest[:n]+`\`+rest[n:n+1], rest[n+1:]
		}
		out[i] = head + encodeInline(rest)
	}
	return out
}

var emptyBlock = []string{"<p />", "<p/>", "<empty-block/>", "<empty-block />"}

// Blocks that stay in Notion. Their addresses would also change on every read.
var foreignLine = regexp.MustCompile(`^\s*(<(page|database|unknown|image|file|video|audio|pdf)\b|!\[)`)

var taskLine = regexp.MustCompile(`^\s*[-*+] \[([ xX])\] (.*)$`)

func taskText(t Task) string {
	x := " "
	if t.Done {
		x = "x"
	}
	return "- [" + x + "] " + strings.ReplaceAll(t.Text, "\n", "<br>")
}

func textTasks(list []string) []Task {
	out := []Task{}
	for _, l := range list {
		if m := taskLine.FindStringSubmatch(l); m != nil {
			out = append(out, Task{strings.ReplaceAll(m[2], "<br>", "\n"), m[1] != " "})
		}
	}
	return out
}

// encodeSection gives one line of Markdown for each plain line under a heading.
func encodeSection(i int, text []string) []string {
	if i == noteWork || i == noteLearn {
		return encodeLines(text)
	}
	out := make([]string, len(text))
	for j, l := range text {
		if m := taskLine.FindStringSubmatch(l); i == noteTasks && m != nil {
			out[j] = "- [" + m[1] + "] " + encodeInline(m[2])
		} else if link := lectureLine.FindStringSubmatch(l); link != nil {
			out[j] = "- [" + encodeInline(link[1]) + "](" + link[2] + ")" + encodeInline(link[3])
		} else {
			out[j] = "- " + encodeInline(strings.TrimPrefix(l, "- "))
		}
	}
	return out
}

var lectureLine = regexp.MustCompile(`^- \[(.*)\]\((https?://[^\s)]*)\)(.*)$`)

// section is what a page holds under one heading: the plain lines that belong to Dayfolio and where
// they are. Other lines there are left alone.
type section struct {
	head  int // line of the heading, or -1
	at    []int
	plain []string
}

// A heading as Markdown or as a tag, possibly coloured or styled.
var (
	noteHeading = regexp.MustCompile(`^(?:(##?) (.*?)(?:\s*\{[^{}]*\})?|<h([12])(?:\s[^<>]*)?>(.*)</h[12]>)\s*$`)
	headStyle   = regexp.MustCompile(`</?(span|b|i|s|u)(\s[^<>]*)?>|\*\*`)
	todoTag     = regexp.MustCompile(`^\s*<todo(\s[^<>]*)?>(.*)</todo>\s*$`)
)

// heading returns the level and the words of a top heading.
func heading(line string) (int, string) {
	m := noteHeading.FindStringSubmatch(line)
	if m == nil {
		return 0, ""
	}
	level, name := len(m[1]), m[2]
	if level == 0 {
		level, name = int(m[3][0]-'0'), m[4]
	}
	return level, strings.TrimSpace(headStyle.ReplaceAllString(name, ""))
}

func parsePage(page []string) (out [len(noteHeads)]section) {
	for i := range out {
		out[i].head = -1
	}
	code := fenced(page)
	in := -1
	for n, line := range page {
		if level, name := heading(line); level > 0 && !code[n] {
			in = -1
			if i := slices.Index(noteHeads[:], name); i >= 0 && level == 2 && out[i].head < 0 {
				in, out[i].head = i, n
			}
			continue
		}
		if in < 0 {
			continue
		}
		var plain string
		switch trimmed := strings.TrimSpace(line); {
		case code[n]:
			plain = line
		case trimmed == "" || foreignLine.MatchString(line):
			continue
		case in == noteTasks:
			if t := todoTag.FindStringSubmatch(line); t != nil {
				x := " "
				if strings.Contains(t[1], `checked="true"`) {
					x = "x"
				}
				line = "- [" + x + "] " + t[2]
			}
			m := taskLine.FindStringSubmatch(line)
			if m == nil || strings.TrimSpace(m[2]) == "" {
				continue
			}
			plain = "- [" + strings.ToLower(m[1]) + "] " + decodeInline(m[2])
		case slices.Contains(emptyBlock, trimmed):
			plain = ""
		default:
			plain = decodeInline(line)
		}
		out[in].at = append(out[in].at, n)
		out[in].plain = append(out[in].plain, plain)
	}
	return out
}

// spread puts an empty line between blocks, without which Markdown reads two lines as one paragraph.
// Code stays as it is.
func spread(page []string) []string {
	code, out := fenced(page), []string{}
	for i, l := range page {
		if i > 0 && l != "" && page[i-1] != "" && !(code[i-1] && code[i]) {
			out = append(out, "")
		}
		out = append(out, l)
	}
	return out
}

// patchPage changes the lines of one section so that they read as want. s holds the lines that may
// change. Every other line of the page stays byte for byte.
func patchPage(page []string, i int, s section, want []string) []string {
	enc := encodeSection(i, want)
	out, ours := slices.Clone(page), make([]bool, len(page))
	splice := func(lo, hi int, add []string, written int) {
		mark := make([]bool, len(add))
		for n := range written {
			mark[n] = true
		}
		out, ours = slices.Replace(out, lo, hi, add...), slices.Replace(ours, lo, hi, mark...)
	}
	if s.head < 0 {
		if len(want) == 0 {
			return page
		}
		add := append([]string{"## " + noteHeads[i]}, enc...)
		splice(len(out), len(out), add, len(add))
	} else {
		edits := changes(s.plain, want)
		to := make([]int, len(edits)) // where the new lines of an edit are in want
		for j, grew := 0, 0; j < len(edits); j++ {
			to[j] = edits[j].from + grew
			grew += len(edits[j].text) - (edits[j].to - edits[j].from)
		}
		for j := len(edits) - 1; j >= 0; j-- {
			e := edits[j]
			add := slices.Clone(enc[to[j] : to[j]+len(e.text)])
			var lo, hi int
			switch {
			case e.to > e.from:
				lo, hi = s.at[e.from], s.at[e.to-1]+1
				for n := lo; n < hi; n++ {
					if !slices.Contains(s.at, n) {
						add = append(add, page[n])
					}
				}
			case e.from < len(s.at):
				lo, hi = s.at[e.from], s.at[e.from]
			case len(s.at) > 0:
				lo, hi = s.at[len(s.at)-1]+1, s.at[len(s.at)-1]+1
			default:
				lo, hi = s.head+1, s.head+1
			}
			splice(lo, hi, add, len(e.text))
		}
	}
	// New lines need an empty line towards their neighbours, as in spread.
	code, apart := fenced(out), []string{}
	for n, l := range out {
		if n > 0 && (ours[n] || ours[n-1]) && l != "" && out[n-1] != "" && !(code[n-1] && code[n]) {
			apart = append(apart, "")
		}
		apart = append(apart, l)
	}
	return apart
}

// pageUpdates turns a change of a page into exact replacements, each of text that is there once.
func pageUpdates(old, now []string) []Obj {
	cur := slices.Clone(old)
	edits := changes(old, now)
	out := []Obj{}
	for i := len(edits) - 1; i >= 0; i-- {
		e := edits[i]
		a, b := e.from, e.to
		grow := func() {
			if a > 0 {
				a--
			} else {
				b++
			}
		}
		// New lines need a neighbour to hang on, and removed ones must not leave a gap.
		if a == b || len(e.text) == 0 && (a > 0 || b < len(cur)) {
			grow()
		}
		all := strings.Join(cur, "\n")
		for b-a < len(cur) {
			part := strings.Join(cur[a:b], "\n")
			if part != "" && strings.Index(all, part) == strings.LastIndex(all, part) {
				break
			}
			grow()
		}
		repl := slices.Concat(cur[a:e.from], e.text, cur[e.to:b])
		out = append(out, Obj{"old_str": strings.Join(cur[a:b], "\n"), "new_str": strings.Join(repl, "\n")})
		cur = slices.Replace(cur, e.from, e.to, e.text...)
		if strings.Join(cur, "\n") == "" {
			// Nothing would be left to hang the next replacement on.
			return []Obj{{"old_str": strings.Join(old, "\n"), "new_str": strings.Join(now, "\n")}}
		}
	}
	return out
}

// sameLines compares what two texts say: spacing around lines and empty lines do not count.
func sameLines(a, b []string) bool {
	trim := func(list []string) []string {
		out := []string{}
		for _, l := range list {
			if l = strings.TrimSpace(l); l != "" {
				out = append(out, l)
			}
		}
		return out
	}
	return slices.Equal(trim(a), trim(b))
}

// overlay applies what changed from base to theirs onto mine, which says the same as base in other
// words. Where both differ, theirs counts, and only lines that mine alone added are kept beside it.
func overlay(base, mine, theirs []string) []string {
	return walkChanges(base, mine, theirs, func(from, to int, m, t []edit) []string {
		if len(t) == 0 {
			return apply(base, from, to, m)
		}
		out := apply(base, from, to, t)
		if from == to {
			for _, l := range written(nil, m) {
				if strings.TrimSpace(l) != "" && !slices.Contains(out, l) {
					out = append(out, l)
				}
			}
		}
		return out
	})
}
