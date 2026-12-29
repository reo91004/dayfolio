//go:build uitest

package main

import (
	"context"
	"net"
	"os"
)

// Only tests/login.py builds with this tag. It replaces the public proxy with the local relay port.
func init() {
	serverURL = os.Getenv("DAYFOLIO_TEST_SERVER")
	dialRelay = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, "127.0.0.1:"+relayPort)
	}
}
