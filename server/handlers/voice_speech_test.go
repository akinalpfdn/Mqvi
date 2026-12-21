package handlers

import (
	"net/http/httptest"
	"strings"
	"testing"
)

type speechRecorder struct {
	hits   int
	active bool
}

func (s *speechRecorder) NativeSpeech(user, key string, micActive bool) {
	if user == "u" && len(key) == 64 {
		s.hits++
		s.active = micActive
	}
}

func TestNativeSpeechBoundedBody(t *testing.T) {
	s := new(speechRecorder)
	for _, key := range []string{"", strings.Repeat("x", 600), strings.Repeat("y", 64)} {
		w := httptest.NewRecorder()
		NewNativeSpeechHandler(s, nil).Report(w, httptest.NewRequest("POST", "/api/voice/activity", strings.NewReader(`{"user_id":"u","key":"`+key+`"}`)))
		if w.Code != 204 || w.Body.Len() != 0 {
			t.Fatal("response reveals activity")
		}
	}
	if s.hits != 1 {
		t.Fatal(s.hits)
	}
}

func TestNativeSpeechPublicationObservation(t *testing.T) {
	for _, tc := range []struct {
		field  string
		active bool
	}{
		{"", false}, {",\"mic_active\":false", false}, {",\"mic_active\":true", true},
	} {
		s := new(speechRecorder)
		body := `{"user_id":"u","key":"` + strings.Repeat("a", 64) + `"` + tc.field + "}"
		NewNativeSpeechHandler(s, nil).Report(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/voice/activity", strings.NewReader(body)))
		if s.hits != 1 || s.active != tc.active {
			t.Errorf("publication %q, got %+v", tc.field, s)
		}
	}
}
