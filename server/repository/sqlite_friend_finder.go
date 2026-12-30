package repository

import (
	"context"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
)

const (
	minSearchLetters = 2
	// maxSuggestionServer: in a bigger server people do not know each other for being in it.
	maxSuggestionServer = 100
)

type sqliteFriendFinderRepo struct {
	db database.TxQuerier
}

func NewSQLiteFriendFinderRepo(db database.TxQuerier) FriendFinderRepository {
	return &sqliteFriendFinderRepo{db: db}
}

// The index tokenizer folds everything else; users_fts holds its text with the same replacement (migration 132).
var dotlessI = strings.NewReplacer("ı", "i", "İ", "i")

// peopleQuery turns typed text into a query on users_fts, or "" when there is too little to look for. Only letters,
// marks, digits and underscores get into it, so nothing typed can act as query syntax.
func peopleQuery(typed string) string {
	typed = dotlessI.Replace(typed)
	letters := func(s string) int {
		n := 0
		for _, ch := range s {
			if unicode.IsLetter(ch) || unicode.IsNumber(ch) {
				n++
			}
		}
		return n
	}
	split := func(keep func(rune) bool) []string {
		return strings.FieldsFunc(typed, func(ch rune) bool { return !keep(ch) })
	}
	inWord := func(ch rune) bool { return unicode.IsLetter(ch) || unicode.IsNumber(ch) || unicode.IsMark(ch) }

	var clauses []string
	if words := split(func(ch rune) bool { return inWord(ch) || ch == '_' }); len(words) == 1 &&
		letters(words[0]) > 0 && utf8.RuneCountInString(words[0]) >= minSearchLetters {
		clauses = append(clauses, `username : "`+words[0]+`" *`)
	}
	var terms []string
	total := 0
	for _, word := range split(inWord) {
		if n := letters(word); n > 0 {
			terms = append(terms, `"`+word+`" *`)
			total += n
		}
	}
	if total >= minSearchLetters {
		clauses = append(clauses, `display_name : (`+strings.Join(terms, " AND ")+`)`)
	}
	return strings.Join(clauses, " OR ")
}

func (r *sqliteFriendFinderRepo) Search(ctx context.Context, userID, typed string, limit int) ([]models.FoundPerson, error) {
	people := []models.FoundPerson{}
	// The app shows usernames with an @, so people type it too.
	typed = strings.TrimPrefix(strings.TrimSpace(typed), "@")
	match := peopleQuery(typed)
	if match == "" {
		return people, nil
	}
	// The setting speaks to strangers: a friend or an open request stays findable, or it would look like a failure.
	rows, err := r.db.QueryContext(ctx, `
		SELECT u.id, u.username, u.display_name, u.avatar_url,
			CASE WHEN 'accepted' IN (mine.status, theirs.status) THEN 'friend'
			     WHEN theirs.status = 'pending' THEN 'incoming'
			     WHEN mine.status = 'pending' THEN 'outgoing'
			     ELSE 'none' END,
			CASE WHEN 'accepted' IN (mine.status, theirs.status) THEN NULL ELSE COALESCE(theirs.id, mine.id) END
		FROM users_fts
		JOIN users u ON u.rowid = users_fts.rowid
		LEFT JOIN friendships mine ON mine.user_id = ?1 AND mine.friend_id = u.id
		LEFT JOIN friendships theirs ON theirs.user_id = u.id AND theirs.friend_id = ?1
		WHERE users_fts MATCH ?2 AND u.id <> ?1
			AND u.deleted_at IS NULL AND u.is_platform_banned = 0
			AND COALESCE(mine.status, '') <> 'blocked' AND COALESCE(theirs.status, '') <> 'blocked'
			AND (u.can_be_suggested = 1 OR mine.id IS NOT NULL OR theirs.id IS NOT NULL)
		ORDER BY u.username = ?3 COLLATE NOCASE DESC,
			(EXISTS (SELECT 1 FROM server_members a JOIN server_members b ON b.server_id = a.server_id AND b.user_id = u.id
				WHERE a.user_id = ?1)
			 OR EXISTS (SELECT 1 FROM group_dm_members a JOIN group_dm_members b ON b.group_id = a.group_id AND b.user_id = u.id
				WHERE a.user_id = ?1)) DESC,
			length(u.username), u.username COLLATE NOCASE
		LIMIT ?4`, userID, match, dotlessI.Replace(typed), limit)
	if err != nil {
		return nil, fmt.Errorf("search people: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var p models.FoundPerson
		if err := rows.Scan(&p.UserID, &p.Username, &p.DisplayName, &p.AvatarURL, &p.Relation, &p.RequestID); err != nil {
			return nil, fmt.Errorf("scan found person: %w", err)
		}
		people = append(people, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate found people: %w", err)
	}
	return people, nil
}

func (r *sqliteFriendFinderRepo) Suggest(ctx context.Context, userID string, limit int) ([]models.FriendSuggestion, error) {
	rows, err := r.db.QueryContext(ctx, `
		WITH friends(id) AS MATERIALIZED (
			SELECT f.friend_id FROM friendships f JOIN users u ON u.id = f.friend_id
			 WHERE f.user_id = ?1 AND f.status = 'accepted' AND u.deleted_at IS NULL AND u.is_platform_banned = 0
			UNION
			SELECT f.user_id FROM friendships f JOIN users u ON u.id = f.user_id
			 WHERE f.friend_id = ?1 AND f.status = 'accepted' AND u.deleted_at IS NULL AND u.is_platform_banned = 0
		),
		small_servers(id) AS MATERIALIZED (
			SELECT me.server_id FROM server_members me JOIN servers s ON s.id = me.server_id
			 WHERE me.user_id = ?1 AND s.deleted_at IS NULL
			   AND (SELECT COUNT(*) FROM (SELECT 1 FROM server_members WHERE server_id = me.server_id LIMIT ?2 + 1)) <= ?2
		),
		known(id, mutual, grp, server) AS (
			SELECT id, COUNT(*), 0, 0 FROM (
				SELECT f.friend_id AS id FROM friends JOIN friendships f ON f.user_id = friends.id AND f.status = 'accepted'
				UNION ALL
				-- Two requests that crossed can both have been accepted; that is still one mutual friend.
				SELECT f.user_id FROM friends JOIN friendships f ON f.friend_id = friends.id AND f.status = 'accepted'
				 WHERE NOT EXISTS (SELECT 1 FROM friendships back
				  WHERE back.user_id = friends.id AND back.friend_id = f.user_id AND back.status = 'accepted')
			) GROUP BY id
			UNION ALL
			SELECT other.user_id, 0, COUNT(*), 0 FROM group_dm_members me JOIN group_dm_members other ON other.group_id = me.group_id
			 WHERE me.user_id = ?1 GROUP BY other.user_id
			UNION ALL
			SELECT m.user_id, 0, 0, COUNT(*) FROM small_servers JOIN server_members m ON m.server_id = small_servers.id GROUP BY m.user_id
		)
		SELECT u.id, u.username, u.display_name, u.avatar_url, SUM(k.mutual), SUM(k.grp) > 0, SUM(k.server) > 0
		FROM known k JOIN users u ON u.id = k.id
		WHERE u.id <> ?1 AND u.deleted_at IS NULL AND u.is_platform_banned = 0 AND u.can_be_suggested = 1
			AND NOT EXISTS (SELECT 1 FROM friendships WHERE user_id = ?1 AND friend_id = u.id)
			AND NOT EXISTS (SELECT 1 FROM friendships WHERE user_id = u.id AND friend_id = ?1)
			AND NOT EXISTS (SELECT 1 FROM friend_suggestion_dismissals WHERE user_id = ?1 AND dismissed_id = u.id)
		GROUP BY u.id
		ORDER BY SUM(k.mutual) DESC, SUM(k.grp) DESC, SUM(k.server) DESC, u.username COLLATE NOCASE
		LIMIT ?3`, userID, maxSuggestionServer, limit)
	if err != nil {
		return nil, fmt.Errorf("suggest friends: %w", err)
	}
	defer rows.Close()
	suggestions := []models.FriendSuggestion{}
	for rows.Next() {
		var s models.FriendSuggestion
		if err := rows.Scan(&s.UserID, &s.Username, &s.DisplayName, &s.AvatarURL, &s.MutualFriends, &s.SameGroup, &s.SameServer); err != nil {
			return nil, fmt.Errorf("scan friend suggestion: %w", err)
		}
		suggestions = append(suggestions, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate friend suggestions: %w", err)
	}
	return suggestions, nil
}

func (r *sqliteFriendFinderRepo) Dismiss(ctx context.Context, userID, dismissedID string) error {
	if _, err := r.db.ExecContext(ctx, `
		INSERT INTO friend_suggestion_dismissals (user_id, dismissed_id)
		SELECT ?1, id FROM users WHERE id = ?2 AND id <> ?1
		ON CONFLICT DO NOTHING`, userID, dismissedID); err != nil {
		return fmt.Errorf("dismiss friend suggestion: %w", err)
	}
	return nil
}
