package services

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil/dbtest"
	"github.com/akinalp/mqvi/ws"
)

// Two people save different settings of one thing at the same time. Both must stay, and what everyone hears last must
// be what is stored.

// betweenReadAndWrite runs a second save right after the first one read what it is about to change.
type betweenReadAndWrite struct {
	once sync.Once
	then func()
}

func (b *betweenReadAndWrite) fire() {
	if b != nil && b.then != nil {
		b.once.Do(b.then)
	}
}

type hookedServers struct {
	repository.ServerRepository
	hook *betweenReadAndWrite
}

func (r hookedServers) GetByID(ctx context.Context, id string) (*models.Server, error) {
	server, err := r.ServerRepository.GetByID(ctx, id)
	r.hook.fire()
	return server, err
}

type hookedRoles struct {
	repository.RoleRepository
	hook *betweenReadAndWrite
}

func (r hookedRoles) GetByID(ctx context.Context, id string) (*models.Role, error) {
	role, err := r.RoleRepository.GetByID(ctx, id)
	r.hook.fire()
	return role, err
}

type hookedChannels struct {
	repository.ChannelRepository
	hook *betweenReadAndWrite
}

func (r hookedChannels) GetByID(ctx context.Context, id string) (*models.Channel, error) {
	channel, err := r.ChannelRepository.GetByID(ctx, id)
	r.hook.fire()
	return channel, err
}

type hookedSounds struct {
	repository.SoundboardRepository
	hook *betweenReadAndWrite
}

func (r hookedSounds) GetByID(ctx context.Context, id string) (*models.SoundboardSound, error) {
	sound, err := r.SoundboardRepository.GetByID(ctx, id)
	r.hook.fire()
	return sound, err
}

type hookedInstances struct {
	repository.LiveKitRepository
	hook *betweenReadAndWrite
}

func (r hookedInstances) GetByID(ctx context.Context, id string) (*models.LiveKitInstance, error) {
	instance, err := r.LiveKitRepository.GetByID(ctx, id)
	r.hook.fire()
	return instance, err
}

// savesHub hands every announcement to heard.
type savesHub struct {
	toggleHub
	heard func(ws.Event)
}

func (h savesHub) BroadcastToServer(_ string, e ws.Event)    { h.heard(e) }
func (h savesHub) BroadcastToUsers(_ []string, e ws.Event)   { h.heard(e) }
func (h savesHub) SendToSocket(string, string, ws.Event)     {}
func (h savesHub) GetOnlineUserIDsForServer(string) []string { return []string{"owner"} }

type everyone struct{}

func (everyone) FilterUsersWithPermission(_ context.Context, _ string, userIDs []string, _ models.Permission) ([]string, error) {
	return userIDs, nil
}

type savedThing struct {
	// service builds the service and answers with a save of one setting ("first") or another ("second").
	service func(f *dbtest.Fixture, hook *betweenReadAndWrite, hub savesHub) func(which string) error
	stored  string // JSON of the two settings, as the row holds them
	want    string
	event   func(t *testing.T, e ws.Event) string
	silent  bool
}

func jsonOf(t *testing.T, v any) string {
	t.Helper()
	out, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func seedSaves(t *testing.T) *dbtest.Fixture {
	f := dbtest.New(t)
	f.User("owner")
	f.Server(dbtest.ServerSeed{ID: "srv", OwnerID: "owner"})
	f.Channel("ch", "srv")
	f.ExecWithoutForeignKeys(`INSERT INTO categories (id, server_id, name) VALUES ('cat', 'srv', 'Text')`)
	f.ExecWithoutForeignKeys(`INSERT INTO roles (id, server_id, name, color, position, permissions, is_default, is_owner, mentionable)
		VALUES ('top', 'srv', 'Top', '#fff', 90, ?, 0, 0, 1), ('mod', 'srv', 'Mod', '#ffffff', 5, ?, 0, 0, 1)`,
		int64(models.PermAdmin), int64(models.PermManageMessages|models.PermSendMessages))
	f.ExecWithoutForeignKeys(`INSERT INTO user_roles (user_id, role_id, server_id) VALUES ('owner', 'top', 'srv')`)
	f.ExecWithoutForeignKeys(`INSERT INTO soundboard_sounds (id, server_id, name, file_url, file_size, duration_ms, uploaded_by)
		VALUES ('snd', 'srv', 'old', '/a.mp3', 1, 1, 'owner')`)
	f.ExecWithoutForeignKeys(`INSERT INTO livekit_instances (id, url, api_key, api_secret, is_platform_managed, region)
		VALUES ('lk', 'wss://old', 'k', 's', 1, 'old')`)
	return f
}

func savedThings() map[string]savedThing {
	ctx, ptr := context.Background(), dbtest.Ptr[string]
	return map[string]savedThing{
		"server": {
			service: func(f *dbtest.Fixture, hook *betweenReadAndWrite, hub savesHub) func(string) error {
				svc := &serverService{serverRepo: hookedServers{repository.NewSQLiteServerRepo(f.DB), hook}, hub: hub, urlSigner: stubSigner{}}
				return func(which string) error {
					if which == "first" {
						_, err := svc.UpdateServer(ctx, "srv", &models.UpdateServerRequest{Name: ptr("renamed")})
						return err
					}
					_, err := svc.UpdateIcon(ctx, "srv", "/new.png")
					return err
				}
			},
			stored: `SELECT json_array(name, icon_url) FROM servers WHERE id = 'srv'`, want: `["renamed","/new.png"]`,
			event: func(t *testing.T, e ws.Event) string {
				s := e.Data.(*models.Server)
				return jsonOf(t, []any{s.Name, s.IconURL})
			},
		},
		"server and its admin flag": {
			service: func(f *dbtest.Fixture, hook *betweenReadAndWrite, hub savesHub) func(string) error {
				svc := &serverService{serverRepo: hookedServers{repository.NewSQLiteServerRepo(f.DB), hook}, hub: hub, urlSigner: stubSigner{}}
				return func(which string) error {
					if which == "first" {
						_, err := svc.UpdateServer(ctx, "srv", &models.UpdateServerRequest{Name: ptr("renamed")})
						return err
					}
					_, err := svc.SetDiscoveryFlag(ctx, "srv", "verified", true)
					return err
				}
			},
			stored: `SELECT json_array(name, verified) FROM servers WHERE id = 'srv'`, want: `["renamed",1]`,
			event: func(t *testing.T, e ws.Event) string {
				s := e.Data.(*models.Server)
				verified := 0
				if s.Verified {
					verified = 1
				}
				return jsonOf(t, []any{s.Name, verified})
			},
		},
		"role": {
			service: func(f *dbtest.Fixture, hook *betweenReadAndWrite, hub savesHub) func(string) error {
				svc := NewRoleService(hookedRoles{repository.NewSQLiteRoleRepo(f.DB), hook}, nil, hub)
				return func(which string) error {
					req := &models.UpdateRoleRequest{Name: ptr("renamed")}
					if which == "second" {
						less := models.PermSendMessages
						req = &models.UpdateRoleRequest{Permissions: &less}
					}
					_, err := svc.Update(ctx, "srv", "owner", "mod", req)
					return err
				}
			},
			stored: `SELECT json_array(name, permissions) FROM roles WHERE id = 'mod'`, want: jsonOfPair("renamed", models.PermSendMessages),
			event: func(t *testing.T, e ws.Event) string {
				r := e.Data.(*models.Role)
				return jsonOf(t, []any{r.Name, r.Permissions})
			},
		},
		"channel": {
			service: func(f *dbtest.Fixture, hook *betweenReadAndWrite, hub savesHub) func(string) error {
				svc := NewChannelService(hookedChannels{repository.NewSQLiteChannelRepo(f.DB), hook}, repository.NewSQLiteCategoryRepo(f.DB),
					hub, nil, nil, nil, nil, hub, everyone{})
				return func(which string) error {
					req := &models.UpdateChannelRequest{Name: ptr("renamed")}
					if which == "second" {
						req = &models.UpdateChannelRequest{CategoryID: ptr("cat")}
					}
					_, err := svc.Update(ctx, "srv", "ch", req)
					return err
				}
			},
			stored: `SELECT json_array(name, category_id) FROM channels WHERE id = 'ch'`, want: `["renamed","cat"]`,
			event: func(t *testing.T, e ws.Event) string {
				c := e.Data.(*models.Channel)
				return jsonOf(t, []any{c.Name, c.CategoryID})
			},
		},
		"sound": {
			service: func(f *dbtest.Fixture, hook *betweenReadAndWrite, hub savesHub) func(string) error {
				svc := &soundboardService{repo: hookedSounds{repository.NewSQLiteSoundboardRepo(f.DB), hook}, hub: hub, urlSigner: stubSigner{}}
				return func(which string) error {
					req := &models.UpdateSoundboardSoundRequest{Name: ptr("renamed")}
					if which == "second" {
						req = &models.UpdateSoundboardSoundRequest{Emoji: ptr("x")}
					}
					_, err := svc.Update(ctx, "srv", "snd", req)
					return err
				}
			},
			stored: `SELECT json_array(name, emoji) FROM soundboard_sounds WHERE id = 'snd'`, want: `["renamed","x"]`,
			event: func(t *testing.T, e ws.Event) string {
				s := e.Data.(*models.SoundboardSound)
				return jsonOf(t, []any{s.Name, s.Emoji})
			},
		},
		"livekit instance": {
			service: func(f *dbtest.Fixture, hook *betweenReadAndWrite, _ savesHub) func(string) error {
				svc := &livekitAdminService{livekitRepo: hookedInstances{repository.NewSQLiteLiveKitRepo(f.DB), hook}}
				return func(which string) error {
					req := &models.UpdateLiveKitInstanceRequest{URL: ptr("wss://new")}
					if which == "second" {
						req = &models.UpdateLiveKitInstanceRequest{Region: ptr(models.RegionUSEast)}
					}
					_, err := svc.UpdateInstance(ctx, "lk", req)
					return err
				}
			},
			stored: `SELECT json_array(url, region) FROM livekit_instances WHERE id = 'lk'`, want: jsonOfPair("wss://new", models.RegionUSEast),
			silent: true,
		},
	}
}

func jsonOfPair(a, b any) string {
	out, _ := json.Marshal([]any{a, b})
	return string(out)
}

func readStored(t *testing.T, f *dbtest.Fixture, query string) string {
	t.Helper()
	var got string
	if err := f.DB.QueryRow(query).Scan(&got); err != nil {
		t.Fatal(err)
	}
	return got
}

func TestSave_ShouldKeepWhatAnotherSaveChangedMeanwhile(t *testing.T) {
	for name, thing := range savedThings() {
		t.Run(name, func(t *testing.T) {
			f := seedSaves(t)
			hub := savesHub{heard: func(ws.Event) {}}
			second := &betweenReadAndWrite{then: func() {
				if err := thing.service(f, nil, hub)("second"); err != nil {
					t.Errorf("second save: %v", err)
				}
			}}

			if err := thing.service(f, second, hub)("first"); err != nil {
				t.Fatal(err)
			}
			second.fire() // a save that reads nothing first leaves no gap to run in

			if got := readStored(t, f, thing.stored); got != thing.want {
				t.Fatalf("stored %s, want %s", got, thing.want)
			}
		})
	}
}

func TestSave_ShouldLeaveEveryoneWithWhatWasStoredLast(t *testing.T) {
	for name, thing := range savedThings() {
		if thing.silent {
			continue
		}
		t.Run(name, func(t *testing.T) {
			f := seedSaves(t)
			var mu sync.Mutex
			var first atomic.Bool
			first.Store(true)
			var last string
			announcing, overtaken := make(chan struct{}), make(chan struct{})
			hub := savesHub{heard: func(e ws.Event) {
				if first.CompareAndSwap(true, false) {
					close(announcing)
					// Long enough for the second save to overtake this one if nothing holds it back.
					select {
					case <-overtaken:
					case <-time.After(300 * time.Millisecond):
					}
				}
				mu.Lock()
				defer mu.Unlock()
				last = thing.event(t, e)
			}}
			saves := thing.service(f, nil, hub)

			done := make(chan error, 1)
			go func() { done <- saves("first") }()
			<-announcing
			if err := saves("second"); err != nil {
				t.Fatal(err)
			}
			close(overtaken)
			if err := <-done; err != nil {
				t.Fatal(err)
			}

			if last != thing.want {
				t.Fatalf("everyone was left with %s, want %s", last, thing.want)
			}
		})
	}
}

func TestSave_ShouldClearWhatIsSentEmptyAndLeaveTheRest(t *testing.T) {
	ctx, f := context.Background(), seedSaves(t)
	f.ExecWithoutForeignKeys(`UPDATE servers SET name = 'kept', description = 'd', category = 'gaming', icon_url = '/i.png', afk_timeout_minutes = 15 WHERE id = 'srv'`)
	f.ExecWithoutForeignKeys(`UPDATE channels SET name = 'kept', topic = 't', category_id = 'cat' WHERE id = 'ch'`)
	servers := &serverService{serverRepo: repository.NewSQLiteServerRepo(f.DB), hub: savesHub{heard: func(ws.Event) {}}, urlSigner: stubSigner{}}
	hub := savesHub{heard: func(ws.Event) {}}
	channels := NewChannelService(repository.NewSQLiteChannelRepo(f.DB), repository.NewSQLiteCategoryRepo(f.DB), hub, nil, nil, nil, nil, hub, everyone{})
	empty := ""

	if _, err := servers.UpdateServer(ctx, "srv", &models.UpdateServerRequest{Description: &empty, Category: &empty}); err != nil {
		t.Fatal(err)
	}
	if _, err := channels.Update(ctx, "srv", "ch", &models.UpdateChannelRequest{CategoryID: &empty}); err != nil {
		t.Fatal(err)
	}

	if got, want := readStored(t, f, `SELECT json_array(name, description, category, icon_url, afk_timeout_minutes) FROM servers WHERE id = 'srv'`),
		`["kept",null,null,"/i.png",15]`; got != want {
		t.Fatalf("server %s, want %s", got, want)
	}
	if got, want := readStored(t, f, `SELECT json_array(name, topic, category_id) FROM channels WHERE id = 'ch'`), `["kept","t",null]`; got != want {
		t.Fatalf("channel %s, want %s", got, want)
	}
}

type listedRoles struct {
	repository.RoleRepository
	listed *meanwhile
}

func (r listedRoles) GetAllByServer(ctx context.Context, serverID string) ([]models.Role, error) {
	roles, err := r.RoleRepository.GetAllByServer(ctx, serverID)
	r.listed.run()
	return roles, err
}

// A reorder tells everyone the whole list, which replaces what they hold.
func TestReorderRoles_ShouldNotBringBackARoleDeletedMeanwhile(t *testing.T) {
	ctx, f := context.Background(), seedSaves(t)
	f.ExecWithoutForeignKeys(`INSERT INTO roles (id, server_id, name, color, position, permissions, is_default, is_owner, mentionable)
		VALUES ('gone', 'srv', 'Gone', '#fff', 6, 0, 0, 0, 1)`)
	var mu sync.Mutex
	var ops []string
	hub := savesHub{heard: func(e ws.Event) {
		mu.Lock()
		defer mu.Unlock()
		ops = append(ops, e.Op)
	}}
	var svc RoleService
	deletion := &meanwhile{done: make(chan struct{}), do: func() {
		if err := svc.Delete(ctx, "srv", "owner", "gone"); err != nil {
			t.Errorf("delete: %v", err)
		}
	}}
	svc = NewRoleService(listedRoles{repository.NewSQLiteRoleRepo(f.DB), deletion}, nil, hub)

	if _, err := svc.ReorderRoles(ctx, "srv", "owner", []models.PositionUpdate{{ID: "mod", Position: 7}}); err != nil {
		t.Fatal(err)
	}
	<-deletion.done

	if ops[len(ops)-1] != ws.OpRoleDelete {
		t.Fatalf("heard %v: the list with the deleted role came last", ops)
	}
}
