package handlers

import (
	"net/http"
	"strconv"

	"github.com/akinalp/mqvi/pkg"
)

// changesQuery is what a change feed request asks for.
type changesQuery struct {
	after   int64
	limit   int // 0 = the service's maximum
	creates bool
}

// readChangesQuery reads a change feed request; false when it answered 400. A position is required: without one the
// client has nothing to compare with and wants a page.
func readChangesQuery(w http.ResponseWriter, r *http.Request) (changesQuery, bool) {
	values := r.URL.Query()
	after, err := strconv.ParseInt(values.Get("after"), 10, 64)
	if err != nil || after < 0 {
		pkg.ErrorWithMessage(w, http.StatusBadRequest, "after must be a change position")
		return changesQuery{}, false
	}
	query := changesQuery{after: after, creates: values.Get("creates") == "1"}
	if l := values.Get("limit"); l != "" {
		if query.limit, err = strconv.Atoi(l); err != nil || query.limit <= 0 {
			pkg.ErrorWithMessage(w, http.StatusBadRequest, "limit must be a positive number")
			return changesQuery{}, false
		}
	}
	return query, true
}
