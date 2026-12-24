package repository

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/testutil/dbtest"
)

// logSubject drives the same changes through either conversation kind.
type logSubject struct {
	conversation, other string
	create              func(ctx context.Context, conversation string) (string, models.ChangePosition, error)
	createdAt           func(ctx context.Context, conversation, id string) (models.ChangePosition, error)
	edit                func(ctx context.Context, id string) (models.ChangePosition, error)
	delete              func(ctx context.Context, id string) (models.ChangePosition, error)
	react               func(ctx context.Context, id string) (models.ChangePosition, error)
	pin                 func(ctx context.Context, id string) (models.ChangePosition, error)
	unpin               func(ctx context.Context, id string) (models.ChangePosition, error)
	since               func(ctx context.Context, conversation string, after int64, limit int, creates bool) (feedAnswer, error)
}

// feedAnswer is a feed's answer without the conversation kind: ids where the feed carries messages.
type feedAnswer struct {
	created, edited, deleted []string
	pins                     *bool
	seq                      int64
	hasMore, complete        bool
}

func ids[M any](messages []M, id func(M) string) []string {
	out := []string{}
	for _, m := range messages {
		out = append(out, id(m))
	}
	return out
}

func logSubjects(t *testing.T, f *dbtest.Fixture) map[string]logSubject {
	t.Helper()
	messages, dms := NewSQLiteMessageRepo(f.DB), NewSQLiteDMRepo(f.DB)
	reactions, pins := NewSQLiteReactionRepo(f.DB), NewSQLitePinRepo(f.DB)
	alice, bob := f.User(""), f.User("")
	channel, otherChannel := f.Channel("", ""), f.Channel("", "")
	dm, otherDM := f.DMChannel("", alice, bob), f.DMChannel("", alice, f.User(""))
	return map[string]logSubject{
		"channel": {
			conversation: channel, other: otherChannel,
			create: func(ctx context.Context, conversation string) (string, models.ChangePosition, error) {
				m := &models.Message{ChannelID: conversation, UserID: alice, Content: dbtest.Ptr("x")}
				err := messages.Create(ctx, m)
				return m.ID, m.ChangePosition, err
			},
			createdAt: messages.CreatePosition,
			edit: func(ctx context.Context, id string) (models.ChangePosition, error) {
				m := &models.Message{ID: id, Content: dbtest.Ptr("edited")}
				err := messages.Update(ctx, m)
				return m.ChangePosition, err
			},
			delete: func(ctx context.Context, id string) (models.ChangePosition, error) {
				m := &models.Message{ID: id, ChannelID: channel}
				err := messages.Delete(ctx, m)
				return m.ChangePosition, err
			},
			react: func(ctx context.Context, id string) (models.ChangePosition, error) {
				change, err := reactions.Toggle(ctx, id, bob, "👍")
				if err != nil {
					return models.ChangePosition{}, err
				}
				return change.ChangePosition, nil
			},
			pin: func(ctx context.Context, id string) (models.ChangePosition, error) {
				p := &models.PinnedMessage{MessageID: id, ChannelID: channel, PinnedBy: alice}
				_, err := pins.Pin(ctx, p)
				return p.ChangePosition, err
			},
			unpin: pins.Unpin,
			since: func(ctx context.Context, conversation string, after int64, limit int, creates bool) (feedAnswer, error) {
				c, err := messages.Changes(ctx, conversation, after, limit, creates)
				if err != nil {
					return feedAnswer{}, err
				}
				id := func(m models.Message) string { return m.ID }
				answer := feedAnswer{edited: ids(c.Edited, id), deleted: c.Deleted, pins: c.PinsChanged, seq: c.Seq, hasMore: c.HasMore, complete: c.Complete}
				if c.Created != nil {
					answer.created = ids(*c.Created, id)
				}
				return answer, nil
			},
		},
		"dm": {
			conversation: dm, other: otherDM,
			create: func(ctx context.Context, conversation string) (string, models.ChangePosition, error) {
				m := &models.DMMessage{DMChannelID: conversation, UserID: alice, Content: dbtest.Ptr("x")}
				err := dms.CreateMessage(ctx, m)
				return m.ID, m.ChangePosition, err
			},
			createdAt: dms.MessageCreatePosition,
			edit: func(ctx context.Context, id string) (models.ChangePosition, error) {
				m, err := dms.UpdateMessage(ctx, id, &models.UpdateDMMessageRequest{Content: "edited"})
				if err != nil {
					return models.ChangePosition{}, err
				}
				return m.ChangePosition, nil
			},
			delete: dms.DeleteMessage,
			react: func(ctx context.Context, id string) (models.ChangePosition, error) {
				change, err := dms.ToggleReaction(ctx, id, bob, "👍")
				if err != nil {
					return models.ChangePosition{}, err
				}
				return change.ChangePosition, nil
			},
			pin: func(ctx context.Context, id string) (models.ChangePosition, error) {
				m, err := dms.PinMessage(ctx, id)
				if err != nil {
					return models.ChangePosition{}, err
				}
				return m.ChangePosition, nil
			},
			unpin: dms.UnpinMessage,
			since: func(ctx context.Context, conversation string, after int64, limit int, creates bool) (feedAnswer, error) {
				c, err := dms.MessageChanges(ctx, conversation, after, limit, creates)
				if err != nil {
					return feedAnswer{}, err
				}
				id := func(m models.DMMessage) string { return m.ID }
				answer := feedAnswer{edited: ids(c.Edited, id), deleted: c.Deleted, pins: c.PinsChanged, seq: c.Seq, hasMore: c.HasMore, complete: c.Complete}
				if c.Created != nil {
					answer.created = ids(*c.Created, id)
				}
				return answer, nil
			},
		},
	}
}

func eachLog(t *testing.T, run func(t *testing.T, f *dbtest.Fixture, s logSubject)) {
	for _, kind := range []string{"channel", "dm"} {
		t.Run(kind, func(t *testing.T) {
			f := dbtest.New(t)
			run(t, f, logSubjects(t, f)[kind])
		})
	}
}

func must[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

// What a client holding a position must learn from each history after it, with and without the opt-in to creates.
func TestChangeLog_TellsWhatAClientMissed(t *testing.T) {
	type step = func(s logSubject) func(context.Context, string) (models.ChangePosition, error)
	edit := func(s logSubject) func(context.Context, string) (models.ChangePosition, error) { return s.edit }
	remove := func(s logSubject) func(context.Context, string) (models.ChangePosition, error) { return s.delete }
	react := func(s logSubject) func(context.Context, string) (models.ChangePosition, error) { return s.react }
	pin := func(s logSubject) func(context.Context, string) (models.ChangePosition, error) { return s.pin }
	unpin := func(s logSubject) func(context.Context, string) (models.ChangePosition, error) { return s.unpin }

	tests := []struct {
		name  string
		held  bool // the client already holds the message when the steps begin
		steps []step
		want  string // created, edited, deleted, pins changed
		older string // edited, deleted: the contract without creates
	}{
		{"new message", false, nil, "1 0 0 false", "0 0"},
		{"new message, then edited", false, []step{edit}, "1 0 0 false", "1 0"},
		{"new message, then reacted to and pinned", false, []step{react, pin}, "1 0 0 true", "0 0"},
		{"new message, then deleted", false, []step{remove}, "0 0 1 false", "0 1"},
		{"held message edited", true, []step{edit}, "0 1 0 false", "1 0"},
		{"held message edited, then deleted", true, []step{edit, remove}, "0 0 1 false", "0 1"},
		{"held message reacted to", true, []step{react}, "0 1 0 false", "0 0"},
		{"held message's reaction taken back", true, []step{react, react}, "0 1 0 false", "0 0"},
		{"held message pinned", true, []step{pin}, "0 1 0 true", "0 0"},
		{"held message pinned and unpinned", true, []step{pin, unpin}, "0 1 0 true", "0 0"},
		{"nothing", true, nil, "0 0 0 false", "0 0"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
				ctx := context.Background()
				id, last, err := s.create(ctx, s.conversation)
				if err != nil {
					t.Fatal(err)
				}
				after := int64(0)
				if tt.held {
					after = last.ChangeSeq
				}
				for _, step := range tt.steps {
					last = must[models.ChangePosition](t)(step(s)(ctx, id))
				}

				full := must[feedAnswer](t)(s.since(ctx, s.conversation, after, 50, true))
				older := must[feedAnswer](t)(s.since(ctx, s.conversation, after, 50, false))

				if full.pins == nil || full.created == nil || older.pins != nil || older.created != nil {
					t.Fatalf("creates and pins are only for a client that asks: full %+v, older %+v", full, older)
				}
				if got := fmt.Sprint(len(full.created), len(full.edited), len(full.deleted), *full.pins); got != tt.want {
					t.Errorf("created, edited, deleted, pins = %s, want %s", got, tt.want)
				}
				if got := fmt.Sprint(len(older.edited), len(older.deleted)); got != tt.older {
					t.Errorf("without creates: edited, deleted = %s, want %s", got, tt.older)
				}
				if full.seq != last.ChangeSeq || older.seq != last.ChangeSeq || !full.complete || full.hasMore {
					t.Errorf("reached %d and %d (complete %v, more %v), want %d", full.seq, older.seq, full.complete, full.hasMore, last.ChangeSeq)
				}
			})
		})
	}
}

// Every change names the conversation's change before it, whatever other conversations do in between.
func TestChangeLog_ChainsTheChangesOfAConversation(t *testing.T) {
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx := context.Background()
		id, position, err := s.create(ctx, s.conversation)
		if err != nil {
			t.Fatal(err)
		}
		previous := int64(0)
		check := func(change string) {
			t.Helper()
			if position.PrevSeq == nil || *position.PrevSeq != previous || position.ChangeSeq <= previous {
				t.Fatalf("%s: %+v (prev %v), want it to follow %d", change, position.ChangeSeq, position.PrevSeq, previous)
			}
			previous = position.ChangeSeq
			if _, _, err := s.create(ctx, s.other); err != nil {
				t.Fatal(err)
			}
		}
		check("create")
		for _, change := range []struct {
			name string
			do   func(context.Context, string) (models.ChangePosition, error)
		}{{"edit", s.edit}, {"react", s.react}, {"pin", s.pin}, {"unpin", s.unpin}, {"delete", s.delete}} {
			position = must[models.ChangePosition](t)(change.do(ctx, id))
			check(change.name)
		}
	})
}

// A repeated send is answered with the stored message: it has to say where that one belongs.
func TestChangeLog_FindsWhereAMessageWasCreated(t *testing.T) {
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx := context.Background()
		if _, _, err := s.create(ctx, s.conversation); err != nil {
			t.Fatal(err)
		}
		id, created, err := s.create(ctx, s.conversation)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.create(ctx, s.other); err != nil {
			t.Fatal(err)
		}
		must[models.ChangePosition](t)(s.edit(ctx, id))

		found := must[models.ChangePosition](t)(s.createdAt(ctx, s.conversation, id))

		if found.ChangeSeq != created.ChangeSeq || found.PrevSeq == nil || *found.PrevSeq != *created.PrevSeq {
			t.Fatalf("found at %d after %v, want %d after %d", found.ChangeSeq, found.PrevSeq, created.ChangeSeq, *created.PrevSeq)
		}

		if _, err := NewSQLiteChangeLogPruner(f.DB).PruneChanges(ctx, time.Now().Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		if pruned := must[models.ChangePosition](t)(s.createdAt(ctx, s.conversation, id)); pruned.ChangeSeq != 0 || pruned.PrevSeq != nil {
			t.Fatalf("found at %d after the prune, want no position", pruned.ChangeSeq)
		}
	})
}

// After a prune the first change of a quiet conversation follows the prune, not nothing: a client behind it must ask.
func TestChangeLog_ChainsTheFirstChangeAfterAPruneToThePrune(t *testing.T) {
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx := context.Background()
		id, created, err := s.create(ctx, s.conversation)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := NewSQLiteChangeLogPruner(f.DB).PruneChanges(ctx, time.Now().Add(time.Hour)); err != nil {
			t.Fatal(err)
		}

		edited := must[models.ChangePosition](t)(s.edit(ctx, id))

		if edited.ChangeSeq <= created.ChangeSeq || edited.PrevSeq == nil || *edited.PrevSeq != created.ChangeSeq {
			t.Fatalf("the edit is at %d after %v, want it after the pruned %d", edited.ChangeSeq, edited.PrevSeq, created.ChangeSeq)
		}
	})
}

// Every prune moves the mark: a client between two of them is behind the later one.
func TestChangeLog_IsIncompleteBehindTheLatestPrune(t *testing.T) {
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx := context.Background()
		var first, second models.ChangePosition
		for _, position := range []*models.ChangePosition{&first, &second} {
			var err error
			if _, *position, err = s.create(ctx, s.conversation); err != nil {
				t.Fatal(err)
			}
			if _, err := NewSQLiteChangeLogPruner(f.DB).PruneChanges(ctx, time.Now().Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
		}

		between := must[feedAnswer](t)(s.since(ctx, s.conversation, first.ChangeSeq, 50, true))
		current := must[feedAnswer](t)(s.since(ctx, s.conversation, second.ChangeSeq, 50, true))

		if between.complete || !current.complete {
			t.Fatalf("between the prunes: complete %v, at the later one: %v", between.complete, current.complete)
		}
	})
}

// A prune landing while a feed is read: the answer says it is incomplete, or it holds every row it was asked for.
func TestChangeLog_NeverCallsAnAnswerCompleteWithoutTheRowsAPruneTook(t *testing.T) {
	const changes = 150
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx, cancel := context.WithCancel(context.Background())
		oldest := time.Now().Add(-changes * time.Second)
		var created [changes]string
		var positions [changes]int64
		for i := range created {
			id, position, err := s.create(ctx, s.conversation)
			if err != nil {
				t.Fatal(err)
			}
			created[i], positions[i] = id, position.ChangeSeq
			at := oldest.Add(time.Duration(i) * time.Second).UTC().Format(time.DateTime)
			for _, table := range []string{"message_changes", "dm_message_changes"} {
				if _, err := f.DB.ExecContext(ctx, `UPDATE `+table+` SET at = ? WHERE seq = ? AND message_id = ?`, at, position.ChangeSeq, id); err != nil {
					t.Fatal(err)
				}
			}
		}
		var pruning sync.WaitGroup
		defer pruning.Wait()
		defer cancel()
		pruning.Add(1)
		go func() {
			defer pruning.Done()
			// One row per prune, so each one can land inside a read.
			for i := 1; i <= changes; i++ {
				if _, err := NewSQLiteChangeLogPruner(f.DB).PruneChanges(ctx, oldest.Add(time.Duration(i)*time.Second)); err != nil {
					if ctx.Err() == nil {
						t.Errorf("prune: %v", err)
						cancel()
					}
					return
				}
			}
		}()

		after := positions[0] - 1
		for i, id := range created {
			for complete := true; complete; {
				answer := must[feedAnswer](t)(s.since(ctx, s.conversation, after, 1, true))
				complete = answer.complete
				if complete && (len(answer.created) != 1 || answer.created[0] != id) {
					t.Fatalf("change %d: complete with %v, want %s", i, answer.created, id)
				}
			}
			after = positions[i]
		}
	})
}

// A position beyond the log comes from a database that was restored from an older copy: nothing can be told from it.
func TestChangeLog_IsIncompleteForAPositionItNeverGaveOut(t *testing.T) {
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx := context.Background()
		_, position, err := s.create(ctx, s.conversation)
		if err != nil {
			t.Fatal(err)
		}

		answer := must[feedAnswer](t)(s.since(ctx, s.conversation, position.ChangeSeq+100, 50, true))

		if answer.complete || answer.hasMore || answer.seq != position.ChangeSeq {
			t.Fatalf("complete %v at %d, want incomplete at the head %d", answer.complete, answer.seq, position.ChangeSeq)
		}
	})
}

func TestChangeLog_RecordsNothingForAMessageThatIsGone(t *testing.T) {
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx := context.Background()
		id, _, err := s.create(ctx, s.conversation)
		if err != nil {
			t.Fatal(err)
		}
		deleted := must[models.ChangePosition](t)(s.delete(ctx, id))

		for name, change := range map[string]func(context.Context, string) (models.ChangePosition, error){
			"edit": s.edit, "delete": s.delete, "react": s.react, "pin": s.pin, "unpin": s.unpin,
		} {
			if _, err := change(ctx, id); !errors.Is(err, pkg.ErrNotFound) {
				t.Errorf("%s: %v, want not found", name, err)
			}
		}

		answer := must[feedAnswer](t)(s.since(ctx, s.conversation, 0, 50, true))
		if answer.seq != deleted.ChangeSeq {
			t.Fatalf("the log went on to %d after the delete at %d", answer.seq, deleted.ChangeSeq)
		}
	})
}

// Writers in parallel: no position is shared, every change names the one before it, and a client that follows the feed
// while they write ends up with every message.
func TestChangeLog_LosesNothingUnderConcurrentWriters(t *testing.T) {
	const writers, each = 8, 15
	eachLog(t, func(t *testing.T, f *dbtest.Fixture, s logSubject) {
		ctx := context.Background()
		var mu sync.Mutex
		previousOf, stored := map[int64]int64{}, map[string]bool{}
		note := func(position models.ChangePosition) {
			mu.Lock()
			defer mu.Unlock()
			if _, taken := previousOf[position.ChangeSeq]; taken {
				t.Errorf("position %d was given out twice", position.ChangeSeq)
			}
			previousOf[position.ChangeSeq] = *position.PrevSeq
		}
		var writing sync.WaitGroup
		for w := 0; w < writers; w++ {
			writing.Add(1)
			go func() {
				defer writing.Done()
				for i := 0; i < each; i++ {
					id, position, err := s.create(ctx, s.conversation)
					if err != nil {
						t.Errorf("create: %v", err)
						return
					}
					note(position)
					mu.Lock()
					stored[id] = true
					mu.Unlock()
					if _, _, err := s.create(ctx, s.other); err != nil {
						t.Errorf("create elsewhere: %v", err)
						return
					}
					if position, err = s.react(ctx, id); err != nil {
						t.Errorf("react: %v", err)
						return
					}
					note(position)
				}
			}()
		}
		done := make(chan struct{})
		go func() { writing.Wait(); close(done) }()

		held, after := map[string]bool{}, int64(0)
		follow := func() {
			for more := true; more; {
				answer, err := s.since(ctx, s.conversation, after, 7, true)
				if err != nil {
					t.Fatalf("follow the feed: %v", err)
				}
				for _, id := range append(answer.created, answer.edited...) {
					held[id] = true
				}
				after, more = answer.seq, answer.hasMore
			}
		}
		for writingNow := true; writingNow; {
			select {
			case <-done:
				writingNow = false
			default:
			}
			follow()
		}

		if len(stored) != writers*each || len(held) != len(stored) {
			t.Fatalf("stored %d of %d, the client holds %d", len(stored), writers*each, len(held))
		}
		followed := map[int64]bool{}
		for seq, previous := range previousOf {
			if _, known := previousOf[previous]; previous != 0 && !known || followed[previous] || previous >= seq {
				t.Fatalf("change %d names %d as the one before it", seq, previous)
			}
			followed[previous] = true
		}
	})
}

// Files keep the order they were sent in: stored in one transaction, they share a creation time.
func TestCreate_KeepsTheOrderOfTheFiles(t *testing.T) {
	f := dbtest.New(t)
	ctx := context.Background()
	author, partner := f.User(""), f.User("")
	message := &models.Message{ChannelID: f.Channel("", ""), UserID: author}
	dm := &models.DMMessage{DMChannelID: f.DMChannel("", author, partner), UserID: author}
	want := ""
	for i := 0; i < 8; i++ {
		name := fmt.Sprint("f", i)
		want += name
		message.Attachments = append(message.Attachments, models.Attachment{Filename: name, FileURL: "/" + name})
		dm.Attachments = append(dm.Attachments, models.DMAttachment{Filename: name, FileURL: "/" + name})
	}
	if err := NewSQLiteMessageRepo(f.DB).Create(ctx, message); err != nil {
		t.Fatal(err)
	}
	if err := NewSQLiteDMRepo(f.DB).CreateMessage(ctx, dm); err != nil {
		t.Fatal(err)
	}

	read := must[[]models.Attachment](t)(NewSQLiteAttachmentRepo(f.DB).GetByMessageIDs(ctx, []string{message.ID}))
	readDM := must[map[string][]models.DMAttachment](t)(NewSQLiteDMRepo(f.DB).GetAttachmentsByMessageIDs(ctx, []string{dm.ID}))

	got, gotDM := "", ""
	for _, a := range read {
		got += a.Filename
	}
	for _, a := range readDM[dm.ID] {
		gotDM += a.Filename
	}
	if got != want || gotDM != want {
		t.Fatalf("channel %s, dm %s, want %s", got, gotDM, want)
	}
}
