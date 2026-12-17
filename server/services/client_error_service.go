package services

import (
	"crypto/sha256"
	"log"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/akinalp/mqvi/models"
)

// ClientErrorReport is one unhandled error a client caught. Record scrubs what it carries that
// nobody needs to debug it: tokens, email addresses, URL query strings, ids, home-folder names.
// Who hit it is attached separately, from the session, when the client is signed in.
type ClientErrorReport struct {
	Kind        string `json:"kind"`
	Message     string `json:"message"`
	Stack       string `json:"stack"`
	Route       string `json:"route"`
	Platform    string `json:"platform"`
	AppVersion  string `json:"app_version"`
	Event       string `json:"event,omitempty"`
	Code        int    `json:"code,omitempty"`
	Scope       string `json:"scope,omitempty"`
	DeviceModel string `json:"device_model,omitempty"`
	OSVersion   string `json:"os_version,omitempty"`
	AppBuild    string `json:"app_build,omitempty"`
	OccurredAt  int64  `json:"occurred_at,omitempty"`
}

// MaxClientErrorsPerBatch bounds one request; the rest of an oversized batch is dropped.
const MaxClientErrorsPerBatch = 5

const (
	maxClientErrorMessage = 500
	maxClientErrorStack   = 2000
	maxClientErrorRoute   = 200

	// The route is public, so the per-IP limit alone does not bound what is stored: every report
	// is a 30-day app_logs row and shares the log writer's queue with every other category.
	// These cap the total across all clients; past them, reports are dropped (and logged once).
	// The per-day cap is what bounds the table: at most 30 days of it are ever kept.
	ClientErrorsPerMinute = 20
	ClientErrorsPerDay    = 1000
	// Each class has independent windows so diagnostics cannot silence crashes.
	RenderCrashesPerMinute = 10
	RenderCrashesPerDay    = 500
	MediaReportsPerMinute  = 20
	MediaReportsPerDay     = 1000
	// The same error (message, first stack line, platform, version) is stored once per window.
	clientErrorDedupeWindow = time.Hour
	// Bounds the dedupe memory; reaching it starts the window over.
	maxClientErrorKeys = 10000
)

var (
	clientErrorKinds     = map[string]bool{"error": true, "unhandledrejection": true, "render": true}
	clientErrorPlatforms = map[string]bool{"web": true, "electron": true, "ios": true, "android": true}

	jwtPattern      = regexp.MustCompile(`eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}`)
	bearerPattern   = regexp.MustCompile(`(?i)bearer\s+[A-Za-z0-9._~+/-]+=*`)
	emailPattern    = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	urlQueryPattern = regexp.MustCompile(`(https?://[^\s?#"'<>]+)\?[^\s#"'<>]*`)
	// Ids written into messages ("No session found for <user>:<device>"): uuids, and the 16-hex
	// ids the database generates (lower(hex(randomblob(8)))) or longer hex runs.
	// A home folder in a file path: the OS account name, often the person's real name (spaces
	// included). The desktop app is installed per user on Windows, so every frame carries
	// C:/Users/<name>/...
	homeDirPattern   = regexp.MustCompile(`(?i)([\\/](?:Users|home)[\\/])[^\\/:)'"\r\n]+`)
	uuidPattern      = regexp.MustCompile(`(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`)
	hexIDPattern     = regexp.MustCompile(`(?i)\b[0-9a-f]{16,}\b`)
	appVersionFormat = regexp.MustCompile(`^[0-9A-Za-z.+-]{1,32}$`)
	// A route segment that is an id: long alphanumerics (uuids, snowflakes) or a number.
	routeIDSegment = regexp.MustCompile(`^([A-Za-z0-9_-]{16,}|[0-9]{4,})$`)
)

// ClientErrorLogger is the part of AppLogService the recorder writes through.
type ClientErrorLogger interface {
	Log(level models.LogLevel, category models.LogCategory, userID, serverID *string, message string, metadata map[string]string)
}

// ClientErrorService stores client error reports as app logs (category "client"), which the
// platform admin panel lists and the log service purges after 30 days. Repeats are dropped and
// each class is capped per minute and per day.
type ClientErrorService struct {
	logger ClientErrorLogger
	now    func() time.Time

	mu                      sync.Mutex
	seen                    map[[sha256.Size]byte]time.Time
	ordinary, render, media logBudget
}

// The owner holds its mutex across both checks. Rejections consume neither window.
type logBudget struct {
	minute, day window
}

func (b *logBudget) take(now time.Time, perMinute, perDay int) (ok, first bool) {
	if ok, first = b.day.take(now, 24*time.Hour, perDay); !ok {
		return false, first
	}
	if ok, first = b.minute.take(now, time.Minute, perMinute); !ok {
		b.day.count--
		return false, first
	}
	return true, false
}

// window counts admissions in a fixed period and remembers whether its cap was reported.
type window struct {
	start    time.Time
	count    int
	reported bool
}

// take admits one more if the window (restarted after `length`) is under `limit`. The first refusal
// in a window returns refusedFirst, so the drop can be logged once rather than per report.
func (w *window) take(now time.Time, length time.Duration, limit int) (ok, refusedFirst bool) {
	if now.Sub(w.start) >= length {
		*w = window{start: now}
	}
	if w.count >= limit {
		first := !w.reported
		w.reported = true
		return false, first
	}
	w.count++
	return true, false
}

func NewClientErrorService(logger ClientErrorLogger) *ClientErrorService {
	return newClientErrorService(logger, time.Now)
}

func newClientErrorService(logger ClientErrorLogger, now func() time.Time) *ClientErrorService {
	return &ClientErrorService{logger: logger, now: now, seen: make(map[[sha256.Size]byte]time.Time)}
}

// Record scrubs and stores each report against userID (nil when not signed in); empty, repeated
// and over-cap reports are skipped.
func (s *ClientErrorService) Record(reports []ClientErrorReport, userID *string) {
	if len(reports) > MaxClientErrorsPerBatch {
		reports = reports[:MaxClientErrorsPerBatch]
	}
	for _, report := range reports {
		if report.Event != "" {
			s.recordMedia(report, userID)
			continue
		}
		r := sanitizeClientError(report)
		if r.Message == "" || !s.admit(r, "") {
			continue
		}
		s.logger.Log(models.LogLevelError, models.LogCategoryClient, userID, nil, "client error: "+r.Message, map[string]string{
			"kind":        r.Kind,
			"stack":       r.Stack,
			"route":       r.Route,
			"platform":    r.Platform,
			"app_version": r.AppVersion,
		})
	}
}

// admit decides, in one critical section, whether a report is new and fits this minute's budget.
func (s *ClientErrorService) admit(r ClientErrorReport, scope string) bool {
	now := s.now()
	// The first frame, not the whole stack: the same bug reached by different paths is one bug.
	firstFrame := ""
	if lines := strings.SplitN(r.Stack, "\n", 3); len(lines) > 1 {
		firstFrame = lines[1]
	}
	// Hashed: the raw text can run to kilobytes, and the map holds up to maxClientErrorKeys of them.
	key := sha256.Sum256([]byte(scope + r.Platform + "\x00" + r.AppVersion + "\x00" + r.Message + "\x00" + firstFrame))

	s.mu.Lock()
	defer s.mu.Unlock()

	if at, ok := s.seen[key]; ok && now.Sub(at) < clientErrorDedupeWindow {
		return false
	}
	budget, minute, day := &s.ordinary, ClientErrorsPerMinute, ClientErrorsPerDay
	if r.Event != "" {
		budget, minute, day = &s.media, MediaReportsPerMinute, MediaReportsPerDay
	} else if r.Kind == "render" {
		budget, minute, day = &s.render, RenderCrashesPerMinute, RenderCrashesPerDay
	}
	if ok, first := budget.take(now, minute, day); !ok {
		if first {
			log.Printf("[client_errors] report limit reached (kind=%s media=%t)", r.Kind, r.Event != "")
		}
		return false
	}

	if len(s.seen) >= maxClientErrorKeys {
		for k, at := range s.seen {
			if now.Sub(at) >= clientErrorDedupeWindow {
				delete(s.seen, k)
			}
		}
		if len(s.seen) >= maxClientErrorKeys {
			s.seen = make(map[[sha256.Size]byte]time.Time)
		}
	}
	s.seen[key] = now
	return true
}

func sanitizeClientError(r ClientErrorReport) ClientErrorReport {
	kind := r.Kind
	if !clientErrorKinds[kind] {
		kind = "error"
	}
	platform := r.Platform
	if !clientErrorPlatforms[platform] {
		platform = "unknown"
	}
	version := strings.TrimSpace(r.AppVersion)
	if !appVersionFormat.MatchString(version) {
		version = ""
	}
	return ClientErrorReport{
		Kind:       kind,
		Message:    truncateRunes(scrubSecrets(strings.TrimSpace(r.Message)), maxClientErrorMessage),
		Stack:      truncateRunes(scrubSecrets(r.Stack), maxClientErrorStack),
		Route:      truncateRunes(scrubRoute(r.Route), maxClientErrorRoute),
		Platform:   platform,
		AppVersion: version,
	}
}

func scrubSecrets(s string) string {
	s = jwtPattern.ReplaceAllString(s, "[token]")
	s = bearerPattern.ReplaceAllString(s, "Bearer [token]")
	s = emailPattern.ReplaceAllString(s, "[email]")
	s = urlQueryPattern.ReplaceAllString(s, "$1?[query]")
	s = homeDirPattern.ReplaceAllString(s, "${1}[user]")
	s = uuidPattern.ReplaceAllString(s, "[id]")
	return hexIDPattern.ReplaceAllString(s, "[id]")
}

// scrubRoute keeps the path's shape (/channels/:id/:id) and drops the query, fragment and ids.
func scrubRoute(route string) string {
	if i := strings.IndexAny(route, "?#"); i >= 0 {
		route = route[:i]
	}
	segments := strings.Split(route, "/")
	for i, seg := range segments {
		if routeIDSegment.MatchString(seg) {
			segments[i] = ":id"
		}
	}
	return strings.Join(segments, "/")
}
