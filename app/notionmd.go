package main

// Dayfolio's text is plain text that often holds some Markdown. A Notion page holds Notion-flavored
// Markdown, which Notion rewrites in its own way. The code here turns one into the other, finds the
// parts of a page that belong to a day and changes only the lines that differ.

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// The headings of a day's page. The first three go both ways, the others only to Notion.
var noteHeads = [...]string{"오늘 한 일", "배운 점과 질문", "다음 할 일", "강의", "첨부 자료", "추가 항목"}

const (
	noteWork = iota
	noteLearn
	noteTasks
	noteTwoWay
	noteExtra = 5
)

// dayText is a day as lines of plain text under each heading.
type dayText [len(noteHeads)][]string

// Markdown that stays Markdown. Everything else that Notion could read as formatting is escaped, so
// the page shows the characters that were typed.
var (
	mdVerbatim = regexp.MustCompile("^(\\$`[^`]+`\\$|`[^`]+`|</?(span|br|b|i|s|u|date|h[3-6]|mention(-[a-z-]+)?)(\\s+[a-zA-Z-]+=\"[^\"<>\\\\`]*\")*\\s*/?>)")
	mdEntity   = regexp.MustCompile(`^&(lt|gt|amp);`)
	mdPair     = regexp.MustCompile(`^(\*\*|~~)([^*~\s](?:[^*~]*[^*~\s])?)(\*\*|~~)`)
	// One star on each side, and not between letters or digits as in 2*3*4. editor.js reads it the same way.
	mdItalic = regexp.MustCompile("(^|[^A-Za-z0-9*\\\\])\\*([^*~`\\s](?:[^*~`]*[^*~`\\s])?)\\*($|[^A-Za-z0-9*])")
	mdLink   = regexp.MustCompile("^\\[([^][]*)\\](\\(https?://[^\\s()<>\\\\`]*\\))")
	mdNumber = regexp.MustCompile(`^[0-9]+[.)]( |$)`)
	mdKept   = regexp.MustCompile(`^(#{3,6} |> )`)
	// The two largest headings of a page divide the day, so those in the text take the next size there.
	mdTitle = regexp.MustCompile(`^\s*##? `)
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
			// As a tag, since "**(1)**은" is not bold in Markdown.
			tag := map[string]string{"**": "b", "~~": "s"}[m[1]]
			b.WriteString("<" + tag + ">" + encodeInline(m[2]) + "</" + tag + ">")
			i += len(m[0])
		} else if at := italicAt(s, i); at != nil {
			b.WriteString("<i>" + encodeInline(s[at[4]:at[5]]) + "</i>")
			i = at[5] + 1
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

// italicAt finds italic text whose first star is at i. A star in an address is part of it.
func italicAt(s string, i int) []int {
	if s[i] != '*' || strings.Contains(s[strings.LastIndexAny(s[:i], " \t\n")+1:i], "://") {
		return nil
	}
	_, before := utf8.DecodeLastRuneInString(s[:i])
	at := mdItalic.FindStringSubmatchIndex(s[i-before:])
	if at == nil || at[4] != before+1 {
		return nil
	}
	for n := range at {
		at[n] += i - before
	}
	return at
}

// Notion gives formatting back as tags, cut where the formatting inside changes, and makes links of
// addresses and of file names: [train.py](http://train.py). What follows takes both back.
var (
	mdTags    = [][2]string{{"b", "**"}, {"s", "~~"}, {"i", "*"}, {"code", "`"}}
	mdAddress = regexp.MustCompile(`\[((?:[^\]\[\\]|\\.)+)\]\((<[^<>\s]*>|[^\s()<>]*)\)`)
	mdStyle   = regexp.MustCompile("</?(?:b|i|s|u|code|span)(?:\\s[^<>]*)?>|\\*\\*([^*~]+)\\*\\*|~~([^*~]+)~~|`([^`]+)`")
)

var lastBreak = regexp.MustCompile(`(\S)(?:\s*<br>)+\s*$`)

// breaks writes line breaks as Dayfolio does. One at the end shows nothing: Notion leaves it where
// the last line of a block was removed.
func breaks(s string) string {
	return lastBreak.ReplaceAllString(strings.ReplaceAll(s, "<br />", "<br>"), "$1")
}

// tagged returns what is in the tag that s starts with, together with neighbours of the same tag.
func tagged(s, tag string) (inner string, size int) {
	open, end := "<"+tag+">", "</"+tag+">"
	for strings.HasPrefix(s[size:], open) {
		n := strings.Index(s[size:], end)
		if n < 0 {
			break
		}
		inner, size = inner+s[size+len(open):size+n], size+n+len(end)
	}
	return inner, size
}

func unstyled(s string) string {
	for {
		t := mdItalic.ReplaceAllString(mdStyle.ReplaceAllString(s, "$1$2$3"), "$1$2$3")
		if t == s {
			return s
		}
		s = t
	}
}

// selfLink reports that a link only repeats its own words as the address.
func selfLink(words, address string) bool {
	plain := func(s string) string {
		if t, e := url.PathUnescape(s); e == nil {
			s = t
		}
		return strings.TrimSuffix(s, "/")
	}
	address = plain(strings.Trim(address, "<>"))
	return slices.ContainsFunc([]string{plain(words), plain(unstyled(words))}, func(w string) bool {
		return slices.Contains([]string{w, "http://" + w, "https://" + w, "mailto:" + w}, address)
	})
}

// lineKeys gives what each line says without how it is written, to know a line again that Notion
// rewrote. Code counts to the letter, except for the language, which Notion renames.
func lineKeys(text []string) []string {
	code, out := fenced(text), make([]string, len(text))
	end := ""
	for i, l := range text {
		t := strings.TrimSpace(l)
		switch {
		case code[i] && end == "":
			end, out[i] = fenceEnd(t), t[:min(3, len(t))]+"\n"+text[i+1]
		case code[i]:
			if t == end {
				end = ""
			}
			out[i] = "\n" + l
		default:
			l = mdAddress.ReplaceAllStringFunc(l, func(link string) string {
				if m := mdAddress.FindStringSubmatch(link); selfLink(m[1], m[2]) {
					return m[1]
				}
				return link
			})
			out[i] = strings.Join(strings.Fields(unstyled(breaks(mdTitle.ReplaceAllString(l, "### ")))), " ")
		}
	}
	return out
}

// reword gives the lines of got that say the same as a line of mine the words of mine.
func reword(got, mine []string) []string {
	words, out := map[string][]string{}, slices.Clone(got)
	for i, k := range lineKeys(mine) {
		words[k] = append(words[k], mine[i])
	}
	for i, k := range lineKeys(got) {
		if w := words[k]; len(w) > 0 {
			out[i] = w[0]
			words[k] = w[min(1, len(w)-1):]
		}
	}
	return out
}

func asciiPunct(c byte) bool {
	return c > ' ' && c < 127 && !(c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z')
}

func decodeInline(s string) string {
	s = breaks(s)
	// An odd backslash at the end is Notion's line break.
	if (len(s)-len(strings.TrimRight(s, `\`)))%2 == 1 {
		s = s[:len(s)-1]
	}
	var b strings.Builder
next:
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
		if s[i] == '<' {
			for _, t := range mdTags {
				inner, size := tagged(s[i:], t[0])
				if size == 0 {
					continue
				}
				if t[0] != "code" {
					inner = decodeInline(inner)
				}
				md := t[1] + inner + t[1]
				if t[0] == "code" && strings.Contains(inner, "`") {
					break
				}
				plain := mdPair.FindString(md) == md
				if t[0] == "i" {
					// Beside another star or a letter it would no longer be read as italic.
					whole := b.String() + md + s[i+size:min(i+size+1, len(s))]
					at := italicAt(whole, b.Len())
					plain = at != nil && at[5] == b.Len()+len(md)-1 && !strings.ContainsAny(whole[b.Len()+len(md):], `<\\`)
				}
				if t[0] != "code" && !plain {
					md = "<" + t[0] + ">" + inner + "</" + t[0] + ">"
				}
				b.WriteString(md)
				i += size
				continue next
			}
		}
		if at := mdAddress.FindStringSubmatchIndex(s[i:]); s[i] == '[' && at != nil && at[0] == 0 {
			if words := decodeInline(s[i+at[2] : i+at[3]]); selfLink(words, s[i+at[4]:i+at[5]]) {
				b.WriteString(words)
				i += at[1]
				continue
			}
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}

// fenceEnd is the line that ends the block which open begins. The other mark inside is a part of it.
func fenceEnd(open string) string {
	if open == "$$" {
		return open
	}
	return "```"
}

// fenced marks the lines of closed code and equation blocks, which are copied as they are.
func fenced(lines []string) []bool {
	out := make([]bool, len(lines))
	for i := 0; i < len(lines); i++ {
		open := strings.TrimSpace(lines[i])
		if open != "$$" && (!strings.HasPrefix(open, "```") || strings.Contains(open[3:], "`")) {
			continue
		}
		end := fenceEnd(open)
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
	end := ""
	for i, line := range text {
		if code[i] {
			out[i] = line
			t := strings.TrimSpace(line)
			if end == "" && t == "```" {
				out[i] = strings.Replace(line, t, "```txt", 1) // or Notion takes it for JavaScript
			}
			if end == "" {
				end = fenceEnd(t)
			} else if t == end {
				end = ""
			}
			continue
		}
		rest := strings.TrimLeft(line, " \t")
		if rest == "" {
			out[i] = "<p />"
			continue
		}
		head := line[:len(line)-len(rest)]
		switch {
		case mdTitle.MatchString(rest):
			head, rest = head+"### ", rest[strings.Index(rest, " ")+1:]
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
var foreignLine = regexp.MustCompile(`^\s*(<(page|database|unknown|image|file|video|audio|pdf|bookmark|embed|folder|mail|meeting-notes|external_object_instance|custom-block)\b|!\[)`)

// A line that only opens or closes a block, such as <callout icon="x"> or </callout>. What was typed
// in Dayfolio never looks like this, because its "<" is escaped.
var blockTag = regexp.MustCompile(`^\s*<(/?)([a-z][a-z0-9_-]*)(?:\s[^<>]*[^<>/]|\s*)>\s*$`)

// pageLines splits a page into lines, but keeps together what Notion spreads over several and what
// is read or replaced as one: blocks that stay in Notion, headings and to-dos with a colour.
func pageLines(content string) []string {
	in, out := lines(content), []string{}
	code := fenced(in)
	for i := 0; i < len(in); i++ {
		m := blockTag.FindStringSubmatch(in[i])
		if m == nil || code[i] || m[1] != "" {
			out = append(out, in[i])
			continue
		}
		n := slices.IndexFunc(in[i:], func(l string) bool { return strings.TrimSpace(l) == "</"+m[2]+">" })
		if n > 0 && (foreignLine.MatchString(in[i]) || n == 2 && slices.Contains([]string{"h1", "h2", "todo"}, m[2])) {
			out = append(out, strings.Join(in[i:i+n+1], "\n"))
			i += n
		} else {
			out = append(out, in[i])
		}
	}
	return out
}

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
	if i == noteWork || i == noteLearn || i == noteExtra {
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
	noteHeading = regexp.MustCompile(`(?s)^(?:(##?) (.*?)(?:\s*\{[^{}]*\})?|<h([12])(?:\s[^<>]*)?>\s*(.*?)\s*</h[12]>)\s*$`)
	headStyle   = regexp.MustCompile(`</?(span|b|i|s|u)(\s[^<>]*)?>|\*\*`)
	todoTag     = regexp.MustCompile(`(?s)^\s*<todo(\s[^<>]*)?>\s*(.*?)\s*</todo>\s*$`)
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
			if plain = line; trimmed == "```txt" {
				plain = strings.Replace(line, trimmed, "```", 1)
			}
		case trimmed == "" || foreignLine.MatchString(line) || blockTag.MatchString(line):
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
// words. Where both differ, theirs counts, except for the lines of base in it. Only lines that mine
// alone added are kept beside it.
func overlay(base, mine, theirs []string) []string {
	return walkChanges(base, mine, theirs, func(from, to int, m, t []edit) []string {
		if len(t) == 0 {
			return apply(base, from, to, m)
		}
		out := apply(base, from, to, t)
		for i, l := range reword(out, apply(base, from, to, m)) {
			if slices.Contains(base[from:to], out[i]) {
				out[i] = l
			}
		}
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
