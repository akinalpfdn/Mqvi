package config

import (
	"testing"
	"time"
)

// A kill switch that silently keeps its default when you typo the value is worse than one that
// refuses to boot. It is 3am, push is storming, you set the delay to 0 to disable the wait — and
// a silent fallback leaves the 3s default running while telling you nothing. You would be
// debugging a switch you believe you already flipped.
func TestGetEnvDuration_RefusesAValueItCannotParse(t *testing.T) {
	t.Setenv("MQVI_TEST_DURATION", "0x")

	if _, err := getEnvDuration("MQVI_TEST_DURATION", 3*time.Second); err == nil {
		t.Fatal("a mistyped duration silently fell back to the default — the operator would think the knob was set")
	}
}

func TestGetEnvDuration_AcceptsZeroBecauseZeroDisablesTheWait(t *testing.T) {
	t.Setenv("MQVI_TEST_DURATION", "0")

	got, err := getEnvDuration("MQVI_TEST_DURATION", 3*time.Second)
	if err != nil {
		t.Fatalf("0 is the documented way to disable the wait: %v", err)
	}
	if got != 0 {
		t.Errorf("got %s, want 0", got)
	}
}

func TestGetEnvDuration_UsesTheDefaultOnlyWhenUnset(t *testing.T) {
	got, err := getEnvDuration("MQVI_TEST_DURATION_UNSET", 3*time.Second)
	if err != nil || got != 3*time.Second {
		t.Errorf("got %s, %v; want 3s, nil", got, err)
	}
}

func TestGetEnvInt_RefusesAValueItCannotParse(t *testing.T) {
	t.Setenv("MQVI_TEST_INT", "sixteen")

	if _, err := getEnvInt("MQVI_TEST_INT", 16); err == nil {
		t.Fatal("a mistyped int silently fell back to the default")
	}
}

// Zero concurrency would mean no pushes at all — that is a typo, not a configuration.
func TestGetEnvInt_RefusesZero(t *testing.T) {
	t.Setenv("MQVI_TEST_INT", "0")

	if _, err := getEnvInt("MQVI_TEST_INT", 16); err == nil {
		t.Fatal("accepted 0, which would silently disable push entirely")
	}
}

func TestParseTrustedProxies(t *testing.T) {
	got, err := parseTrustedProxies(splitCSV(defaultTrustedProxies))
	if err != nil || len(got) != 2 || got[0].String() != "127.0.0.0/8" || got[1].String() != "::1/128" {
		t.Fatalf("default: got %v, %v", got, err)
	}
	got, err = parseTrustedProxies([]string{"10.0.0.7", "172.16.5.0/12", "::ffff:10.0.0.8"})
	if err != nil || len(got) != 3 || got[0].String() != "10.0.0.7/32" || got[1].String() != "172.16.0.0/12" || got[2].String() != "10.0.0.8/32" {
		t.Fatalf("addresses and ranges: got %v, %v", got, err)
	}
	if got, err := parseTrustedProxies(splitCSV("")); err != nil || len(got) != 0 {
		t.Fatalf("empty must trust nothing: got %v, %v", got, err)
	}
}

// A dropped entry would make everyone behind that proxy share one address and one login limit.
func TestParseTrustedProxies_RefusesAnEntryItCannotParse(t *testing.T) {
	for _, bad := range []string{"localhost", "10.0.0.0/33", "10.0.0"} {
		if _, err := parseTrustedProxies([]string{bad}); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestCallGraceDuration(t *testing.T) {
	for _, tt := range []struct {
		name, current, previous string
		want                    time.Duration
		wantErr                 bool
	}{
		{"default", "", "", 20 * time.Second, false},
		{"existing installation", "", "8s", 8 * time.Second, false},
		{"explicit zero overrides previous setting", "0", "8s", 0, false},
		{"reject invalid override", "invalid", "8s", 0, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("MQVI_CALL_GRACE", tt.current)
			t.Setenv("MQVI_P2P_CALL_GRACE", tt.previous)
			got, err := callGraceDuration()
			if got != tt.want || (err != nil) != tt.wantErr {
				t.Fatalf("got %v, %v, want %v, error %t", got, err, tt.want, tt.wantErr)
			}
		})
	}
}
