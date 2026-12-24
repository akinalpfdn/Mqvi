package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestReadChangesQuery(t *testing.T) {
	tests := []struct {
		query string
		want  changesQuery
		ok    bool
	}{
		{"after=5", changesQuery{after: 5}, true},
		{"after=0&limit=20&creates=1", changesQuery{limit: 20, creates: true}, true},
		{"after=5&creates=0", changesQuery{after: 5}, true},
		{"", changesQuery{}, false},
		{"after=", changesQuery{}, false},
		{"after=x", changesQuery{}, false},
		{"after=-1", changesQuery{}, false},
		{"after=5&limit=0", changesQuery{}, false},
		{"after=5&limit=x", changesQuery{}, false},
	}
	for _, tt := range tests {
		t.Run(tt.query, func(t *testing.T) {
			w := httptest.NewRecorder()

			got, ok := readChangesQuery(w, httptest.NewRequest(http.MethodGet, "/api/dms/d/changes?"+tt.query, nil))

			if got != tt.want || ok != tt.ok || (!ok && w.Code != http.StatusBadRequest) {
				t.Fatalf("got %+v, %v (status %d); want %+v, %v", got, ok, w.Code, tt.want, tt.ok)
			}
		})
	}
}
