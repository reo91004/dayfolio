package main

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// pdf.js has folders of its own, and only its worker may run WebAssembly.
func TestPDFViewerFiles(t *testing.T) {
	a := &App{Store: fixture(t), host: "h", prefix: "/s/"}
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "http://h/s/x", nil)
		r.URL.Path = "/s/" + path
		a.ServeHTTP(w, r)
		return w
	}
	for path, wasm := range map[string]bool{"": false, "pdf.js": false, "pdfjs/view.js": false, "pdfjs/worker.js": true, "pdfjs/cmaps/UniKS-UCS2-H.bcmap": false, "pdfjs/wasm/jbig2.wasm": false, "pdfjs.txt": false,
		"documents.js": false, "documents/docx.js": false, "documents/hwp.js": true, "documents/hwp.wasm": false, "documents.txt": false,
		"katex/katex.js": false, "katex/katex.css": false, "katex/fonts/KaTeX_Main-Regular.woff2": false, "katex.txt": false} {
		w := get(path)
		if w.Code != http.StatusOK || strings.Contains(w.Header().Get("Content-Security-Policy"), "wasm-unsafe-eval") != wasm {
			t.Fatal(path, w.Code, w.Header())
		}
	}
	for _, path := range []string{"pdfjs/../main.go", "pdfjs/../../licenses/pdfjs.txt", "other/app.js", "pdfjs", "documents", "documents/../app.js", "katex/../app.js"} {
		if w := get(path); w.Code != http.StatusNotFound {
			t.Fatal(path, w.Code)
		}
	}
	// The browser unpacks this one and compiles it while it arrives, which takes both headers.
	if h := get("documents/hwp.wasm").Header(); h.Get("Content-Encoding") != "gzip" || h.Get("Content-Type") != "application/wasm" {
		t.Fatal(h)
	}
}

// A quote from a paper goes to Notion as the text it is and comes back unchanged.
func TestNotionKeepsPDFQuote(t *testing.T) {
	text := []string{"> A passage \\* with 2 \\[1\\] marks", "> [my_paper (v2).pdf 3쪽](#pdf-0123456789ab-3)", ""}
	page := append([]string{"## " + noteHeads[0]}, encodeLines(text)...)
	back := parsePage(strings.Split(normalized(strings.Join(page, "\n")), "\n"))
	if !slices.Equal(parsePage(page)[0].plain, text) || !sameLines(lineKeys(back[0].plain), lineKeys(text)) {
		t.Fatalf("%q\n%q", page, back[0].plain)
	}
}
