package tools

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestWebFetch(t *testing.T) {
	x := newTools(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("hello")) }))
	defer srv.Close()
	if _, e := x.Fetch(t.Context(), srv.URL); e == nil {
		t.Fatal("loopback")
	}
	if _, e := publicTarget(t.Context(), "host:80", func(context.Context, string, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("10.0.0.5")}, nil
	}); e == nil {
		t.Fatal("mixed DNS")
	}
	x.AllowPrivate = true
	if s, e := x.Fetch(t.Context(), srv.URL); e != nil || !strings.Contains(s, "hello") {
		t.Fatal(s, e)
	}
}
