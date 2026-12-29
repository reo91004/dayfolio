//go:build uitest

package main

import "os"

// Only tests/windows.py builds with this tag. It lets the test drive the page inside the window.
// The WebView2 library ignores the usual environment variable for this.
func init() {
	if port := os.Getenv("DAYFOLIO_TEST_DEBUG_PORT"); port != "" {
		browserArgs = []string{"--remote-debugging-port=" + port}
	}
}
