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
		{"speaker", speaker.Token, true, true, nil},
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
