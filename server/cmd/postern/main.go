package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/alerts"
	"github.com/Jonathan-A-White/postern/server/internal/api"
	"github.com/Jonathan-A-White/postern/server/internal/auth"
	"github.com/Jonathan-A-White/postern/server/internal/beads"
	"github.com/Jonathan-A-White/postern/server/internal/blobs"
	"github.com/Jonathan-A-White/postern/server/internal/chain"
	"github.com/Jonathan-A-White/postern/server/internal/config"
	"github.com/Jonathan-A-White/postern/server/internal/events"
	"github.com/Jonathan-A-White/postern/server/internal/hook"
	"github.com/Jonathan-A-White/postern/server/internal/ideasonly"
	"github.com/Jonathan-A-White/postern/server/internal/index"
	"github.com/Jonathan-A-White/postern/server/internal/jobs"
	"github.com/Jonathan-A-White/postern/server/internal/licence"
	"github.com/Jonathan-A-White/postern/server/internal/notify"
	"github.com/Jonathan-A-White/postern/server/internal/poller"
	"github.com/Jonathan-A-White/postern/server/internal/prompts"
	"github.com/Jonathan-A-White/postern/server/internal/push"
	"github.com/Jonathan-A-White/postern/server/internal/record"
	"github.com/Jonathan-A-White/postern/server/internal/register"
	"github.com/Jonathan-A-White/postern/server/internal/setup"
	"github.com/Jonathan-A-White/postern/server/internal/standby"
	"github.com/Jonathan-A-White/postern/server/internal/view"
	"github.com/Jonathan-A-White/postern/server/internal/woc"
)

// nonceTTL is how long a GET /api/challenge nonce may be used before it
// expires unconsumed. licenceCacheTTL is how long a key's licence check is
// cached before the chain is walked again. blobSweepInterval is how often
// the blob store is swept for expired attachments, beside the sweep run
// once at start.
const (
	nonceTTL          = 2 * time.Minute
	licenceCacheTTL   = 5 * time.Minute
	blobSweepInterval = time.Hour

	alertSweepInterval = time.Hour

	// licenceTxDir and licenceAnswersFile are what the licence walk keeps
	// under POSTERN_DATA: every transaction it fetched, and each key's last
	// answer.
	licenceTxDir       = "licence-txs"
	licenceAnswersFile = "licence-answers.json"

	// pollerRetriesFile is where the poller keeps, under POSTERN_DATA, the
	// transactions it has yet to fetch or store.
	pollerRetriesFile = "poller-retries.json"

	// pushStopWait is how long a backend told to stop waits for the pushes in
	// flight before it goes.
	pushStopWait = 5 * time.Second
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "watchdog":
			os.Exit(runWatchdog(os.Getenv, log.Printf))
		case "setup":
			os.Exit(setupMain(os.Args[2:]))
		case "keygen":
			os.Exit(runKeygen(os.Args[2:], os.Stdout, os.Stderr))
		case "rights":
			os.Exit(runRights(os.Args[2:], os.Getenv, os.Stdout, os.Stderr))
		}
	}

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		log.Fatalf("loading config: %v", err)
	}

	app, err := newApp(cfg)
	if err != nil {
		log.Fatal(err)
	}
	defer app.close()

	listener, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		log.Fatal(err)
	}
	told, done := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	context.AfterFunc(told, done) // a second signal ends the process at once

	log.Printf("postern server listening on %s (network=%s, anchor=%s, woc=%s)", cfg.Addr, cfg.Network, cfg.Anchor, cfg.WocBase)
	if err := serveUntilTold(told, listener, app, pushStopWait); err != nil {
		log.Fatal(err)
	}
}

// app is the assembled backend: its HTTP handler, the background loops
// start runs, stopNotify to end the hook runs and pushes once told to stop, and
// close to release the index.
type app struct {
	handler    http.Handler
	start      func(stop <-chan struct{})
	stopNotify func(limit time.Duration)
	close      func()
}

// serveUntilTold starts a's loops and serves it on listener until told is done.
// Then the listener and every connection close at once, a request in flight is
// cut, the loops are stopped, and the pushes in flight get limit to end.
func serveUntilTold(told context.Context, listener net.Listener, a *app, limit time.Duration) error {
	stop := make(chan struct{})
	a.start(stop)

	server := &http.Server{Handler: a.handler}
	failed := make(chan error, 1)
	go func() { failed <- server.Serve(listener) }()
	select {
	case err := <-failed:
		close(stop)
		return err
	case <-told.Done():
	}
	log.Printf("told to stop")
	server.Close()
	close(stop) // before the wait: what a loop stores now would get no push
	a.stopNotify(limit)
	return nil
}

// stopNotifying ends what a fan-out leaves running after it was told of a
// record: no hook starts another run, and the pushes in flight get limit to end.
func stopNotifying(hooks []*hook.Hook, sender *push.Sender) func(limit time.Duration) {
	return func(limit time.Duration) {
		for _, h := range hooks {
			h.Stop()
		}
		if !sender.Stop(limit) {
			log.Printf("stopping with a push still in flight after %s", limit)
		}
	}
}

// hooksIn is the hooks buildFanout put in fanout.
func hooksIn(fanout notify.Fanout) []*hook.Hook {
	var hooks []*hook.Hook
	for _, n := range fanout {
		if only, ok := n.(notify.Only); ok {
			if h, ok := only.Notifier.(*hook.Hook); ok {
				hooks = append(hooks, h)
			}
		}
	}
	return hooks
}

// newChain builds the chain the backend reads and broadcasts through. This is
// where another chain goes: return its chain.Chain here, and nothing else in
// the backend changes. Today it is WhatsOnChain (internal/woc).
func newChain(cfg config.Config) chain.Chain {
	return woc.NewClient(cfg.WocBase)
}

// newApp opens the stores and wires every part of the backend together:
// one notify.Fanout (web push, the event hub, the on-message hook, the
// on-grist hook) that both the poller and direct delivery tell about each
// newly indexed record. A grist for the mill wakes the on-grist hook, and no
// grist wakes the on-message hook (docs/protocol.md §19).
func newApp(cfg config.Config) (*app, error) {
	if cfg.RelayOnly {
		return newRelayOnlyApp(cfg), nil
	}
	store, err := index.Open(cfg.DataDir)
	if err != nil {
		return nil, fmt.Errorf("opening index: %w", err)
	}

	client := newChain(cfg)

	vapidKeys, err := push.LoadOrGenerateVAPIDKeys(cfg.DataDir, cfg.VAPIDPublicKey, cfg.VAPIDPrivateKey)
	if err != nil {
		store.Close()
		return nil, fmt.Errorf("loading VAPID keys: %w", err)
	}
	nonceKey, err := auth.LoadOrCreateNonceKey(cfg.DataDir)
	if err != nil {
		store.Close()
		return nil, fmt.Errorf("loading nonce key: %w", err)
	}
	pushStore, err := push.OpenStore(cfg.DataDir)
	if err != nil {
		store.Close()
		return nil, fmt.Errorf("opening push subscription store: %w", err)
	}
	sender := push.NewSender(vapidKeys, cfg.PushSubscriber, pushStore)

	blobStore, err := blobs.OpenStore(cfg.DataDir)
	if err != nil {
		store.Close()
		return nil, fmt.Errorf("opening blob store: %w", err)
	}

	promptStore, err := prompts.OpenStore(cfg.DataDir)
	if err != nil {
		store.Close()
		return nil, fmt.Errorf("opening prompt store: %w", err)
	}

	alertStore, err := alerts.OpenStore(cfg.DataDir)
	if err != nil {
		store.Close()
		return nil, fmt.Errorf("opening alerts store: %w", err)
	}

	var home *standby.Monitor
	if cfg.HomeCmd != "" {
		home = standby.New(cfg.HomeCmd)
		home.Check()
		log.Printf("home command: %s (standby=%v)", cfg.HomeCmd, home.Standby())
	}

	hub := events.NewHub()
	ideasStore, err := ideasonly.OpenStore(cfg.DataDir, ideasonly.WithPublish(func(key string, st ideasonly.Status) {
		hub.IdeasOnlyChanged(key, st.On, st.Until)
	}))
	if err != nil {
		store.Close()
		return nil, fmt.Errorf("opening ideas-only store: %w", err)
	}
	sender.WithIdeasOnly(ideasStore) // while a key is in Ideas only, its push is withheld (§25)
	fanout := buildFanout(cfg, home, sender, hub)
	if cfg.MillKey != "" {
		log.Printf("grist: mill %s, apps %v", cfg.MillKey, cfg.Apps)
	}
	viewFile := view.New(cfg.ViewFile)
	hooks := hooksIn(fanout)

	if cfg.IssuerKey == "" {
		log.Printf("warning: POSTERN_ISSUER_KEY is not set, so any mint naming a key in %s licenses it, self-minted or not", strings.Join(cfg.Collections, ", "))
	}
	collections := ruleCollections(cfg)
	siteIssuer, err := newSiteIssuer(cfg, client)
	if err != nil {
		store.Close()
		return nil, err
	}
	rule := licenceRule(cfg, collections, siteIssuer)
	// What the walk fetches and answers is kept in POSTERN_DATA, so a backend
	// swap starts from the last answer instead of a cold walk (mw-gq6.215).
	licenceChecker := auth.NewCachedChecker(licence.NewTxCache(client, filepath.Join(cfg.DataDir, licenceTxDir)), licenceCacheTTL,
		auth.WithRule(rule), auth.WithPersistence(filepath.Join(cfg.DataDir, licenceAnswersFile)))

	registration, err := newRegistration(cfg, siteIssuer)
	if err != nil {
		store.Close()
		return nil, err
	}

	chainPoller := poller.New(client, store, cfg.Anchor, poller.WithNotifier(fanout),
		poller.WithRetryFile(filepath.Join(cfg.DataDir, pollerRetriesFile)))

	handler := api.NewHandler(store, client, vapidKeys.PublicKey, pushStore, blobStore, auth.NewNonceStore(nonceTTL, auth.WithKey(nonceKey)), licenceChecker,
		api.WithNotifier(fanout),
		api.WithPollStatus(chainPoller.Status),
		api.WithEvents(hub, api.DefaultPingInterval),
		api.WithView(viewFile),
		api.WithBeads(beads.New(cfg.BeadCmd)),
		api.WithIdentity(cfg.MayorKey, cfg.Network),
		api.WithGrist(cfg.MillKey, cfg.Apps),
		api.WithCatalogue(cfg.Collections, cfg.AppCollections, cfg.IssuerKey),
		api.WithCORS(cfg.CORSOrigins),
		api.WithPrompts(promptStore),
		api.WithJobs(jobs.Open(cfg.DataDir)),
		api.WithIdeasOnly(ideasStore),
		api.WithRegistration(registration, cfg.RegisterIPHeader),
		api.WithAlerts(alertStore, api.RegisterFamilies(registration), alertPusher{sender}, cfg.AlertsDomain, string(cfg.AlertsSecret)),
	)

	start := func(stop <-chan struct{}) {
		if err := blobStore.Sweep(time.Now()); err != nil {
			log.Printf("sweeping blob store: %v", err)
		}
		go chainPoller.Run(stop)
		go runBlobSweep(blobStore, stop)
		go runAlertSweep(alertStore, stop)
		if cfg.MayorKey != "" {
			go licenceChecker.CachedCollections(cfg.MayorKey) // warm the Mayor's licence answer
		}
		if cfg.MillKey != "" {
			go noteMillLicence(licenceChecker, cfg.MillKey, cfg.Apps)
		}
		go home.Run(stop, standby.DefaultInterval)
		// A backend swapped inside a hook's debounce lost that run, so each hook
		// runs once at start, at home only: its command takes in whatever waits.
		if !home.Standby() {
			for _, h := range hooks {
				h.Trigger()
			}
		}
		if siteIssuer != nil {
			go siteIssuer.WarnIfLow(log.Printf) // 'site issuer low: <sats>', which the Mayor watches
		}
		ideasStore.Start()
		go func() { <-stop; ideasStore.Stop() }()
		if cfg.ViewFile != "" {
			go viewFile.Watch(stop, view.DefaultWatchInterval, hub.ViewChanged)
		}
	}

	return &app{handler: standby.Middleware(home, handler, standby.WithPeers(cfg.Peers)), start: start,
		stopNotify: stopNotifying(hooks, sender), close: func() { store.Close() }}, nil
}

// ruleCollections is the collections the licence rule walks: the cockpit's as
// configured, then the apps' sorted, so the rule is the same at every start
// and the answers kept under it are still its own after a restart.
func ruleCollections(cfg config.Config) []string {
	apps := make([]string, 0, len(cfg.Apps))
	for collection := range cfg.Apps {
		apps = append(apps, collection)
	}
	sort.Strings(apps)
	return append(append([]string{}, cfg.Collections...), apps...)
}

// licenceRule is what makes a mint count: the Governor's POSTERN_ISSUER_KEY
// and, when the site issuer is on, its public key too, so a device holding a
// licence registration issued passes the gated routes. Only the public half
// of the site key leaves newSiteIssuer. Without POSTERN_ISSUER_KEY the rule
// is the open one (any mint naming the holder counts, which a site-issued mint
// already does), and naming the site issuer would narrow it, so it stays open.
func licenceRule(cfg config.Config, collections []string, siteIssuer *register.Issuer) licence.Rule {
	rule := licence.Rule{Collections: collections, IssuerKey: cfg.IssuerKey}
	if siteIssuer != nil && cfg.IssuerKey != "" {
		rule.ExtraIssuerKeys = []string{siteIssuer.PublicKey()}
	}
	return rule
}

// newSiteIssuer is the site issuer POSTERN_SITE_ISSUER_KEY names, which
// signs the Lampas licences registration issues, or nil when it is unset
// (registration then answers 'licensed by hand: ask the Governor'). A key that
// is not a testnet WIF, or is the Governor's own issuer (POSTERN_ISSUER_KEY),
// is refused; no error or line names the key itself.
func newSiteIssuer(cfg config.Config, client chain.Chain) (*register.Issuer, error) {
	if cfg.SiteIssuerKey == "" {
		log.Printf("site issuer: POSTERN_SITE_ISSUER_KEY is not set, so registration answers 503 %q", register.ErrByHand.Error())
		return nil, nil
	}
	key, err := setup.ParseWIF(string(cfg.SiteIssuerKey))
	if err != nil {
		return nil, fmt.Errorf("POSTERN_SITE_ISSUER_KEY is not a testnet WIF private key (its value is not shown)")
	}
	issuer, err := register.NewIssuer(key, cfg.Anchor, client)
	if err != nil {
		return nil, err
	}
	if issuer.PublicKey() == cfg.IssuerKey {
		return nil, fmt.Errorf("POSTERN_SITE_ISSUER_KEY is the key POSTERN_ISSUER_KEY names; the site issuer has a key of its own")
	}
	log.Printf("site issuer: %s at %s (Lampas names it VITE_LAMPAS_SITE_ISSUER; fund the address)", issuer.PublicKey(), issuer.Address())
	return issuer, nil
}

// newRegistration opens Lampas self-registration (internal/register): its
// people and fingerprint key under POSTERN_DATA, and Twilio Verify when all
// three POSTERN_TWILIO_* names are set. Without them it is closed (start and
// confirm answer 503) and the rest of the backend is unaffected. siteIssuer
// licenses the devices it adds; without one it is licensed by hand.
func newRegistration(cfg config.Config, siteIssuer *register.Issuer) (*register.Service, error) {
	opts := []register.Option{
		register.WithLimits(cfg.RegisterStartsPerHour, cfg.RegisterConfirmsPerHour),
		register.WithSendLimits(0, 0, cfg.RegisterSendsPerHour),
	}
	if siteIssuer != nil {
		opts = append(opts, register.WithIssuer(siteIssuer))
	}
	if cfg.TwilioConfigured() {
		opts = append(opts, register.WithVerifier(register.NewTwilio(cfg.TwilioAccountSID, cfg.TwilioAuthToken, cfg.TwilioVerifySID)))
		if cfg.RegisterIPHeader == "" {
			log.Printf("warning: POSTERN_REGISTER_IP_HEADER is not set, so registration's per-IP limits count the connection's own address, which behind nginx is every caller at once: set it to the header nginx sets to the caller's address (X-Real-IP)")
		}
	} else {
		log.Printf("registration closed: set POSTERN_TWILIO_ACCOUNT_SID, POSTERN_TWILIO_AUTH_TOKEN and POSTERN_TWILIO_VERIFY_SID to open it")
	}
	svc, err := register.Open(cfg.DataDir, opts...)
	if err != nil {
		return nil, fmt.Errorf("opening registration: %w", err)
	}
	return svc, nil
}

// newRelayOnlyApp is the backend under POSTERN_RELAY_ONLY=1: it opens no
// store, reads and writes nothing under POSTERN_DATA, and starts no chain
// poll, indexer, push, hook or sweep. It only finds the home among
// POSTERN_PEERS and relays the send routes to it (standby.RelayOnly).
func newRelayOnlyApp(cfg config.Config) *app {
	if cfg.HomeCmd != "" {
		log.Printf("relay-only: POSTERN_HOME_CMD is set and is not run (%s)", cfg.HomeCmd)
	}
	finder := standby.NewFinder(cfg.Peers, cfg.PeerOrder)
	finder.Check()
	log.Printf("relay-only: peers %s", strings.Join(cfg.PeerOrder, ", "))
	return &app{
		handler:    standby.RelayOnly(finder, standby.WithPeers(cfg.Peers)),
		start:      func(stop <-chan struct{}) { go finder.Run(stop, standby.DefaultInterval) },
		stopNotify: func(time.Duration) {}, // nothing is notified
		close:      func() {},
	}
}

// buildFanout is the one fan-out for "a record was indexed": web push (silent
// while this host is in standby) for every record but talk, call, events and card, the event hub,
// the on-message hook when configured (which runs in standby too: mw decides
// what to apply) for every record but grist, talk, call, events and card, and the on-grist hook
// for grist addressed to the mill. A talk, call, events, card or card-update record reaches the hub
// only (docs/protocol.md §20-§22, §24), but for the Mayor's ring, which is pushed too (§21), an
// events record in the emergency lane (§22), and a talk answer from the Mayor's key (§20),
// which is pushed with no words so a backgrounded phone hears of it.
func buildFanout(cfg config.Config, home *standby.Monitor, pusher, hub notify.Notifier) notify.Fanout {
	fanout := notify.Fanout{notify.Only{Notifier: standby.Gate(home, pusher), Keep: func(rec index.Record) bool {
		return !isTalk(rec) || isRing(rec) || isEmergency(rec) || isTalkAnswer(rec, cfg.MayorKey)
	}}, hub}
	forMill := gristForMill(cfg.MillKey)
	if cfg.OnMessage != "" {
		fanout = append(fanout, notify.Only{Notifier: hook.New(cfg.OnMessage), Keep: func(rec index.Record) bool { return !isGrist(rec) && !isTalk(rec) }})
		log.Printf("on-message hook: %s", cfg.OnMessage)
	}
	if cfg.OnGrist != "" {
		fanout = append(fanout, notify.Only{Notifier: hook.New(cfg.OnGrist), Keep: forMill})
		log.Printf("on-grist hook: %s", cfg.OnGrist)
	}
	return fanout
}

// isGrist reports whether a record is a grist, to anyone (docs/protocol.md
// §19): the on-message hook runs for none of them.
func isGrist(rec index.Record) bool {
	env, err := record.ParseEnvelope(rec.Payload)
	return err == nil && env.Class == record.ClassGrist
}

// isTalk reports whether a record is a turn on the Talk line
// (docs/protocol.md §20), a call record (§21), an events batch (§22) or a live card or
// its update (§24): no push and no hook runs for one, but for a ring (isRing).
func isTalk(rec index.Record) bool {
	env, err := record.ParseEnvelope(rec.Payload)
	return err == nil && (env.Class == record.ClassTalk || env.Class == record.ClassCall || env.Class == record.ClassEvents ||
		env.Class == record.ClassCard || env.Class == record.ClassCardUpdate)
}

// isTalkAnswer reports whether a record is a turn on the Talk line from the Mayor's key to
// anyone else (docs/protocol.md §20): the Mayor's answer, the one talk record that is pushed.
// The Governor's own turns go to the Mayor and are never pushed; with no Mayor key configured
// no turn is an answer.
func isTalkAnswer(rec index.Record, mayorKey string) bool {
	env, err := record.ParseEnvelope(rec.Payload)
	return err == nil && mayorKey != "" && env.Class == record.ClassTalk &&
		strings.EqualFold(env.From, mayorKey) && !strings.EqualFold(env.To, mayorKey)
}

// isEmergency reports whether a record is an events record in the emergency lane
// (docs/protocol.md §22): the one events record that is pushed.
func isEmergency(rec index.Record) bool {
	env, err := record.ParseEnvelope(rec.Payload)
	return err == nil && env.Class == record.ClassEvents && env.Lane == record.LaneEmergency
}

// isRing reports whether a record is the Mayor's call-back (docs/protocol.md §21), a
// call record whose clear role is "ring": the one call record that is pushed.
func isRing(rec index.Record) bool {
	env, err := record.ParseEnvelope(rec.Payload)
	return err == nil && env.Class == record.ClassCall && env.Role == record.RoleRing
}

// gristForMill reports whether a record is a grist addressed to millKey
// (docs/protocol.md §19); with no mill key, nothing is.
func gristForMill(millKey string) func(rec index.Record) bool {
	return func(rec index.Record) bool {
		if millKey == "" {
			return false
		}
		env, err := record.ParseEnvelope(rec.Payload)
		return err == nil && env.Class == record.ClassGrist && strings.EqualFold(env.To, millKey)
	}
}

// noteMillLicence logs one line if the mill key also holds a cockpit licence
// on the chain: the backend ignores it, a mill key gets the mill's rights and
// never the cockpit's (docs/protocol.md §19). A licence it cannot check is
// not worth a line.
func noteMillLicence(checker auth.LicenceChecker, millKey string, apps map[string]string) {
	cockpit := false
	if named, ok := checker.(auth.CollectionChecker); ok {
		collections, err := named.HeldCollections(millKey)
		if err != nil {
			return
		}
		for _, collection := range collections {
			if _, isApp := apps[collection]; !isApp {
				cockpit = true
			}
		}
	} else if held, err := checker.Held(millKey); err == nil {
		cockpit = held
	}
	if cockpit {
		log.Printf("warning: the mill key %s also holds a cockpit licence; it is a mill key only and gets no cockpit rights", millKey)
	}
}

// alertPusher pushes a new alert in its own goroutine, so a slow push service
// never holds up the receiver's POST; a failure is logged. A stopping backend
// waits for it as for any push.
type alertPusher struct{ sender *push.Sender }

func (p alertPusher) NotifyAlert(keys []string, ts int64, facts push.AlertFacts) (int, error) {
	started := p.sender.Start(func() {
		if _, err := p.sender.NotifyAlert(keys, ts, facts); err != nil {
			log.Printf("push of a new alert: %v", err)
		}
	})
	if !started {
		log.Printf("push of a new alert: not sent, the backend is stopping")
	}
	return 0, nil
}

// runAlertSweep drops alerts past their 30 days on alertSweepInterval, once at
// start and then until stop is closed.
func runAlertSweep(store *alerts.Store, stop <-chan struct{}) {
	ticker := time.NewTicker(alertSweepInterval)
	defer ticker.Stop()
	for {
		if _, err := store.Sweep(); err != nil {
			log.Printf("sweeping alerts: %v", err)
		}
		select {
		case <-stop:
			return
		case <-ticker.C:
		}
	}
}

// runBlobSweep runs store.Sweep on blobSweepInterval until stop is closed
// (an initial sweep already ran once at start, before this goroutine
// starts).
func runBlobSweep(store *blobs.Store, stop <-chan struct{}) {
	ticker := time.NewTicker(blobSweepInterval)
	defer ticker.Stop()

	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			if err := store.Sweep(time.Now()); err != nil {
				log.Printf("sweeping blob store: %v", err)
			}
		}
	}
}
