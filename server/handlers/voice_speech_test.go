package handlers

import (
	"net/http/httptest"
	"strings"
	"testing"
)

type speechRecorder struct{ hits int }

func (s *speechRecorder) NativeSpeech(user, key string) {
	if user == "u" && len(key) == 64 {
		s.hits++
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
