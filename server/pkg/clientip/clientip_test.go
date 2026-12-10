package clientip

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

var loopback = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")}

func TestResolve(t *testing.T) {
	docker := append([]netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")}, loopback...)
	tests := []struct {
		name    string
		trusted []netip.Prefix
		remote  string
		xff     []string
		realIP  string
		want    string
	}{
		// Attacks: the client writes the headers itself.
		{"direct client forging X-Forwarded-For", loopback, "203.0.113.9:4000", []string{"198.51.100.1"}, "", "203.0.113.9"},
		{"direct client forging X-Real-IP", loopback, "203.0.113.9:4000", nil, "198.51.100.1", "203.0.113.9"},
		{"forged entry ahead of the proxy's own", loopback, "127.0.0.1:5000", []string{"198.51.100.1, 203.0.113.9"}, "", "203.0.113.9"},
		{"forged entries over several header lines", loopback, "127.0.0.1:5000", []string{"198.51.100.1", "198.51.100.2, 203.0.113.9"}, "", "203.0.113.9"},
		{"X-Real-IP ignored when X-Forwarded-For is present", loopback, "127.0.0.1:5000", []string{"203.0.113.9"}, "198.51.100.1", "203.0.113.9"},
		{"no trusted proxies at all", nil, "127.0.0.1:5000", []string{"203.0.113.9"}, "", "127.0.0.1"},
		{"unreadable hop from the proxy", loopback, "127.0.0.1:5000", []string{"198.51.100.1, unknown"}, "", "127.0.0.1"},
		{"private network not trusted by default", loopback, "172.18.0.2:5000", []string{"198.51.100.1"}, "", "172.18.0.2"},

		// Legitimate proxies.
		{"Caddy on the same host", loopback, "127.0.0.1:5000", []string{"203.0.113.9"}, "", "203.0.113.9"},
		{"Caddy over IPv6 loopback", loopback, "[::1]:5000", []string{"2001:db8::7"}, "", "2001:db8::7"},
		{"IPv4-mapped loopback peer", loopback, "[::ffff:127.0.0.1]:5000", []string{"203.0.113.9"}, "", "203.0.113.9"},
		{"nginx in Docker appending to the chain", docker, "172.18.0.2:5000", []string{"203.0.113.9, 172.18.0.3"}, "", "203.0.113.9"},
		{"proxy sending only X-Real-IP", docker, "172.18.0.2:5000", nil, "203.0.113.9", "203.0.113.9"},
		{"hop written with a port", loopback, "127.0.0.1:5000", []string{"203.0.113.9:6000"}, "", "203.0.113.9"},
		{"request from inside the trusted network", loopback, "127.0.0.1:5000", []string{"127.0.0.2"}, "", "127.0.0.2"},
		{"trusted proxy that adds nothing", loopback, "127.0.0.1:5000", nil, "", "127.0.0.1"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.RemoteAddr = tc.remote
			for _, v := range tc.xff {
				req.Header.Add("X-Forwarded-For", v)
			}
			if tc.realIP != "" {
				req.Header.Set("X-Real-IP", tc.realIP)
			}
			if got := NewResolver(tc.trusted).Resolve(req); got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestResolve_ShouldWarnOnceWhenAnUntrustedPeerSendsForwardingHeaders(t *testing.T) {
	var lines []string
	res := NewResolver(loopback)
	res.logf = func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	send := func(remote string, header string) {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.RemoteAddr = remote
		if header != "" {
			req.Header.Set(header, "203.0.113.9")
		}
		res.Resolve(req)
	}

	send("127.0.0.1:5000", "X-Forwarded-For") // trusted proxy: nothing to report
	send("172.18.0.2:5000", "")               // untrusted, but no headers: nothing ignored
	if len(lines) != 0 {
		t.Fatalf("warned without ignoring a header: %q", lines)
	}
	send("172.18.0.2:5000", "X-Real-IP")
	send("172.18.0.2:5000", "X-Forwarded-For")
	if len(lines) != 1 {
		t.Fatalf("got %d warnings, want exactly 1: %q", len(lines), lines)
	}
	if !strings.Contains(lines[0], "172.18.0.2") || !strings.Contains(lines[0], "MQVI_TRUSTED_PROXIES") {
		t.Fatalf("warning does not name the peer and the setting: %q", lines[0])
	}
}

func TestLimitKey(t *testing.T) {
	tests := []struct{ name, ip, want string }{
		{"IPv4 unchanged", "203.0.113.9", "203.0.113.9"},
		{"IPv6 counted by its /64", "2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"},
		{"another address in the same /64", "2001:db8:1:2::1", "2001:db8:1:2::/64"},
		{"neighbouring /64 is separate", "2001:db8:1:3::1", "2001:db8:1:3::/64"},
		{"IPv4-mapped is IPv4", "::ffff:203.0.113.9", "203.0.113.9"},
		{"zone dropped", "fe80::1%eth0", "fe80::/64"},
		{"unparseable passed through", "not-an-ip", "not-an-ip"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := limitKey(tc.ip); got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestMiddleware_ShouldHandHandlersTheResolvedAddress(t *testing.T) {
	var got string
	h := NewResolver(loopback).Middleware(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		got = FromRequest(r)
	}))
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "127.0.0.1:5000"
	req.Header.Set("X-Forwarded-For", "203.0.113.9")
	h.ServeHTTP(httptest.NewRecorder(), req)
	if got != "203.0.113.9" {
		t.Fatalf("handler saw %q, want 203.0.113.9", got)
	}
}

func TestFromRequest_ShouldNeverReadHeadersWithoutTheMiddleware(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "127.0.0.1:5000"
	req.Header.Set("X-Forwarded-For", "203.0.113.9")
	if got := FromRequest(req); got != "127.0.0.1" {
		t.Fatalf("got %q, want the connecting address", got)
	}
}

// Only this package may decide who the client is. A handler that reads X-Forwarded-For or
// RemoteAddr on its own reopens the bypass this package closed, and it would still compile.
func TestOnlyClientIPReadsForwardingHeadersOrRemoteAddr(t *testing.T) {
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "go.mod")); err != nil {
		t.Fatalf("module root not found at %s: %v", root, err)
	}
	self, err := filepath.Abs(".")
	if err != nil {
		t.Fatal(err)
	}
	forbidden := map[string]bool{"x-forwarded-for": true, "x-real-ip": true}
	checked, sessionReads := 0, 0

	walkErr := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			name := d.Name()
			if path == self || name == "testdata" || name == "node_modules" || (strings.HasPrefix(name, ".") && path != root) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		checked++
		ast.Inspect(file, func(n ast.Node) bool {
			switch v := n.(type) {
			case *ast.BasicLit:
				if v.Kind == token.STRING {
					if s, err := strconv.Unquote(v.Value); err == nil && forbidden[strings.ToLower(s)] {
						t.Errorf("%s reads %s; use clientip.FromRequest", fset.Position(v.Pos()), s)
					}
				}
			case *ast.SelectorExpr:
				if v.Sel.Name == "RemoteAddr" {
					t.Errorf("%s reads RemoteAddr; use clientip.FromRequest", fset.Position(v.Pos()))
				}
			}
			return true
		})
		// Rate limits must count IPv6 by /64 (LimitKey); the full address is for the session only.
		for _, decl := range file.Decls {
			fn := ""
			if fd, ok := decl.(*ast.FuncDecl); ok {
				fn = fd.Name.Name
			}
			ast.Inspect(decl, func(n ast.Node) bool {
				sel, ok := n.(*ast.SelectorExpr)
				if !ok || sel.Sel.Name != "FromRequest" {
					return true
				}
				if pkg, ok := sel.X.(*ast.Ident); !ok || pkg.Name != "clientip" {
					return true
				}
				if fn != "clientInfo" {
					t.Errorf("%s uses clientip.FromRequest in %s; rate limits use clientip.LimitKey", fset.Position(sel.Pos()), fn)
				} else {
					sessionReads++
				}
				return true
			})
		}
		return nil
	})
	if walkErr != nil {
		t.Fatalf("walk: %v", walkErr)
	}
	if sessionReads != 1 {
		t.Fatalf("found %d clientip.FromRequest calls in clientInfo, want 1: update this guard", sessionReads)
	}
	// Guards the guard: a walk over nothing would pass without checking anything.
	if checked < 50 {
		t.Fatalf("checked only %d files under %s", checked, root)
	}
}
