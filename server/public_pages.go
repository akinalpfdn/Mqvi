package main

import (
	"bytes"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/text/language"
)

// publicRoutes are the pages a search engine may list, by the page the client build wrote for them
// (client/src/seo/publicPages.ts). They answer with their own title, description and words; every
// other route is the app's empty shell.
var publicRoutes = map[string]string{
	"/":         "home",
	"/tr":       "home",
	"/login":    "home",
	"/register": "home",
	"/privacy":  "privacy",
	"/terms":    "terms",
}

// The first one answers a reader who names no language, as crawlers do.
var pageLanguages = []language.Tag{language.English, language.Turkish}

type publicPages struct {
	pages   map[string][]byte
	matcher language.Matcher
}

// loadPublicPages reads the pages of a client build. A build without them serves the shell everywhere.
func loadPublicPages(frontend fs.FS) publicPages {
	p := publicPages{pages: map[string][]byte{}, matcher: language.NewMatcher(pageLanguages)}
	for _, page := range publicRoutes {
		for _, tag := range pageLanguages {
			name := page + "." + tag.String()
			raw, err := fs.ReadFile(frontend, "pages/"+name+".html")
			if err != nil {
				log.Printf("[main] no public page %s in the frontend: %v", name, err)
				continue
			}
			p.pages[name] = webPaths(raw)
		}
	}
	return p
}

// webPaths makes the build's relative asset paths absolute: Vite writes "./" for Electron's file://.
func webPaths(html []byte) []byte {
	return bytes.ReplaceAll(html, []byte(`"./`), []byte(`"/`))
}

// serve answers a public route in the reader's language and reports whether it did.
func (p publicPages) serve(w http.ResponseWriter, r *http.Request) bool {
	page, ok := publicRoutes[r.URL.Path]
	if !ok {
		return redirectToPublicRoute(w, r)
	}
	lang := language.Turkish
	if r.URL.Path != "/tr" {
		_, index := language.MatchStrings(p.matcher, r.Header.Get("Accept-Language"))
		lang = pageLanguages[index]
		w.Header().Add("Vary", "Accept-Language")
	}
	body, ok := p.pages[page+"."+lang.String()]
	if !ok {
		return false
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write(body)
	return true
}

// redirectToPublicRoute sends an address with a slash too many to the page itself.
func redirectToPublicRoute(w http.ResponseWriter, r *http.Request) bool {
	path := strings.TrimSuffix(r.URL.Path, "/")
	// "//" would become the start page's own "/".
	if _, ok := publicRoutes[path]; !ok || path == "/" {
		return false
	}
	target := url.URL{Path: path, RawQuery: r.URL.RawQuery}
	http.Redirect(w, r, target.String(), http.StatusMovedPermanently)
	return true
}

// keepOutOfSearch marks an answer that is no page of its own: the app's screens and invites.
func keepOutOfSearch(w http.ResponseWriter) {
	w.Header().Set("X-Robots-Tag", "noindex")
}
