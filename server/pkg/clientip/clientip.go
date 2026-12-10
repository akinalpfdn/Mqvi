// Package clientip decides which address a request came from.
//
// Forwarding headers (X-Forwarded-For, X-Real-IP) are written by whoever sends the request, so
// they are read only when the connection itself comes from a proxy the operator listed as trusted.
// Everything else is identified by the address it connected from. Every per-IP rate limit
// (LimitKey) and the IP stored on a session (FromRequest) depend on this; nothing else in the
// server reads those headers.
package clientip

import (
	"context"
	"log"
	"net/http"
	"net/netip"
	"strings"
	"sync/atomic"
)

type contextKey struct{}

// Resolver picks the client address using a fixed list of trusted proxy networks.
type Resolver struct {
	trusted []netip.Prefix
	logf    func(format string, args ...any)
	warned  atomic.Bool
}

func NewResolver(trusted []netip.Prefix) *Resolver {
	return &Resolver{trusted: trusted, logf: log.Printf}
}

// Middleware resolves the address once per request; handlers read it with FromRequest.
func (res *Resolver) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := context.WithValue(r.Context(), contextKey{}, res.Resolve(r))
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// FromRequest returns the address Middleware resolved. Without the middleware it falls back to the
// connecting address, never to a header.
func FromRequest(r *http.Request) string {
	if ip, ok := r.Context().Value(contextKey{}).(string); ok {
		return ip
	}
	if peer, ok := peerAddr(r.RemoteAddr); ok {
		return peer.String()
	}
	return r.RemoteAddr
}

// LimitKey is what per-IP rate limits count against. An IPv6 client is counted by its /64, the
// block one subscriber or rented server gets, so rotating addresses inside it buys nothing. Sessions
// and logs keep the full address from FromRequest.
func LimitKey(r *http.Request) string {
	return limitKey(FromRequest(r))
}

func limitKey(ip string) string {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}
	a = a.Unmap()
	if !a.Is6() {
		return a.String()
	}
	p, err := a.WithZone("").Prefix(64)
	if err != nil {
		return ip
	}
	return p.String()
}

// Resolve walks X-Forwarded-For from the right: each trusted proxy appends the address it received
// the request from, so the first untrusted entry is the client. Entries to its left were written by
// the client and are ignored.
func (res *Resolver) Resolve(r *http.Request) string {
	peer, ok := peerAddr(r.RemoteAddr)
	if !ok {
		return r.RemoteAddr
	}
	if !res.isTrusted(peer) {
		res.warnIgnoredHeaders(r, peer)
		return peer.String()
	}

	hops := forwardedHops(r.Header.Values("X-Forwarded-For"))
	for i := len(hops) - 1; i >= 0; i-- {
		hop, ok := parseHop(hops[i])
		if !ok {
			// A trusted proxy wrote something unreadable; nothing left of it can be trusted.
			return peer.String()
		}
		if !res.isTrusted(hop) {
			return hop.String()
		}
		if i == 0 {
			// Every hop is a trusted proxy: the request started inside the trusted network.
			return hop.String()
		}
	}

	// No X-Forwarded-For: a proxy such as nginx may send only X-Real-IP.
	if real, ok := parseHop(r.Header.Get("X-Real-IP")); ok {
		return real.String()
	}
	return peer.String()
}

// warnIgnoredHeaders logs once per process. A reverse proxy left out of MQVI_TRUSTED_PROXIES makes
// every user share its address and rate limits, and nothing else would say why.
func (res *Resolver) warnIgnoredHeaders(r *http.Request, peer netip.Addr) {
	if r.Header.Get("X-Forwarded-For") == "" && r.Header.Get("X-Real-IP") == "" {
		return
	}
	if res.warned.CompareAndSwap(false, true) {
		res.logf("[clientip] %s sent forwarding headers but is not in MQVI_TRUSTED_PROXIES, so they were ignored; if your reverse proxy connects from %s, add it there (logged once)", peer, peer)
	}
}

func (res *Resolver) isTrusted(addr netip.Addr) bool {
	for _, p := range res.trusted {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

func peerAddr(remote string) (netip.Addr, bool) {
	if ap, err := netip.ParseAddrPort(remote); err == nil {
		return ap.Addr().Unmap(), true
	}
	if a, err := netip.ParseAddr(remote); err == nil {
		return a.Unmap(), true
	}
	return netip.Addr{}, false
}

// forwardedHops joins repeated X-Forwarded-For lines in order, as RFC 7230 §3.2.2 allows.
func forwardedHops(lines []string) []string {
	var hops []string
	for _, line := range lines {
		for _, h := range strings.Split(line, ",") {
			hops = append(hops, strings.TrimSpace(h))
		}
	}
	return hops
}

// parseHop accepts a bare address or one with a port ("1.2.3.4:5678", "[::1]:80"), which some
// proxies write.
func parseHop(s string) (netip.Addr, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return netip.Addr{}, false
	}
	if a, err := netip.ParseAddr(s); err == nil {
		return a.Unmap(), true
	}
	if ap, err := netip.ParseAddrPort(s); err == nil {
		return ap.Addr().Unmap(), true
	}
	return netip.Addr{}, false
}
