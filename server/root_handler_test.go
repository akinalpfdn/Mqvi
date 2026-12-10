package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/akinalp/mqvi/pkg/clientip"
)

func TestRootHandler_ShouldResolveTheClientBeforeTheApp(t *testing.T) {
	loopback := []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")}
	var seen string
	h := newRootHandler(loopback, http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		seen = clientip.FromRequest(r)
	}))

	tests := []struct {
		name, remote, want string
	}{
		{"behind the local proxy", "127.0.0.1:5000", "203.0.113.9"},
		{"direct client forging the header", "198.51.100.7:5000", "198.51.100.7"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
			req.RemoteAddr = tc.remote
			req.Header.Set("X-Forwarded-For", "203.0.113.9")
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if seen != tc.want {
				t.Fatalf("app saw %q, want %q", seen, tc.want)
			}
			if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatal("security headers missing")
			}
		})
	}
}

// Without the middleware every user behind Caddy is 127.0.0.1 and shares one set of rate limits,
// while every other test still passes. This pins the server to newRootHandler.
func TestMain_ShouldServeTheRootHandler(t *testing.T) {
	file, err := parser.ParseFile(token.NewFileSet(), "main.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	servers, wired := 0, 0
	ast.Inspect(file, func(n ast.Node) bool {
		lit, ok := n.(*ast.CompositeLit)
		if !ok {
			return true
		}
		sel, ok := lit.Type.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "Server" {
			return true
		}
		if pkg, ok := sel.X.(*ast.Ident); !ok || pkg.Name != "http" {
			return true
		}
		servers++
		for _, elt := range lit.Elts {
			kv, ok := elt.(*ast.KeyValueExpr)
			if !ok {
				continue
			}
			if key, ok := kv.Key.(*ast.Ident); !ok || key.Name != "Handler" {
				continue
			}
			if call, ok := kv.Value.(*ast.CallExpr); ok {
				if fn, ok := call.Fun.(*ast.Ident); ok && fn.Name == "newRootHandler" {
					wired++
				}
			}
		}
		return true
	})
	if servers == 0 {
		t.Fatal("no http.Server literal found in main.go")
	}
	if wired != 1 {
		t.Fatalf("main.go has %d http.Server literals but %d serve newRootHandler; the public server must", servers, wired)
	}
}
