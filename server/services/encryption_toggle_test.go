package services

import (
	"context"
	"errors"
	"testing"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

type toggleHub interface {
	ws.BroadcastAndManage
	ws.BroadcastAndRegisterPeers
}

type recordingToggleHub struct {
	toggleHub
	events int
}

func (h *recordingToggleHub) BroadcastToUser(string, ws.Event)    { h.events++ }
func (h *recordingToggleHub) BroadcastToUsers([]string, ws.Event) { h.events++ }
func (h *recordingToggleHub) BroadcastToServer(string, ws.Event)  { h.events++ }

func assertEncryptionDisabled(t *testing.T, err error) {
	t.Helper()
	if !errors.Is(err, pkg.ErrBadRequest) {
		t.Fatalf("want ErrBadRequest, got %v", err)
	}
	if got := pkg.CodeOf(err); got != pkg.CodeEncryptionDisabled {
		t.Errorf("code = %q, want %q", got, pkg.CodeEncryptionDisabled)
	}
}

func storedFlag(t *testing.T, f *dbtest.Fixture, query, id string) bool {
	t.Helper()
	var on bool
	if err := f.DB.QueryRow(query, id).Scan(&on); err != nil {
		t.Fatalf("read flag: %v", err)
	}
	return on
}

func TestToggleE2EE(t *testing.T) {
	const flag = `SELECT e2ee_enabled FROM dm_channels WHERE id = ?`
	setup := func(t *testing.T) (*dbtest.Fixture, *dmService, *recordingToggleHub) {
		f := dbtest.New(t)
		f.User("alice")
		f.User("bob")
		f.User("mallory")
		f.DMChannel("dm", "alice", "bob")
		hub := &recordingToggleHub{}
		return f, &dmService{dmRepo: repository.NewSQLiteDMRepo(f.DB), hub: hub}, hub
	}

	t.Run("should refuse switching encryption on", func(t *testing.T) {
		f, svc, hub := setup(t)

		_, err := svc.ToggleE2EE(context.Background(), "alice", "dm", true)

		assertEncryptionDisabled(t, err)
		if storedFlag(t, f, flag, "dm") {
			t.Error("the refused toggle was stored")
		}
		if hub.events != 0 {
			t.Errorf("the refused toggle was announced %d times", hub.events)
		}
	})

	t.Run("should still switch encryption off", func(t *testing.T) {
		f, svc, hub := setup(t)
		if _, err := f.DB.Exec(`UPDATE dm_channels SET e2ee_enabled = 1 WHERE id = 'dm'`); err != nil {
			t.Fatal(err)
		}

		channel, err := svc.ToggleE2EE(context.Background(), "alice", "dm", false)

		if err != nil {
			t.Fatalf("switch off: %v", err)
		}
		if channel.E2EEEnabled || storedFlag(t, f, flag, "dm") {
			t.Error("encryption is still on")
		}
		if hub.events == 0 {
			t.Error("the other side was not told")
		}
	})

	t.Run("should answer an outsider with the membership refusal", func(t *testing.T) {
		_, svc, _ := setup(t)

		_, err := svc.ToggleE2EE(context.Background(), "mallory", "dm", true)

		if err == nil || pkg.CodeOf(err) == pkg.CodeEncryptionDisabled {
			t.Errorf("want the membership refusal, got %v", err)
		}
	})
}

func TestUpdateServer_Encryption(t *testing.T) {
	const flag = `SELECT e2ee_enabled FROM servers WHERE id = ?`
	setup := func(t *testing.T, on bool) (*dbtest.Fixture, *serverService, *recordingToggleHub) {
		f := dbtest.New(t)
		f.Server(dbtest.ServerSeed{ID: "s", Name: "Before", E2EEEnabled: on})
		hub := &recordingToggleHub{}
		return f, &serverService{serverRepo: repository.NewSQLiteServerRepo(f.DB), hub: hub, urlSigner: stubSigner{}}, hub
	}
	name := func(t *testing.T, f *dbtest.Fixture) string {
		t.Helper()
		var n string
		if err := f.DB.QueryRow(`SELECT name FROM servers WHERE id = 's'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	t.Run("should refuse switching encryption on and write none of the request", func(t *testing.T) {
		f, svc, hub := setup(t, false)

		_, err := svc.UpdateServer(context.Background(), "s", &models.UpdateServerRequest{
			Name: dbtest.Ptr("After"), E2EEEnabled: dbtest.Ptr(true),
		})

		assertEncryptionDisabled(t, err)
		if storedFlag(t, f, flag, "s") {
			t.Error("the refused switch was stored")
		}
		if got := name(t, f); got != "Before" {
			t.Errorf("name = %q: half of a refused request was written", got)
		}
		if hub.events != 0 {
			t.Errorf("the refused update was announced %d times", hub.events)
		}
	})

	t.Run("should still switch encryption off", func(t *testing.T) {
		f, svc, _ := setup(t, true)

		if _, err := svc.UpdateServer(context.Background(), "s", &models.UpdateServerRequest{E2EEEnabled: dbtest.Ptr(false)}); err != nil {
			t.Fatalf("switch off: %v", err)
		}
		if storedFlag(t, f, flag, "s") {
			t.Error("encryption is still on")
		}
	})

	t.Run("should leave an update that does not mention encryption alone", func(t *testing.T) {
		f, svc, _ := setup(t, false)

		if _, err := svc.UpdateServer(context.Background(), "s", &models.UpdateServerRequest{Name: dbtest.Ptr("After")}); err != nil {
			t.Fatalf("rename: %v", err)
		}
		if got := name(t, f); got != "After" {
			t.Errorf("name = %q, want After", got)
		}
	})
}
