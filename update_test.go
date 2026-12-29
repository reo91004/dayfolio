package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{{"1.3.1", "1.3.0", true}, {"1.10.0", "1.9.9", true}, {"1.3.0", "1.3.0", false}, {"1.2.9", "1.3.0", false}, {"", "1.3.0", false}, {"1.4.0-beta", "1.3.0", false}} {
		if newer(c.a, c.b) != c.want {
			t.Errorf("newer(%q, %q) != %v", c.a, c.b, c.want)
		}
	}
}
func TestUpdateDownloadIsVerified(t *testing.T) {
	body := []byte("program")
	sum := sha256.Sum256(body)
	digest := "sha256:" + hex.EncodeToString(sum[:])
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/file" {
			w.Write(body)
			return
		}
		fmt.Fprintf(w, `{"tag_name":"v9.0.0","assets":[{"name":%q,"size":%d,"digest":%q,"browser_download_url":%q}]}`, updateAsset(), len(body), digest, srv.URL+"/file")
	}))
	defer srv.Close()
	old := updateAPI
	updateAPI = srv.URL
	defer func() { updateAPI = old }()
	dst := filepath.Join(t.TempDir(), "new")
	r, e := latestRelease(context.Background())
	if e != nil || r.number() != "9.0.0" {
		t.Fatal(r, e)
	}
	if e = fetchUpdate(context.Background(), r, dst); e != nil {
		t.Fatal(e)
	}
	for _, bad := range []string{"", "sha256:" + hex.EncodeToString(make([]byte, 32))} {
		r.Assets[0].Digest = bad
		if fetchUpdate(context.Background(), r, dst+"bad") == nil {
			t.Fatalf("accepted digest %q", bad)
		}
	}
}
func TestSwapRestoresOldProgram(t *testing.T) {
	d := t.TempDir()
	app, fresh, old := filepath.Join(d, "app"), filepath.Join(d, "new"), filepath.Join(d, "old")
	os.WriteFile(app, []byte("1"), 0600)
	if swap(app, fresh, old) == nil {
		t.Fatal("swapped in a missing file")
	}
	if b, _ := os.ReadFile(app); string(b) != "1" {
		t.Fatal("old program lost")
	}
	os.WriteFile(fresh, []byte("2"), 0600)
	if e := swap(app, fresh, old); e != nil {
		t.Fatal(e)
	}
	if b, _ := os.ReadFile(app); string(b) != "2" {
		t.Fatal("not replaced")
	}
}
