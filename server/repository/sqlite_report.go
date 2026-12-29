package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

type sqliteReportRepo struct {
	db database.TxQuerier
}

func NewSQLiteReportRepo(db database.TxQuerier) ReportRepository {
	return &sqliteReportRepo{db: db}
}

func (r *sqliteReportRepo) Create(ctx context.Context, report *models.Report) error {
	// The sticker is looked up again: it may have gone with its message since that was read.
	query := `
		INSERT INTO reports (id, reporter_id, reported_user_id, reason, description,
		                     message_id, dm_message_id, voice_message_id, message_excerpt, excerpt_source, sticker_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT id FROM sticker_files WHERE id = ?))
		RETURNING created_at`

	err := r.db.QueryRowContext(ctx, query,
		report.ID, report.ReporterID, report.ReportedUserID,
		report.Reason, report.Description,
		report.MessageID, report.DMMessageID, report.VoiceMessageID, report.MessageExcerpt, report.ExcerptSource, report.StickerID,
	).Scan(&report.CreatedAt)

	if err != nil {
		return fmt.Errorf("failed to create report: %w", err)
	}
	return nil
}

func (r *sqliteReportRepo) GetByID(ctx context.Context, id string) (*models.Report, error) {
	query := `
		SELECT id, reporter_id, reported_user_id, reason, description,
		       status, resolved_by, resolved_at, created_at,
		       message_id, dm_message_id, voice_message_id, group_dm_message_id, message_excerpt, excerpt_source
		FROM reports WHERE id = ?`

	var report models.Report
	var resolvedBy sql.NullString
	var resolvedAt sql.NullString

	err := r.db.QueryRowContext(ctx, query, id).Scan(
		&report.ID, &report.ReporterID, &report.ReportedUserID,
		&report.Reason, &report.Description,
		&report.Status, &resolvedBy, &resolvedAt, &report.CreatedAt,
		&report.MessageID, &report.DMMessageID, &report.VoiceMessageID, &report.GroupDMMessageID, &report.MessageExcerpt, &report.ExcerptSource,
	)

	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("%w: report %s", pkg.ErrNotFound, id)
	}
	if err != nil {
		return nil, fmt.Errorf("failed to get report: %w", err)
	}

	if resolvedBy.Valid {
		report.ResolvedBy = &resolvedBy.String
	}
	if resolvedAt.Valid {
		report.ResolvedAt = &resolvedAt.String
	}

	return &report, nil
}

func (r *sqliteReportRepo) ListPending(ctx context.Context, limit, offset int) ([]models.ReportWithUsers, int, error) {
	return r.listByStatus(ctx, models.ReportStatusPending, limit, offset)
}

func (r *sqliteReportRepo) ListAll(ctx context.Context, limit, offset int) ([]models.ReportWithUsers, int, error) {
	return r.listByStatus(ctx, "", limit, offset)
}

func (r *sqliteReportRepo) listByStatus(ctx context.Context, status models.ReportStatus, limit, offset int) ([]models.ReportWithUsers, int, error) {
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	if offset < 0 {
		offset = 0
	}

	var countQuery string
	var countArgs []any

	if status != "" {
		countQuery = `SELECT COUNT(*) FROM reports WHERE status = ?`
		countArgs = []any{status}
	} else {
		countQuery = `SELECT COUNT(*) FROM reports`
	}

	var totalCount int
	if err := r.db.QueryRowContext(ctx, countQuery, countArgs...).Scan(&totalCount); err != nil {
		return nil, 0, fmt.Errorf("failed to count reports: %w", err)
	}

	if totalCount == 0 {
		return []models.ReportWithUsers{}, 0, nil
	}

	baseQuery := `
		SELECT r.id, r.reporter_id, r.reported_user_id, r.reason, r.description,
		       r.status, r.resolved_by, r.resolved_at, r.created_at,
		       r.message_id, r.dm_message_id, r.voice_message_id, r.group_dm_message_id,r.message_excerpt, r.excerpt_source,
		       reporter.username, reporter.display_name,
		       reported.username, reported.display_name, iif(st.purged_at IS NULL, st.file_url, ''), ` + messageStickerColumns + `
		FROM reports r
		LEFT JOIN sticker_files st ON st.id = r.sticker_id
		JOIN users reporter ON reporter.id = r.reporter_id
		JOIN users reported ON reported.id = r.reported_user_id`

	var dataQuery string
	var dataArgs []any

	if status != "" {
		dataQuery = baseQuery + `
		WHERE r.status = ?
		ORDER BY r.created_at DESC
		LIMIT ? OFFSET ?`
		dataArgs = []any{status, limit, offset}
	} else {
		dataQuery = baseQuery + `
		ORDER BY r.created_at DESC
		LIMIT ? OFFSET ?`
		dataArgs = []any{limit, offset}
	}

	rows, err := r.db.QueryContext(ctx, dataQuery, dataArgs...)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to list reports: %w", err)
	}
	defer rows.Close()

	var reports []models.ReportWithUsers
	for rows.Next() {
		var rw models.ReportWithUsers
		var resolvedBy sql.NullString
		var resolvedAt sql.NullString
		var reporterDisplay, reportedDisplay sql.NullString
		var sticker scannedSticker
		var picture sql.NullString

		if err := rows.Scan(append([]any{
			&rw.ID, &rw.ReporterID, &rw.ReportedUserID, &rw.Reason, &rw.Description,
			&rw.Status, &resolvedBy, &resolvedAt, &rw.CreatedAt,
			&rw.MessageID, &rw.DMMessageID, &rw.VoiceMessageID, &rw.GroupDMMessageID, &rw.MessageExcerpt, &rw.ExcerptSource,
			&rw.ReporterUsername, &reporterDisplay,
			&rw.ReportedUsername, &reportedDisplay, &picture,
		}, sticker.dest()...)...); err != nil {
			return nil, 0, fmt.Errorf("failed to scan report row: %w", err)
		}

		if resolvedBy.Valid {
			rw.ResolvedBy = &resolvedBy.String
		}
		if resolvedAt.Valid {
			rw.ResolvedAt = &resolvedAt.String
		}
		if reporterDisplay.Valid {
			rw.ReporterDisplay = &reporterDisplay.String
		}
		if reportedDisplay.Valid {
			rw.ReportedDisplay = &reportedDisplay.String
		}

		// Reports are for admins, who see a removed picture until it is deleted for good.
		if rw.Sticker = sticker.sticker(); rw.Sticker != nil {
			rw.Sticker.FileURL = picture.String
		}
		reports = append(reports, rw)
	}

	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("error iterating report rows: %w", err)
	}

	if reports == nil {
		reports = []models.ReportWithUsers{}
	}
	return reports, totalCount, nil
}

func (r *sqliteReportRepo) UpdateStatus(ctx context.Context, id string, status models.ReportStatus, resolvedBy string) error {
	query := `
		UPDATE reports
		SET status = ?, resolved_by = ?, resolved_at = datetime('now')
		WHERE id = ?`

	result, err := r.db.ExecContext(ctx, query, status, resolvedBy, id)
	if err != nil {
		return fmt.Errorf("failed to update report status: %w", err)
	}

	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("failed to check rows affected: %w", err)
	}
	if rows == 0 {
		return fmt.Errorf("%w: report %s", pkg.ErrNotFound, id)
	}
	return nil
}

// HasPendingReport checks for a duplicate pending report: same reporter, target and
// message context. A profile report and a message report on the same user are distinct.
func (r *sqliteReportRepo) HasPendingReport(ctx context.Context, reporterID, targetID, messageID, dmMessageID, voiceMessageID string) (bool, error) {
	query := `
		SELECT EXISTS(
			SELECT 1 FROM reports
			WHERE reporter_id = ? AND reported_user_id = ? AND status = 'pending'
			  AND IFNULL(message_id, '') = ? AND IFNULL(dm_message_id, '') = ?
			  AND IFNULL(voice_message_id, '') = ? AND group_dm_message_id IS NULL
		)`

	var exists bool
	if err := r.db.QueryRowContext(ctx, query, reporterID, targetID, messageID, dmMessageID, voiceMessageID).Scan(&exists); err != nil {
		return false, fmt.Errorf("failed to check pending report: %w", err)
	}
	return exists, nil
}

func (r *sqliteReportRepo) CreateAttachment(ctx context.Context, att *models.ReportAttachment) error {
	query := `
		INSERT INTO report_attachments (report_id, filename, file_url, file_size, mime_type)
		VALUES (?, ?, ?, ?, ?)
		RETURNING id, created_at`

	err := r.db.QueryRowContext(ctx, query,
		att.ReportID, att.Filename, att.FileURL, att.FileSize, att.MimeType,
	).Scan(&att.ID, &att.CreatedAt)

	if err != nil {
		return fmt.Errorf("failed to create report attachment: %w", err)
	}
	return nil
}

func (r *sqliteReportRepo) GetAttachmentsByReportID(ctx context.Context, reportID string) ([]models.ReportAttachment, error) {
	query := `
		SELECT id, report_id, filename, file_url, file_size, mime_type, created_at
		FROM report_attachments
		WHERE report_id = ?
		ORDER BY created_at`

	rows, err := r.db.QueryContext(ctx, query, reportID)
	if err != nil {
		return nil, fmt.Errorf("failed to get report attachments: %w", err)
	}
	defer rows.Close()

	var attachments []models.ReportAttachment
	for rows.Next() {
		var a models.ReportAttachment
		if err := rows.Scan(&a.ID, &a.ReportID, &a.Filename, &a.FileURL, &a.FileSize, &a.MimeType, &a.CreatedAt); err != nil {
			return nil, fmt.Errorf("failed to scan report attachment: %w", err)
		}
		attachments = append(attachments, a)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("error iterating report attachments: %w", err)
	}

	if attachments == nil {
		attachments = []models.ReportAttachment{}
	}
	return attachments, nil
}

func (r *sqliteReportRepo) LatestCreatedAt(ctx context.Context) (*time.Time, error) {
	var s sql.NullString
	err := r.db.QueryRowContext(ctx, `SELECT MAX(created_at) FROM reports`).Scan(&s)
	if errors.Is(err, sql.ErrNoRows) || !s.Valid {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("report latest created_at: %w", err)
	}
	return parseSQLiteTimestamp(s.String)
}

// Snapshot the actual content and check membership in the insert itself.
// A fabricated excerpt, a deleted message or a previous membership cannot be used.
func (r *sqliteReportRepo) CreateGroupReport(ctx context.Context, report *models.Report, member string) error {
	err := r.db.QueryRowContext(ctx, `INSERT INTO reports(id,reporter_id,reported_user_id,reason,description,group_dm_message_id,message_excerpt,excerpt_source,sticker_id)
 SELECT ?1,?2,?3,?4,?5,m.id,nullif(substr(m.content,1,?6),''),?7,m.sticker_id
 FROM group_dm_messages m JOIN group_dm_members me ON me.group_id=m.group_id
 JOIN users u ON u.id=me.user_id
 WHERE me.user_id=?2 AND me.id=?8 AND m.user_id=?3 AND m.id=?9 AND m.kind='message'
 AND m.deleted=0 AND u.deleted_at IS NULL AND u.is_platform_banned=0
 RETURNING created_at,message_excerpt,excerpt_source`, report.ID, report.ReporterID, report.ReportedUserID, report.Reason, report.Description, models.MaxReportExcerptLength, models.ExcerptSourceServer, member, report.GroupDMMessageID).Scan(&report.CreatedAt, &report.MessageExcerpt, &report.ExcerptSource)
	if errors.Is(err, sql.ErrNoRows) {
		return pkg.ErrNotFound
	}
	// The pending group report is the unique index for this insert.
	// A primary key collision on the generated ID is a separate error.
	var dbErr *sqlite.Error
	if errors.As(err, &dbErr) && dbErr.Code() == sqlite3.SQLITE_CONSTRAINT_UNIQUE {
		return pkg.ErrAlreadyExists
	}
	if err != nil {
		return fmt.Errorf("report group message: %w", err)
	}
	return nil
}
