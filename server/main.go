package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"html"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/akinalp/mqvi/config"
	"github.com/akinalp/mqvi/database"
	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg"
	"github.com/akinalp/mqvi/pkg/authcookie"
	"github.com/akinalp/mqvi/pkg/clientip"
	"github.com/akinalp/mqvi/pkg/crypto"
	"github.com/akinalp/mqvi/pkg/fileacl"
	"github.com/akinalp/mqvi/pkg/files"
	"github.com/akinalp/mqvi/pkg/geoip"
	"github.com/akinalp/mqvi/pkg/i18n"
	"github.com/akinalp/mqvi/pkg/ratelimit"
	"github.com/akinalp/mqvi/pkg/signedurl"
	"github.com/akinalp/mqvi/repository"
	"github.com/akinalp/mqvi/services"
	"github.com/akinalp/mqvi/static"
	"github.com/akinalp/mqvi/ws"
	"github.com/rs/cors"
)

// assetLinksPath is fixed by Android — the statement is only ever fetched from here.
const assetLinksPath = "/.well-known/assetlinks.json"

// aasaPath is fixed by Apple — iOS only fetches the association from here (no .json suffix).
const aasaPath = "/.well-known/apple-app-site-association"

// routesToAPI reports whether a path is served by the mux rather than falling through to the
// SPA. Everything unlisted answers with index.html, which is why assetlinks.json and the AASA
// have to be named here: the OS would read HTML where it expects JSON and quietly stop opening
// our links. The match is exact, so /.well-known/acme-challenge/ is untouched.
func routesToAPI(path string) bool {
	return strings.HasPrefix(path, "/api/") ||
		strings.HasPrefix(path, "/static/") ||
		path == assetLinksPath ||
		path == aasaPath
}

func init() {
	// Windows registry can return wrong MIME types for some extensions.
	// Force correct values so http.FileServer serves them properly.
	mime.AddExtensionType(".svg", "image/svg+xml")
	mime.AddExtensionType(".wasm", "application/wasm")
	mime.AddExtensionType(".js", "text/javascript")
	mime.AddExtensionType(".css", "text/css")
}

func main() {
	log.SetFlags(log.Ldate | log.Ltime | log.Lshortfile)
	log.Println("[main] mqvi server starting...")

	// 1. Config
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("[main] failed to load config: %v", err)
	}
	log.Printf("[main] config loaded (port=%d)", cfg.Server.Port)

	// 2. Database
	migrationsFS, err := fs.Sub(database.EmbeddedMigrations, "migrations")
	if err != nil {
		log.Fatalf("[main] failed to access embedded migrations: %v", err)
	}

	db, err := database.New(cfg.Database.Path, migrationsFS)
	if err != nil {
		log.Fatalf("[main] failed to initialize database: %v", err)
	}
	defer db.Close()

	// 3. i18n
	localesFS, err := fs.Sub(i18n.EmbeddedLocales, "locales")
	if err != nil {
		log.Fatalf("[main] failed to access embedded locales: %v", err)
	}
	if err := i18n.Load(localesFS); err != nil {
		log.Fatalf("[main] failed to load i18n translations: %v", err)
	}

	// 4. Upload directory
	if err := os.MkdirAll(cfg.Upload.Dir, 0755); err != nil {
		log.Fatalf("[main] failed to create upload directory: %v", err)
	}

	// 5. Repository layer
	repos := initRepositories(db.Conn, cfg.Upload.DefaultQuotaBytes)

	// 6. Encryption key
	encryptionKey, err := crypto.DeriveKey(cfg.EncryptionKey)
	if err != nil {
		log.Fatalf("[main] invalid ENCRYPTION_KEY: %v", err)
	}

	// 7. Startup cleanup + presence reset + LiveKit seed
	runStartupCleanup(db, repos, cfg, encryptionKey)

	// 8. Signed URL signer (before services — services need it to sign URLs)
	fileSigner := initFileSigner(cfg)
	urlSigner := &fileSignerAdapter{
		signer: fileSigner,
		prefix: files.URLPathPrefix,
		ttl:    time.Hour,
	}

	// 9. WebSocket Hub
	hub := ws.NewHub()

	// 10. Service layer (order matters: channelPerm -> voice -> p2pCall -> rest)
	// City lookups for the devices screen. Lookups answer nothing until a database is loaded.
	geoReader := &geoip.Reader{}
	geoUpdater := geoip.NewUpdater(geoReader, cfg.GeoIPDir, geoip.DBIPBaseURL)
	if cfg.GeoIPAutoUpdate {
		geoUpdater.Start()
	} else {
		geoUpdater.LoadLocal()
	}

	svcs, limiters, metricsCollector := initServices(db.Conn, repos, hub, cfg, encryptionKey, urlSigner, geoReader)
	defer limiters.SessionProof.Stop()
	defer limiters.GroupDM.Stop()
	defer limiters.GroupActions.Stop()
	defer limiters.CallMedia.Stop()
	defer limiters.CallMove.Stop()
	defer limiters.CallCurrent.Stop()
	defer limiters.CallSound.Stop()
	defer limiters.StickerUpload.Stop()
	defer limiters.StickerChange.Stop()
	defer limiters.FriendSearch.Stop()
	defer limiters.FriendSuggestions.Stop()
	defer limiters.FriendRequests.Stop()

	// 10b. Wire structured app logger into Hub and services
	hub.SetAppLogger(svcs.AppLog)
	svcs.Voice.SetAppLogger(svcs.AppLog)
	svcs.P2PCall.SetAppLogger(svcs.AppLog)
	svcs.Auth.SetAppLogger(svcs.AppLog)

	// 11. Hub callbacks (must be after services, before hub.Run)
	registerHubCallbacks(hub, repos.User, svcs.DM, svcs.Voice, svcs.VoiceModeration, svcs.P2PCall, repos.Server,
		services.NewChannelTypingRouter(repos.Channel, hub, svcs.ChannelPermission))

	go hub.Run()

	workerCtx, stopWorkers := context.WithCancel(context.Background())
	var workers sync.WaitGroup
	workers.Go(func() { svcs.P2PCall.RunCallRoomSweep(workerCtx) })

	// Voice orphan cleanup — periodic sweep for stale voice states (30s interval)
	svcs.Voice.StartOrphanCleanup()

	// Voice AFK checker — kicks idle users based on per-server timeout
	svcs.Voice.StartAFKChecker()

	// Voice LiveKit reconciliation — reaps phantom states using the SFU as source of truth
	svcs.Voice.StartLiveKitReconciliation()

	// 10b. Metrics collector — background goroutine polling LiveKit instances
	metricsCollector.Start()

	// 10c. App log service — async writer + auto-purge (30 days)
	svcs.AppLog.Start()
	diagnosticCtx, stopDiagnostics := context.WithCancel(context.Background())
	var diagnostics sync.WaitGroup
	diagnostics.Go(func() { hub.RunConnectionLogs(diagnosticCtx) })
	diagnostics.Go(func() { hub.RunStallReports(diagnosticCtx, repos.AppLog) })

	// 10d. Cleanup worker — daily soft-delete TTL processing, orphan walk, retry queue
	svcs.Cleanup.Start()

	// 12. Handler layer
	h := initHandlers(svcs, repos, limiters, hub, cfg, encryptionKey, urlSigner)

	// 13. HTTP router + routes
	fileACL := fileacl.NewChecker(
		svcs.ChannelPermission, repos.Server, repos.Message, repos.DM, repos.DM, repos.Feedback, repos.Report,
	).WithGroupFiles(repos.GroupDM)
	mux := http.NewServeMux()
	initRoutes(mux, h, svcs.Auth, repos.User, repos.Role, repos.Server, fileSigner, fileACL)

	// 14. Static file serving
	fileLimiter := ratelimit.NewFileRateLimiter(cfg.FileRateLimit.UserPerMin, cfg.FileRateLimit.IPPerMin)
	registerFileEndpoint(mux, cfg, fileSigner, svcs.Auth, repos.User, fileACL, fileLimiter)
	registerLiveness(mux)

	// Android App Links — lets a tapped mqvi.net/invite or /channels link open the app.
	mux.Handle("GET "+assetLinksPath, h.AssetLinks)
	if h.AssetLinks.Enabled() {
		log.Printf("[main] Android App Links enabled for package %s", cfg.AppLinks.AndroidPackage)
	} else {
		log.Println("[main] ANDROID_CERT_FINGERPRINTS unset — mqvi.net links will open in the browser, not the app")
	}

	if !h.SessionProof.Enabled() {
		log.Println("[main] native session upgrade unavailable: set APP_URL to the public HTTPS server base")
	}
	// Universal Links and Password AutoFill share the same AASA document.
	mux.Handle("GET "+aasaPath, h.AASA)
	if h.AASA.Enabled() {
		log.Printf("[main] iOS Universal Links enabled for app ID %s", cfg.AppLinks.IOSAppID)
	} else {
		log.Println("[main] IOS_APP_ID unset — mqvi.net links will open in Safari, not the iOS app")
	}

	// Readiness lives on its own loopback listener, NOT on the public mux — it hits the database
	// on every request and reports pool and goroutine internals.
	stopReadiness := startReadinessServer(cfg.Server.ReadinessAddr, db.Conn, hub, svcs.Push)

	// 15. SPA frontend serving
	frontendFS, hasFrontend := initFrontendFS()

	// Rewrite relative paths in index.html for web serving.
	// Vite builds with base "./" for Electron file:// compat, but web needs "/".
	var indexHTMLWeb []byte
	var pages publicPages
	if hasFrontend {
		pages = loadPublicPages(frontendFS)
		raw, readErr := fs.ReadFile(frontendFS, "index.html")
		if readErr == nil {
			indexHTMLWeb = webPaths(raw)
		}
	}

	// 15. CORS (shared origin whitelist for both HTTP CORS and WebSocket upgrade)
	corsHandler, corsOrigins := initCORS(cfg)
	ws.AllowedOrigins = corsOrigins

	// 16. Final handler
	apiHandler := corsHandler.Handler(mux)

	finalHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// WebSocket upgrade bypasses CORS middleware — ws.CheckOrigin handles its own origin validation
		if r.URL.Path == "/ws" {
			mux.ServeHTTP(w, r)
			return
		}
		if routesToAPI(r.URL.Path) {
			apiHandler.ServeHTTP(w, r)
			return
		}

		if !hasFrontend {
			apiHandler.ServeHTTP(w, r)
			return
		}

		// OG meta tags for social media crawlers on /invite/{code}
		if isCrawler(r.UserAgent()) {
			if served := serveInviteOG(w, r, svcs.Invite, cfg.Email.AppURL); served {
				return
			}
		}

		if pages.serve(w, r) {
			return
		}

		if serveFrontendFile(w, r, frontendFS) {
			return
		}

		// SPA fallback
		if len(indexHTMLWeb) == 0 {
			http.NotFound(w, r)
			return
		}
		keepOutOfSearch(w)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(indexHTMLWeb)
	})

	// 17. Security headers, then the client address every per-IP limit keys on
	log.Printf("[main] forwarding headers trusted from: %v", cfg.Server.TrustedProxies)

	// 18. HTTP Server
	srv := &http.Server{
		Addr:    cfg.Server.Addr(),
		Handler: newRootHandler(cfg.Server.TrustedProxies, finalHandler),
		// 5 min accommodates large file uploads on slow connections.
		// MaxBytesReader on multipart endpoints still caps the body size.
		ReadTimeout:  5 * time.Minute,
		WriteTimeout: 5 * time.Minute,
		IdleTimeout:  60 * time.Second,
	}

	// 19. Graceful shutdown
	done := make(chan os.Signal, 1)
	signal.Notify(done, os.Interrupt, syscall.SIGTERM)

	go func() {
		log.Printf("[main] server listening on %s", cfg.Server.Addr())
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[main] server error: %v", err)
		}
	}()

	<-done
	log.Println("[main] shutting down...")

	stopWorkers()
	workers.Wait()
	svcs.Cleanup.Stop()
	svcs.Voice.Stop()
	geoUpdater.Stop()
	if err := geoReader.Close(); err != nil {
		log.Printf("[main] geoip close: %v", err)
	}
	metricsCollector.Stop()
	fileLimiter.Stop()
	hub.Shutdown()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := stopReadiness(ctx); err != nil {
		log.Printf("[main] readiness server shutdown: %v", err)
	}
	shutdownErr := srv.Shutdown(ctx)
	// The final connection records still feed AppLog. Keep both sinks alive
	// through the shutdown broadcasts, even when HTTP drain times out.
	stopDiagnostics()
	diagnostics.Wait()
	svcs.AppLog.Stop()
	if shutdownErr != nil {
		log.Fatalf("[main] forced shutdown: %v", shutdownErr)
	}

	log.Println("[main] server stopped gracefully")
}

// ─── Startup Helpers ───

// initFileSigner creates the HMAC signer from config. Fails fast if the
// secret is missing or malformed — signed URLs are mandatory in production.
func initFileSigner(cfg *config.Config) *signedurl.Signer {
	secret := cfg.Upload.SignedURLSecret
	if secret == "" {
		log.Fatal("[main] MQVI_SIGNED_URL_SECRET is required (base64-encoded, 32 bytes). Generate with: openssl rand -base64 32")
	}
	active, err := base64.StdEncoding.DecodeString(secret)
	if err != nil {
		log.Fatalf("[main] MQVI_SIGNED_URL_SECRET is not valid base64: %v", err)
	}
	if len(active) < 32 {
		log.Fatalf("[main] MQVI_SIGNED_URL_SECRET too short (%d bytes, need 32)", len(active))
	}

	var prev []byte
	if cfg.Upload.SignedURLSecretPrev != "" {
		prev, err = base64.StdEncoding.DecodeString(cfg.Upload.SignedURLSecretPrev)
		if err != nil {
			log.Fatalf("[main] MQVI_SIGNED_URL_SECRET_PREV is not valid base64: %v", err)
		}
		if len(prev) < 32 {
			log.Fatalf("[main] MQVI_SIGNED_URL_SECRET_PREV too short (%d bytes, need 32)", len(prev))
		}
	}

	log.Println("[main] file URL signer initialized")
	return signedurl.NewSigner(active, prev)
}

// fileSignerAdapter wraps signedurl.Signer to satisfy services.FileURLSigner.
// Binds the URL prefix and TTL so services don't need to know these details.
type fileSignerAdapter struct {
	signer *signedurl.Signer
	prefix string
	ttl    time.Duration
}

func (a *fileSignerAdapter) SignURL(fileURL string) string {
	// Stickers are shown over and over, so their address must not change with every answer.
	if strings.HasPrefix(fileURL, a.prefix+"/"+string(files.KindSticker)+"/") && !strings.Contains(fileURL, "?") {
		return a.signer.SignShared(fileURL, a.ttl)
	}
	return a.signer.SignIfNeeded(fileURL, a.prefix, a.ttl)
}

func (a *fileSignerAdapter) SignURLPtr(fileURL *string) *string {
	if fileURL == nil || *fileURL == "" {
		return fileURL
	}
	signed := a.SignURL(*fileURL)
	return &signed
}

// runStartupCleanup handles one-time DB cleanup and seeding at boot.
func runStartupCleanup(db *database.DB, repos *Repositories, cfg *config.Config, encryptionKey []byte) {
	// Voice session identities are local to this process. Hold the same boundary on retry.
	cutoff := time.Now().UnixNano()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	for attempt := 1; attempt <= 3 && ctx.Err() == nil; attempt++ {
		if err := repos.VoiceMessage.RecoverBefore(ctx, cutoff); err != nil {
			log.Printf("[main] voice chat recovery attempt %d: %v", attempt, err)
			continue
		}
		break
	}
	cancel()

	// Fix empty-ID LiveKit instances
	{
		var emptyLK int
		if err := db.Conn.QueryRowContext(context.Background(),
			`SELECT COUNT(*) FROM livekit_instances WHERE id = ''`).Scan(&emptyLK); err != nil {
			log.Printf("[main] warning: failed to check empty-ID livekit instances: %v", err)
		}
		if emptyLK > 0 {
			var newLKID string
			if err := db.Conn.QueryRowContext(context.Background(),
				`SELECT lower(hex(randomblob(8)))`).Scan(&newLKID); err != nil {
				log.Printf("[main] warning: failed to generate new livekit ID: %v", err)
			} else {
				if _, err := db.Conn.ExecContext(context.Background(),
					`UPDATE livekit_instances SET id = ? WHERE id = ''`, newLKID); err != nil {
					log.Printf("[main] warning: failed to update empty-ID livekit instance: %v", err)
				}
				res, fixErr := db.Conn.ExecContext(context.Background(),
					`UPDATE servers SET livekit_instance_id = ? WHERE livekit_instance_id = ''`, newLKID)
				if fixErr != nil {
					log.Printf("[main] warning: failed to update server livekit refs: %v", fixErr)
				} else if aff, _ := res.RowsAffected(); aff > 0 {
					log.Printf("[main] fixed empty-ID livekit instance → %s (%d server refs updated)", newLKID, aff)
				}
			}
		}

		// Fix empty-ID servers
		var emptySrv int
		if err := db.Conn.QueryRowContext(context.Background(),
			`SELECT COUNT(*) FROM servers WHERE id = ''`).Scan(&emptySrv); err != nil {
			log.Printf("[main] warning: failed to check empty-ID servers: %v", err)
		}
		if emptySrv > 0 {
			cleanupTables := []string{"channels", "categories", "roles", "user_roles", "invites", "bans", "server_members"}
			for _, table := range cleanupTables {
				if _, err := db.Conn.ExecContext(context.Background(),
					fmt.Sprintf(`DELETE FROM %s WHERE server_id = ''`, table)); err != nil {
					log.Printf("[main] warning: failed to clean empty-ID from %s: %v", table, err)
				}
			}
			if _, err := db.Conn.ExecContext(context.Background(), `DELETE FROM servers WHERE id = ''`); err != nil {
				log.Printf("[main] warning: failed to delete empty-ID servers: %v", err)
			}
			log.Printf("[main] cleaned up %d empty-ID server(s) and related data", emptySrv)
		}
	}

	// Reset stale presence to offline
	{
		affected, resetErr := resetStoredStatuses(context.Background(), db.Conn)
		if resetErr != nil {
			log.Printf("[main] warning: failed to reset stale presence: %v", resetErr)
		} else if affected > 0 {
			log.Printf("[main] reset %d stale user status(es) to offline", affected)
		}
	}

	// Seed platform LiveKit instance
	if cfg.LiveKit.URL != "" && cfg.LiveKit.APIKey != "" && cfg.LiveKit.APISecret != "" {
		platformInstance, seedErr := repos.LiveKit.GetLeastLoadedPlatformInstance(context.Background())
		if seedErr != nil {
			encKey, encErr := crypto.Encrypt(cfg.LiveKit.APIKey, encryptionKey)
			if encErr != nil {
				log.Fatalf("[main] failed to encrypt platform livekit key: %v", encErr)
			}
			encSecret, encErr := crypto.Encrypt(cfg.LiveKit.APISecret, encryptionKey)
			if encErr != nil {
				log.Fatalf("[main] failed to encrypt platform livekit secret: %v", encErr)
			}

			platformInstance = &models.LiveKitInstance{
				URL:               cfg.LiveKit.URL,
				APIKey:            encKey,
				APISecret:         encSecret,
				IsPlatformManaged: true,
				ServerCount:       0,
			}
			if createErr := repos.LiveKit.Create(context.Background(), platformInstance); createErr != nil {
				log.Fatalf("[main] failed to seed platform livekit instance: %v", createErr)
			}
			log.Printf("[main] seeded platform LiveKit instance (url=%s, id=%s)", cfg.LiveKit.URL, platformInstance.ID)
		}

		result, linkErr := db.Conn.ExecContext(context.Background(),
			`UPDATE servers SET livekit_instance_id = ? WHERE livekit_instance_id IS NULL`,
			platformInstance.ID,
		)
		if linkErr != nil {
			log.Printf("[main] warning: failed to link orphan servers to platform livekit: %v", linkErr)
		} else if affected, _ := result.RowsAffected(); affected > 0 {
			log.Printf("[main] linked %d orphan server(s) to platform LiveKit instance", affected)
		}
	}
}

func registerFileEndpoint(
	mux *http.ServeMux,
	cfg *config.Config,
	signer *signedurl.Signer,
	authService services.AuthService,
	userRepo repository.UserRepository,
	fileACL *fileacl.Checker,
	fileLimiter *ratelimit.FileRateLimiter,
) {
	fileLocator := files.NewLocator(cfg.Upload.Dir, cfg.Upload.PublicURL)
	filesHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		escaped := r.URL.EscapedPath()
		after, found := strings.CutPrefix(escaped, files.URLPathPrefix+"/")
		if !found || after == "" {
			http.NotFound(w, r)
			return
		}
		signedPath := files.URLPathPrefix + "/" + after

		sigOK := signer.Verify(signedPath, r.URL.Query().Get("exp"), r.URL.Query().Get("sig")) == nil
		var userID string

		groupFile := strings.HasPrefix(r.URL.Path, files.URLPathPrefix+"/"+string(files.KindGroupDM)+"/")
		if !sigOK || groupFile {
			user, err := authorizeByJWT(r, signedPath, authService, userRepo, fileACL)
			if err != nil {
				if errors.Is(err, errFileAuthRejected) {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
				log.Printf("[files] authorization failed: %v", err)
				http.Error(w, "internal error", http.StatusInternalServerError)
				return
			}
			userID = user.ID
		}

		if ok, retry := fileLimiter.Allow(userID, clientip.LimitKey(r)); !ok {
			fileLimiter.HandleLimit(w, retry)
			return
		}

		disk, err := fileLocator.ResolveServePath(after)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		info, err := os.Stat(disk)
		if err != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}

		urlParts := strings.Split(after, "/")
		urlFilename := urlParts[len(urlParts)-1]

		contentType, disposition := files.ServeDisposition(disk, urlFilename)
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
		w.Header().Set("Vary", "Authorization, Cookie")
		if groupFile {
			w.Header().Set("Cache-Control", "private, no-store")
		} else {
			w.Header().Set("Cache-Control", "private, max-age=3600")
		}
		if disposition != "" {
			w.Header().Set("Content-Disposition", disposition)
		}
		f, err := os.Open(disk)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		http.ServeContent(w, r, "", info.ModTime(), f)
	})
	mux.Handle("GET "+files.URLPathPrefix+"/", filesHandler)

	// Landing page assets (video, screenshots) — public, no auth
	landingDir := cfg.Upload.Dir + "/../landing"
	landingHandler := http.StripPrefix("/static/landing/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "" || strings.Contains(r.URL.Path, "/") || strings.Contains(r.URL.Path, "\\") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		http.FileServer(http.Dir(landingDir)).ServeHTTP(w, r)
	}))
	mux.Handle("GET /static/landing/", landingHandler)
}

// initFrontendFS loads the embedded frontend. Returns false if no frontend is embedded.
func initFrontendFS() (fs.FS, bool) {
	frontendFS, err := fs.Sub(static.FrontendFS, "dist")
	if err != nil {
		log.Fatalf("[main] failed to access embedded frontend: %v", err)
	}

	hasFrontend := false
	if f, checkErr := frontendFS.(fs.ReadFileFS).ReadFile("index.html"); checkErr == nil && len(f) > 0 {
		hasFrontend = true
		log.Println("[main] embedded frontend detected, SPA serving enabled")
	} else {
		log.Println("[main] no embedded frontend, API-only mode (use Vite dev server for frontend)")
	}

	return frontendFS, hasFrontend
}

// cameraEffectPrefix holds the camera background runtime, in a folder named after its
// contents (client/vite.config.ts). It is megabytes and never changes under one name.
const cameraEffectPrefix = "camera-effects/"

// serveFrontendFile answers a path the client build has a file for and reports whether it did.
func serveFrontendFile(w http.ResponseWriter, r *http.Request, frontend fs.FS) bool {
	path := strings.TrimPrefix(r.URL.Path, "/")
	if path == "" {
		path = "index.html"
	}
	f, err := frontend.Open(path)
	if err != nil {
		return false
	}
	f.Close()
	if strings.HasPrefix(path, cameraEffectPrefix) {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.FileServer(http.FS(frontend)).ServeHTTP(w, r)
	return true
}

func initCORS(cfg *config.Config) (*cors.Cors, []string) {
	corsOrigins := []string{
		"http://localhost:3030",
		"http://localhost:1420",
		"capacitor://localhost", // iOS Capacitor WKWebView
		"ionic://localhost",     // iOS Capacitor (legacy scheme)
		"http://localhost",      // Android Capacitor WebView (legacy)
		"https://localhost",     // Android Capacitor WebView (Capacitor 6+)
	}
	if extra := os.Getenv("CORS_ORIGINS"); extra != "" {
		for _, origin := range strings.Split(extra, ",") {
			origin = strings.TrimSpace(origin)
			if origin != "" {
				corsOrigins = append(corsOrigins, origin)
			}
		}
	}
	log.Printf("[cors] allowed origins: %v", corsOrigins)
	return cors.New(cors.Options{
		AllowedOrigins:   corsOrigins,
		AllowedMethods:   []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowedHeaders:   []string{"Authorization", "Content-Type", "X-Client-Platform", "X-Client-Device"},
		AllowCredentials: true,
	}), corsOrigins
}

// newRootHandler is what the HTTP server serves: the client address is resolved before anything
// else runs, so every per-IP limit and session IP below sees the same answer.
func newRootHandler(trusted []netip.Prefix, app http.Handler) http.Handler {
	return clientip.NewResolver(trusted).Middleware(securityHeaders(app))
}

// securityHeaders wraps a handler with standard HTTP security headers.
// Applied to all responses (API + static + SPA).
func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "geolocation=()")
		next.ServeHTTP(w, r)
	})
}

// ─── Social Media Crawler OG Meta Tags ───

var invitePathRe = regexp.MustCompile(`^/invite/([a-f0-9]{16})$`)

var crawlerPatterns = []string{
	"whatsapp", "telegrambot", "twitterbot", "facebookexternalhit",
	"facebot", "linkedinbot", "slackbot", "discordbot",
	"googlebot", "bingbot",
}

func isCrawler(ua string) bool {
	lower := strings.ToLower(ua)
	for _, pattern := range crawlerPatterns {
		if strings.Contains(lower, pattern) {
			return true
		}
	}
	return false
}

// serveInviteOG returns OG meta tag HTML for /invite/{code} crawler requests.
// Social media crawlers can't execute JS, so we serve a minimal HTML with meta tags.
// Returns true if the response was written.
func serveInviteOG(w http.ResponseWriter, r *http.Request, inviteSvc services.InviteService, appURL string) bool {
	matches := invitePathRe.FindStringSubmatch(r.URL.Path)
	if matches == nil {
		return false
	}
	code := matches[1]
	keepOutOfSearch(w)

	preview, err := inviteSvc.GetPreview(r.Context(), code)
	if err != nil {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!DOCTYPE html><html><head>
<meta property="og:title" content="mqvi — Invite">
<meta property="og:description" content="This invite has expired or is invalid">
<meta property="og:site_name" content="mqvi">
</head><body></body></html>`)
		return true
	}

	title := html.EscapeString(preview.ServerName)
	description := fmt.Sprintf("%d members", preview.MemberCount)

	var imageURL string
	if preview.ServerIconURL != nil && *preview.ServerIconURL != "" {
		if appURL != "" {
			imageURL = appURL + *preview.ServerIconURL
		} else {
			imageURL = *preview.ServerIconURL
		}
	} else if appURL != "" {
		imageURL = appURL + "/mqvi-icon-256.png"
	}

	inviteURL := r.URL.Path
	if appURL != "" {
		inviteURL = appURL + r.URL.Path
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprintf(w, `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta property="og:type" content="website">
<meta property="og:site_name" content="mqvi">
<meta property="og:title" content="%s">
<meta property="og:description" content="%s">
<meta property="og:url" content="%s">`,
		title, description, html.EscapeString(inviteURL))

	if imageURL != "" {
		fmt.Fprintf(w, `
<meta property="og:image" content="%s">`, html.EscapeString(imageURL))
	}

	fmt.Fprintf(w, `
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="%s">
<meta name="twitter:description" content="%s">`,
		title, description)

	if imageURL != "" {
		fmt.Fprintf(w, `
<meta name="twitter:image" content="%s">`, html.EscapeString(imageURL))
	}

	fmt.Fprint(w, `
</head>
<body></body>
</html>`)

	return true
}

// errFileAuthRejected means no token presented is good for this file. A lookup that failed on the
// way is a different answer: a database hiccup must not turn every image into a 401.
var errFileAuthRejected = errors.New("file request not authorized")

func authorizeByJWT(
	r *http.Request,
	signedPath string,
	authService services.AuthService,
	userRepo repository.UserRepository,
	fileACL *fileacl.Checker,
) (*models.User, error) {
	for _, token := range readJWTTokens(r) {
		user, err := checkFileToken(r, token, signedPath, authService, userRepo, fileACL)
		if err == nil {
			return user, nil
		}
		if !errors.Is(err, errFileAuthRejected) {
			return nil, err
		}
	}
	return nil, errFileAuthRejected
}

func checkFileToken(
	r *http.Request,
	token, signedPath string,
	authService services.AuthService,
	userRepo repository.UserRepository,
	fileACL *fileacl.Checker,
) (*models.User, error) {
	user, err := fileUserFromToken(r, token, authService, userRepo)
	if err != nil {
		return nil, err
	}
	if err := fileACL.Check(r.Context(), user, signedPath); err != nil {
		if errors.Is(err, fileacl.ErrAccessDenied) {
			return nil, errFileAuthRejected
		}
		return nil, fmt.Errorf("checking file access: %w", err)
	}
	return user, nil
}

func fileUserFromToken(
	r *http.Request,
	token string,
	authService services.AuthService,
	userRepo repository.UserRepository,
) (*models.User, error) {
	claims, err := authService.ValidateFileToken(token)
	if err != nil {
		return nil, errFileAuthRejected
	}
	if err := authService.ValidateSession(r.Context(), claims); err != nil {
		if errors.Is(err, pkg.ErrUnauthorized) {
			return nil, errFileAuthRejected
		}
		return nil, fmt.Errorf("checking the file token's session: %w", err)
	}
	user, err := userRepo.GetActiveByID(r.Context(), claims.UserID)
	if err != nil {
		if errors.Is(err, pkg.ErrNotFound) {
			return nil, errFileAuthRejected
		}
		return nil, fmt.Errorf("loading the file token's user: %w", err)
	}
	if user == nil || user.DeletedAt != nil || user.IsPlatformBanned || claims.TokenVersion != user.TokenVersion {
		return nil, errFileAuthRejected
	}
	user.PasswordHash = ""
	return user, nil
}

func readJWTTokens(r *http.Request) []string {
	var tokens []string
	if c := authcookie.Read(r); c != "" {
		tokens = append(tokens, c)
	}
	const prefix = "Bearer "
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, prefix) {
		tokens = append(tokens, strings.TrimPrefix(auth, prefix))
	}
	return tokens
}
