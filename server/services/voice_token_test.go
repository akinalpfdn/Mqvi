package services

import (
	"context"
	"slices"
	"testing"

	"github.com/akinalp/mqvi/models"
)

// Check the signed grants after serialization. An omitted permission can
// default to true even when the issuer intended to deny it.
func TestVoiceTokenRoundTrip(t *testing.T) {
	const listen = models.PermViewChannel | models.PermConnectVoice
	svc, _ := newAuthzVoiceService(t, grants{"speaker:vc": listen | models.PermSpeak, "listener:vc": listen})
	ctx := context.Background()
	speaker, err := svc.GenerateToken(ctx, "speaker", "Sam", "", "vc")
	if err != nil {
		t.Fatal(err)
	}
	if err := join(svc, "speaker", "vc"); err != nil {
		t.Fatal(err)
	}
	share, err := svc.GenerateScreenShareToken(ctx, "speaker", "Sam", "", "vc")
	if err != nil {
		t.Fatal(err)
	}
	listener, err := svc.GenerateToken(ctx, "listener", "Lee", "", "vc")
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		identity, token    string
		publish, subscribe bool
		sources            []string
	}{
		{"speaker", speaker.Token, true, true, []string{"microphone", "screen_share", "screen_share_audio"}},
		{"speaker_ss", share.Token, true, false, []string{"screen_share", "screen_share_audio"}},
		{"listener", listener.Token, false, true, nil},
	} {
		t.Run(tc.identity, func(t *testing.T) {
			claims := tokenClaims(t, tc.token)
			if claims.Identity != tc.identity || claims.Metadata != "" {
				t.Fatalf("unexpected identity %q or metadata %q", claims.Identity, claims.Metadata)
			}
			v := claims.Video
			if v == nil || !v.RoomJoin || v.Room != "srv1:vc" || v.Hidden || v.RoomAdmin {
				t.Fatalf("unexpected room grant: %+v", v)
			}
			if v.GetCanPublish() != tc.publish || v.GetCanSubscribe() != tc.subscribe ||
				v.GetCanPublishData() || v.GetCanUpdateOwnMetadata() || !slices.Equal(v.CanPublishSources, tc.sources) {
				t.Fatalf("unexpected participant permissions: %+v", v)
			}
		})
	}
}

func TestVoiceVideoIndependentOfSpeak(t *testing.T) {
	const listen = models.PermConnectVoice | models.PermViewChannel
	svc, _ := newAuthzVoiceService(t, grants{"camera:vc": listen | models.PermVideo, "both:vc": listen | models.PermVideo | models.PermSpeak})
	for user, want := range map[string][]string{"camera": {"camera"}, "both": {"microphone", "screen_share", "screen_share_audio", "camera"}} {
		token, err := svc.GenerateToken(t.Context(), user, user, "", "vc")
		if err != nil {
			t.Fatal(err)
		}
		v := tokenClaims(t, token.Token).Video
		if !v.GetCanPublish() || !slices.Equal(v.CanPublishSources, want) {
			t.Fatalf("%s: %v, want %v", user, v, want)
		}
	}
}
