package services

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/testutil"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

func profileService(users repository.UserRepository, hub *testutil.MockEventPublisher) MemberService {
	return NewMemberService(users, &testutil.MockRoleRepo{}, rosterBanRepo{}, memberlessServers{}, hub, nil, nil, nil, rosterSigner{})
}

// readThen runs once, right after the first read of the user a save makes.
type readThen struct {
	repository.UserRepository
	once sync.Once
	then func()
}

func (r *readThen) GetByID(ctx context.Context, id string) (*models.User, error) {
	user, err := r.UserRepository.GetByID(ctx, id)
	r.once.Do(r.then)
	return user, err
}

func TestUpdateProfile_ShouldKeepWhatAnotherSaveChangedMeanwhile(t *testing.T) {
	ctx, f := context.Background(), dbtest.New(t)
	id := f.User("u1")
	users := repository.NewSQLiteUserRepo(f.DB)
	avatar, name := "/api/files/avatars/"+id+"/new.png", "renamed"
	other := profileService(users, &testutil.MockEventPublisher{})
	svc := profileService(&readThen{UserRepository: users, then: func() {
		if _, err := other.UpdateProfile(ctx, id, &models.UpdateProfileRequest{AvatarURL: &avatar}); err != nil {
			t.Errorf("save the avatar: %v", err)
		}
	}}, &testutil.MockEventPublisher{})

	answer, err := svc.UpdateProfile(ctx, id, &models.UpdateProfileRequest{Username: &name})
	if err != nil {
		t.Fatalf("save the name: %v", err)
	}

	stored, err := users.GetByID(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Username != name || stored.AvatarURL == nil || *stored.AvatarURL != avatar {
		t.Fatalf("stored name %q and avatar %v, want both saves", stored.Username, stored.AvatarURL)
	}
	if answer.AvatarURL == nil || *answer.AvatarURL != *(rosterSigner{}).SignURLPtr(&avatar) {
		t.Fatalf("answered %+v, want the stored avatar", answer)
	}
}

// Typing shows the hub's cached name until the user reconnects: the last save must also be the last one it hears.
func TestUpdateProfile_ShouldLeaveTheHubWithTheNameThatWasStoredLast(t *testing.T) {
	ctx, f := context.Background(), dbtest.New(t)
	id := f.User("u1")
	users := repository.NewSQLiteUserRepo(f.DB)
	first, second := "First", "Second"
	saving, saved := make(chan struct{}), make(chan struct{})
	var mu sync.Mutex
	var cached string
	hub := &testutil.MockEventPublisher{SetUserInfoFn: func(_, _, display, _ string) {
		if display == first {
			close(saving)
			// Long enough for the second save to overtake this one if nothing holds it back.
			select {
			case <-saved:
			case <-time.After(300 * time.Millisecond):
			}
		}
		mu.Lock()
		defer mu.Unlock()
		cached = display
	}}
	svc := profileService(users, hub)

	done := make(chan error, 1)
	go func() {
		_, err := svc.UpdateProfile(ctx, id, &models.UpdateProfileRequest{DisplayName: &first})
		done <- err
	}()
	<-saving
	if _, err := svc.UpdateProfile(ctx, id, &models.UpdateProfileRequest{DisplayName: &second}); err != nil {
		t.Fatal(err)
	}
	close(saved)
	if err := <-done; err != nil {
		t.Fatal(err)
	}

	if cached != second {
		t.Fatalf("the hub was left with %q, want %q", cached, second)
	}
}

func TestUpdateProfile_ShouldChangeOnlyWhatWasSentAndClearWhatWasSentEmpty(t *testing.T) {
	ctx, f := context.Background(), dbtest.New(t)
	id := f.User("u1")
	users := repository.NewSQLiteUserRepo(f.DB)
	svc := profileService(users, &testutil.MockEventPublisher{})
	name, display, avatar := "somebody", "Some Body", "/api/files/avatars/"+id+"/a.png"
	status, language, privacy, empty, receipts, suggested := "busy", "tr", "friends_only", "", false, false
	save := func(req models.UpdateProfileRequest) *models.User {
		t.Helper()
		if _, err := svc.UpdateProfile(ctx, id, &req); err != nil {
			t.Fatal(err)
		}
		user, err := users.GetByID(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return user
	}

	save(models.UpdateProfileRequest{Username: &name, DisplayName: &display, AvatarURL: &avatar, CustomStatus: &status, Language: &language, DMPrivacy: &privacy, ReadReceipts: &receipts, CanBeSuggested: &suggested})
	user := save(models.UpdateProfileRequest{})
	if user.Username != name || *user.DisplayName != display || *user.AvatarURL != avatar || *user.CustomStatus != status ||
		user.Language != language || user.DMPrivacy != privacy || user.ReadReceipts || user.CanBeSuggested {
		t.Fatalf("an empty save changed the profile: %+v", user)
	}
	user = save(models.UpdateProfileRequest{DisplayName: &empty, AvatarURL: &empty, CustomStatus: &empty})
	if user.DisplayName != nil || user.AvatarURL != nil || user.CustomStatus != nil || user.Username != name || user.Language != language {
		t.Fatalf("clearing left %+v", user)
	}
}

// The name can be taken between the check and the write; the index decides then.
func TestUpdateProfile_ShouldSayTheNameIsTakenWhenSomeoneTookItMeanwhile(t *testing.T) {
	ctx, f := context.Background(), dbtest.New(t)
	id, other := f.User("u1"), f.User("u2")
	users := repository.NewSQLiteUserRepo(f.DB)
	name := "wanted"
	svc := profileService(&takenAfterCheck{UserRepository: users, take: func() {
		if _, err := f.DB.Exec(`UPDATE users SET username = 'Wanted' WHERE id = ?`, other); err != nil {
			t.Error(err)
		}
	}}, &testutil.MockEventPublisher{})

	if _, err := svc.UpdateProfile(ctx, id, &models.UpdateProfileRequest{Username: &name}); !errors.Is(err, pkg.ErrAlreadyExists) {
		t.Fatalf("got %v, want ErrAlreadyExists", err)
	}
}

type takenAfterCheck struct {
	repository.UserRepository
	take func()
}

func (r *takenAfterCheck) IsUsernamePlatformBanned(ctx context.Context, name string) (bool, error) {
	banned, err := r.UserRepository.IsUsernamePlatformBanned(ctx, name)
	r.take()
	return banned, err
}

// A deletion wipes the name and avatar; a save that was already under way must not write them back.
func TestUpdateProfile_ShouldNotWriteToAnAccountDeletedMeanwhile(t *testing.T) {
	ctx, f := context.Background(), dbtest.New(t)
	id := f.User("u1")
	users := repository.NewSQLiteUserRepo(f.DB)
	name := "renamed"
	svc := profileService(&readThen{UserRepository: users, then: func() {
		if err := users.SoftDelete(ctx, id, false); err != nil {
			t.Error(err)
		}
	}}, &testutil.MockEventPublisher{})

	if _, err := svc.UpdateProfile(ctx, id, &models.UpdateProfileRequest{Username: &name}); !errors.Is(err, pkg.ErrNotFound) {
		t.Fatalf("got %v, want ErrNotFound", err)
	}
	if stored, err := users.GetByID(ctx, id); err != nil || stored.Username == name {
		t.Fatalf("a deleted account was renamed (%v)", err)
	}
}
