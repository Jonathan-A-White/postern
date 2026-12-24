package main

import (
	"bytes"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/api"
	"github.com/Jonathan-A-White/postern/server/internal/auth"
	"github.com/Jonathan-A-White/postern/server/internal/blobs"
	"github.com/Jonathan-A-White/postern/server/internal/config"
	"github.com/Jonathan-A-White/postern/server/internal/events"
	"github.com/Jonathan-A-White/postern/server/internal/ideasonly"
	"github.com/Jonathan-A-White/postern/server/internal/index"
	"github.com/Jonathan-A-White/postern/server/internal/push"
	"github.com/Jonathan-A-White/postern/server/internal/setup"
	"github.com/Jonathan-A-White/postern/server/internal/standby"
	"github.com/Jonathan-A-White/postern/server/internal/woc"
	webpush "github.com/SherClockHolmes/webpush-go"
)

// stubChecker is a LicenceChecker test double that never touches a chain.
type stubChecker struct{ held bool }

func (c *stubChecker) Held(pubKeyHex string) (bool, error) { return c.held, nil }

func TestHealthz(t *testing.T) {
	store, err := index.Open(t.TempDir())
	if err != nil {
		t.Fatalf("index.Open: %v", err)
	}
	defer store.Close()
	client := woc.NewClient("http://unused.invalid")
	pushStore, err := push.OpenStore(t.TempDir())
	if err != nil {
		t.Fatalf("push.OpenStore: %v", err)
	}
	blobStore, err := blobs.OpenStore(t.TempDir())
	if err != nil {
		t.Fatalf("blobs.OpenStore: %v", err)
	}

	nonces := auth.NewNonceStore(time.Minute, auth.WithClock(steadyClock()))
	server := httptest.NewServer(api.NewHandler(store, client, "test-vapid-public-key", pushStore, blobStore, nonces, &stubChecker{held: true}))
	defer server.Close()

	resp, err := http.Get(server.URL + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want %d", resp.StatusCode, http.StatusOK)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("reading body: %v", err)
	}

	if !strings.Contains(string(body), `"ok":true`) || !strings.Contains(string(body), `"commit":"`) {
		t.Fatalf("body = %q, want JSON with ok true and a commit", string(body))
	}
}

func TestAppServesTheV2RoutesBehindTheLicenceProof(t *testing.T) {
	cfg, err := config.Load(func(key string) string {
		return map[string]string{
			"POSTERN_ANCHOR":     "mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5",
			"POSTERN_DATA":       t.TempDir(),
			"POSTERN_WOC_BASE":   "http://unused.invalid",
			"POSTERN_ON_MESSAGE": "true",
			"POSTERN_BEAD_CMD":   "mw postern bead",
			"POSTERN_VIEW_FILE":  "/nonexistent/postern-view.txt",
		}[key]
	})
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	app, err := newApp(cfg)
	if err != nil {
		t.Fatalf("newApp: %v", err)
	}
	defer app.close()
	server := httptest.NewServer(app.handler)
	defer server.Close()

	for _, route := range []struct{ method, path string }{
		{http.MethodPost, "/api/messages"},
		{http.MethodGet, "/api/events"},
		{http.MethodGet, "/api/view"},
		{http.MethodGet, "/api/beads/mw-abc"},
		{http.MethodGet, "/api/me"},
		{http.MethodGet, "/api/prompts"},
		{http.MethodGet, "/api/prompts/sweep"},
		{http.MethodPut, "/api/prompts/sweep"},
		{http.MethodDelete, "/api/prompts/sweep"},
		{http.MethodGet, "/api/jobs"},
		{http.MethodGet, "/api/jobs/pantry-count"},
	} {
		req, _ := http.NewRequest(route.method, server.URL+route.path, nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", route.method, route.path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("%s %s = %d, want 401 (routed, and behind the licence proof)", route.method, route.path, resp.StatusCode)
		}
	}
}

// standbyApp builds the app with POSTERN_HOME_CMD set to homeCmd.
func standbyApp(t *testing.T, homeCmd string) *httptest.Server {
	t.Helper()
	server, _ := standbyAppWith(t, homeCmd, nil)
	return server
}

// standbyAppWith is standbyApp with more environment; it also answers the
// data directory the index lives in.
func standbyAppWith(t *testing.T, homeCmd string, more map[string]string) (*httptest.Server, string) {
	t.Helper()
	dataDir := t.TempDir()
	env := map[string]string{
		"POSTERN_ANCHOR":    "mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5",
		"POSTERN_DATA":      dataDir,
		"POSTERN_WOC_BASE":  "http://unused.invalid",
		"POSTERN_VIEW_FILE": "/nonexistent/postern-view.txt",
		"POSTERN_HOME_CMD":  homeCmd,
	}
	for k, v := range more {
		env[k] = v
	}
	cfg, err := config.Load(func(key string) string { return env[key] })
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	app, err := newApp(cfg)
	if err != nil {
		t.Fatalf("newApp: %v", err)
	}
	t.Cleanup(app.close)
	server := httptest.NewServer(app.handler)
	t.Cleanup(server.Close)
	return server, dataDir
}

func get(t *testing.T, url string) (int, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatalf("GET %s: %v", url, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(body)
}

func TestAppInStandbyAnswers503ExceptHealthzAndTheSendRoutes(t *testing.T) {
	server := standbyApp(t, "echo desktop; exit 1")

	code, body := get(t, server.URL+"/api/view")
	if code != http.StatusServiceUnavailable || !strings.Contains(body, `"standby":true`) || !strings.Contains(body, `"home":"desktop"`) {
		t.Fatalf("GET /api/view = %d %q, want 503 with standby true and the home", code, body)
	}
	code, body = get(t, server.URL+"/healthz")
	if code != http.StatusOK || !strings.Contains(body, `"standby":true`) || !strings.Contains(body, `"commit":"`) {
		t.Fatalf("GET /healthz = %d %q, want 200 with standby true and a commit", code, body)
	}
	if code, _ = get(t, server.URL+"/api/challenge"); code != http.StatusOK {
		t.Fatalf("GET /api/challenge = %d, want 200 (a send needs it)", code)
	}
	// A send route is routed as usual: behind the licence proof, so 401.
	resp, err := http.Post(server.URL+"/api/broadcast", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("POST /api/broadcast = %d, want 401 (not 503)", resp.StatusCode)
	}
}

func TestAppAtHomeBehavesAsBefore(t *testing.T) {
	server := standbyApp(t, "exit 0")
	if code, body := get(t, server.URL+"/healthz"); code != http.StatusOK || !strings.Contains(body, `"ok":true`) || !strings.Contains(body, `"standby":false`) {
		t.Fatalf("GET /healthz = %d %q, want 200 ok, standby false", code, body)
	}
	if code, _ := get(t, server.URL+"/api/view"); code != http.StatusUnauthorized {
		t.Fatalf("GET /api/view = %d, want 401", code)
	}
}

// recordingNotifier counts the records it is told about.
type recordingNotifier struct{ n atomic.Int32 }

func (r *recordingNotifier) RecordIndexed(index.Record) { r.n.Add(1) }

func TestStandbyPushesNothingButTheHookStillRuns(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "hook-ran")
	cfg := config.Config{OnMessage: "touch " + marker, HomeCmd: "exit 1"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push := &recordingNotifier{}

	buildFanout(cfg, mon, push, events.NewHub()).RecordIndexed(index.Record{TxID: "direct:ab"})

	deadline := time.Now().Add(10 * time.Second)
	for {
		if _, err := os.Stat(marker); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the on-message hook did not run in standby")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d records in standby, want 0", push.n.Load())
	}
}

func TestAtHomePushIsSent(t *testing.T) {
	cfg := config.Config{HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push := &recordingNotifier{}
	buildFanout(cfg, mon, push, events.NewHub()).RecordIndexed(index.Record{TxID: "direct:ab"})
	if push.n.Load() != 1 {
		t.Fatalf("push was told about %d records at home, want 1", push.n.Load())
	}
}

func TestGristForTheMillPicksOnlyGristAddressedToTheMill(t *testing.T) {
	const mill = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const other = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	payload := func(class, to string) index.Record {
		return index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"` + class + `","to":"` + to + `","from":"` + other + `","ts":1,"ct":"x"}`)}
	}
	forMill := gristForMill(mill)
	for _, tc := range []struct {
		name string
		rec  index.Record
		want bool
	}{
		{"grist to the mill", payload("grist", mill), true},
		{"grist to the mill, upper-cased", payload("grist", "034F355BDCB7CC0AF728EF3CCEB9615D90684BB5B2CA5F859AB0F0B704075871AA"), true},
		{"a grist answer to an app", payload("grist", other), false},
		{"a message to the mill", payload("message", mill), false},
		{"a record with no envelope", index.Record{}, false},
	} {
		if got := forMill(tc.rec); got != tc.want {
			t.Fatalf("%s: gristForMill = %v, want %v", tc.name, got, tc.want)
		}
	}
	if gristForMill("")(payload("grist", mill)) {
		t.Fatal("with no mill key, nothing is grist for the mill")
	}
}

func TestAppServesGristRoutesAndCORS(t *testing.T) {
	cfg, err := config.Load(func(key string) string {
		return map[string]string{
			"POSTERN_ANCHOR":       "mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5",
			"POSTERN_DATA":         t.TempDir(),
			"POSTERN_WOC_BASE":     "http://unused.invalid",
			"POSTERN_MILL_KEY":     "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa",
			"POSTERN_APPS":         "cairn=cairn",
			"POSTERN_ON_GRIST":     "true",
			"POSTERN_CORS_ORIGINS": "https://jonathan-a-white.github.io",
		}[key]
	})
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	app, err := newApp(cfg)
	if err != nil {
		t.Fatalf("newApp: %v", err)
	}
	defer app.close()
	server := httptest.NewServer(app.handler)
	defer server.Close()

	del, _ := http.NewRequest(http.MethodDelete, server.URL+"/api/blobs/"+strings.Repeat("a", 64), nil)
	resp, err := http.DefaultClient.Do(del)
	if err != nil {
		t.Fatalf("DELETE /api/blobs: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("DELETE /api/blobs/{hash} = %d, want 401 (routed, and behind the licence proof)", resp.StatusCode)
	}

	preflight, _ := http.NewRequest(http.MethodOptions, server.URL+"/api/messages", nil)
	preflight.Header.Set("Origin", "https://jonathan-a-white.github.io")
	preflight.Header.Set("Access-Control-Request-Method", "POST")
	resp, err = http.DefaultClient.Do(preflight)
	if err != nil {
		t.Fatalf("preflight: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent || resp.Header.Get("Access-Control-Allow-Origin") == "" {
		t.Fatalf("preflight = %d %v, want 204 with CORS headers", resp.StatusCode, resp.Header)
	}
}

func TestFanoutSendsGristForTheMillToTheOnGristHookOnly(t *testing.T) {
	const mill = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const other = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()
	onMessage, onGrist := filepath.Join(dir, "on-message"), filepath.Join(dir, "on-grist")
	cfg := config.Config{MillKey: mill, OnMessage: "echo x >> " + onMessage, OnGrist: "echo x >> " + onGrist, HomeCmd: "exit 1"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	fanout := buildFanout(cfg, mon, &recordingNotifier{}, events.NewHub())

	fanout.RecordIndexed(index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"grist","to":"` + mill + `","from":"` + other + `","ts":1,"ct":"x"}`)})
	fanout.RecordIndexed(index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"message","to":"` + other + `","from":"` + other + `","ts":1,"ct":"x"}`)})

	lines := func(path string) int {
		b, _ := os.ReadFile(path)
		return strings.Count(string(b), "x")
	}
	deadline := time.Now().Add(10 * time.Second)
	for lines(onMessage) < 1 || lines(onGrist) < 1 {
		if time.Now().After(deadline) {
			t.Fatalf("hooks ran on-message %d, on-grist %d times, want 1 each (in standby too)", lines(onMessage), lines(onGrist))
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(200 * time.Millisecond)
	if lines(onMessage) != 1 || lines(onGrist) != 1 {
		t.Fatalf("hooks ran on-message %d, on-grist %d times, want 1 each", lines(onMessage), lines(onGrist))
	}
}

func TestOnMessageHookSkipsEveryGristRecord(t *testing.T) {
	const mill = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const other = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()
	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MillKey: mill, OnMessage: "echo x >> " + onMessage}
	fanout := buildFanout(cfg, nil, &recordingNotifier{}, events.NewHub())
	envelope := func(class, to string) index.Record {
		return index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"` + class + `","to":"` + to + `","from":"` + other + `","ts":1,"ct":"x"}`)}
	}

	fanout.RecordIndexed(envelope("grist", mill))
	fanout.RecordIndexed(envelope("grist", other)) // the mill's answer to an app
	time.Sleep(300 * time.Millisecond)
	fanout.RecordIndexed(envelope("message", other))

	lines := func() int {
		b, _ := os.ReadFile(onMessage)
		return strings.Count(string(b), "x")
	}
	deadline := time.Now().Add(10 * time.Second)
	for lines() < 1 {
		if time.Now().After(deadline) {
			t.Fatal("the on-message hook never ran for a plain message")
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	if lines() != 1 {
		t.Fatalf("the on-message hook ran %d times, want 1 (the message only, no grist)", lines())
	}
}

func TestATalkRecordReachesTheHubOnlyNoPushNoHook(t *testing.T) {
	const mayor = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()
	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MayorKey: mayor, OnMessage: "echo x >> " + onMessage, HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push, hub := &recordingNotifier{}, &recordingNotifier{}
	fanout := buildFanout(cfg, mon, push, hub)
	envelope := func(class string) index.Record {
		return index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"` + class + `","to":"` + mayor + `","from":"` + governor + `","ts":1,"ct":"x"}`)}
	}

	fanout.RecordIndexed(envelope("talk"))
	time.Sleep(300 * time.Millisecond)
	if hub.n.Load() != 1 {
		t.Fatalf("the hub was told about %d talk records, want 1", hub.n.Load())
	}
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d talk records, want 0", push.n.Load())
	}
	fanout.RecordIndexed(envelope("message"))

	lines := func() int {
		b, _ := os.ReadFile(onMessage)
		return strings.Count(string(b), "x")
	}
	deadline := time.Now().Add(10 * time.Second)
	for lines() < 1 {
		if time.Now().After(deadline) {
			t.Fatal("the on-message hook never ran for a plain message")
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	if lines() != 1 {
		t.Fatalf("the on-message hook ran %d times, want 1 (the message only, no talk)", lines())
	}
	if push.n.Load() != 1 {
		t.Fatalf("push was told about %d records, want 1 (the message only, no talk)", push.n.Load())
	}
}

// A call request (docs/protocol.md §21) reaches the hub only: the Mayor's wait
// reads it, so nothing is pushed and no hook runs.
func TestACallRecordReachesTheHubOnlyNoPushNoHook(t *testing.T) {
	const mayor = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()
	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MayorKey: mayor, OnMessage: "echo x >> " + onMessage, HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push, hub := &recordingNotifier{}, &recordingNotifier{}
	fanout := buildFanout(cfg, mon, push, hub)
	call := index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"call","to":"` + mayor + `","from":"` + governor + `","ts":1,"ct":"x"}`)}

	fanout.RecordIndexed(call)
	time.Sleep(500 * time.Millisecond)
	if hub.n.Load() != 1 {
		t.Fatalf("the hub was told about %d call records, want 1", hub.n.Load())
	}
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d call records, want 0", push.n.Load())
	}
	if b, _ := os.ReadFile(onMessage); len(b) != 0 {
		t.Fatalf("the on-message hook ran for a call record: %q", b)
	}
}

// An events record (docs/protocol.md §22) reaches the hub only: the Governor's
// phone reads it off the stream, so nothing is pushed and no hook runs.
func TestAnEventsRecordReachesTheHubOnlyNoPushNoHook(t *testing.T) {
	const mayor = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()
	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MayorKey: mayor, OnMessage: "echo x >> " + onMessage, HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push, hub := &recordingNotifier{}, &recordingNotifier{}
	fanout := buildFanout(cfg, mon, push, hub)
	events := index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"events","to":"` + governor + `","from":"` + mayor + `","ts":1,"ct":"x"}`)}

	fanout.RecordIndexed(events)
	time.Sleep(500 * time.Millisecond)
	if hub.n.Load() != 1 {
		t.Fatalf("the hub was told about %d events records, want 1", hub.n.Load())
	}
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d events records, want 0", push.n.Load())
	}
	if b, _ := os.ReadFile(onMessage); len(b) != 0 {
		t.Fatalf("the on-message hook ran for an events record: %q", b)
	}
}

// A card or card-update record (docs/protocol.md §24) reaches the hub only: it is evented,
// never pushed, and no hook runs.
func TestACardAndACardUpdateReachTheHubOnlyNoPushNoHook(t *testing.T) {
	const mayor = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()
	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MayorKey: mayor, OnMessage: "echo x >> " + onMessage, HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push, hub := &recordingNotifier{}, &recordingNotifier{}
	fanout := buildFanout(cfg, mon, push, hub)

	for _, class := range []string{"card", "card-update"} {
		fanout.RecordIndexed(index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"` + class + `","to":"` + governor + `","from":"` + mayor + `","ts":1,"ct":"x"}`)})
	}
	time.Sleep(500 * time.Millisecond)
	if hub.n.Load() != 2 {
		t.Fatalf("the hub was told about %d card records, want 2", hub.n.Load())
	}
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d card records, want 0", push.n.Load())
	}
	if b, _ := os.ReadFile(onMessage); len(b) != 0 {
		t.Fatalf("the on-message hook ran for a card record: %q", b)
	}
}

// An emergency events record (docs/protocol.md §22) is pushed as well as streamed, whose
// clear lane says so; a normal one still reaches the hub only. The hook runs for neither.
func TestAnEmergencyEventsRecordIsPushedAndANormalOneIsNot(t *testing.T) {
	const mayor = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()
	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MayorKey: mayor, OnMessage: "echo x >> " + onMessage, HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push, hub := &recordingNotifier{}, &recordingNotifier{}
	fanout := buildFanout(cfg, mon, push, hub)
	events := func(lane string) index.Record {
		return index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"events","lane":"` + lane + `","to":"` + governor + `","from":"` + mayor + `","ts":1,"ct":"x"}`)}
	}

	fanout.RecordIndexed(events("normal"))
	time.Sleep(500 * time.Millisecond)
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d normal events records, want 0", push.n.Load())
	}
	fanout.RecordIndexed(events("emergency"))
	time.Sleep(500 * time.Millisecond)
	if push.n.Load() != 1 {
		t.Fatalf("push was told about %d records after an emergency, want 1", push.n.Load())
	}
	if hub.n.Load() != 2 {
		t.Fatalf("the hub was told about %d events records, want 2", hub.n.Load())
	}
	if b, _ := os.ReadFile(onMessage); len(b) != 0 {
		t.Fatalf("the on-message hook ran for an events record: %q", b)
	}
}

func TestStartupNotesAMillKeyThatAlsoHoldsACockpitLicence(t *testing.T) {
	const mill = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	logged := func(held bool) string {
		var out bytes.Buffer
		log.SetOutput(&out)
		defer log.SetOutput(os.Stderr)
		noteMillLicence(&stubChecker{held: held}, mill, nil)
		return out.String()
	}
	if got := logged(true); strings.Count(got, "\n") != 1 || !strings.Contains(got, "mill key") || !strings.Contains(got, "cockpit") {
		t.Fatalf("logged %q, want one line saying the mill key holds a cockpit licence and gets no cockpit rights", got)
	}
	if got := logged(false); got != "" {
		t.Fatalf("logged %q for a mill key holding no licence, want nothing", got)
	}
}

func TestStartingWithoutANonceKeyCreatesOneAndARestartReusesIt(t *testing.T) {
	dir := t.TempDir()
	start := func() {
		cfg := config.Config{DataDir: dir, HomeCmd: "exit 0"}
		app, err := newApp(cfg)
		if err != nil {
			t.Fatalf("newApp: %v", err)
		}
		app.close()
	}
	path := filepath.Join(dir, auth.NonceKeyFile)

	start()
	first, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("no nonce key after start: %v", err)
	}
	info, _ := os.Stat(path)
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("nonce key mode = %o, want 600", info.Mode().Perm())
	}

	start()
	second, _ := os.ReadFile(path)
	if !bytes.Equal(first, second) {
		t.Fatal("a restart replaced the nonce key")
	}
}

// captureLog sends the standard logger's output to the returned function's
// string for the rest of the test.
func captureLog(t *testing.T) func() string {
	t.Helper()
	var buf bytes.Buffer
	var mu sync.Mutex
	log.SetOutput(writerFunc(func(p []byte) (int, error) {
		mu.Lock()
		defer mu.Unlock()
		return buf.Write(p)
	}))
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return func() string {
		mu.Lock()
		defer mu.Unlock()
		return buf.String()
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

// homeBackend is a stand-in for the home's postern: it answers every request
// 418 (a status the real backend never gives) and keeps what it was sent.
func homeBackend(t *testing.T) (*httptest.Server, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("X-Test")+" "+string(b))
		mu.Unlock()
		w.WriteHeader(http.StatusTeapot)
		io.WriteString(w, "the home's answer")
	}))
	t.Cleanup(srv.Close)
	return srv, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), seen...)
	}
}

func post(t *testing.T, url, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest("POST", url, strings.NewReader(body))
	req.Header.Set("X-Test", "hdr")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", url, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// indexEmpty reports that nothing was written to the index in dataDir.
func indexEmpty(t *testing.T, dataDir string) bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dataDir, "postern-index.jsonl"))
	return err != nil || len(bytes.TrimSpace(b)) == 0
}

func TestStandbyRelaysSendsToTheHomesBackend(t *testing.T) {
	home, seen := homeBackend(t)
	server, dataDir := standbyAppWith(t, "echo laptop; exit 1", map[string]string{"POSTERN_PEERS": "laptop=" + home.URL})

	code, body := post(t, server.URL+"/api/messages?a=b", `{"m":1}`)
	if code != http.StatusTeapot || body != "the home's answer" {
		t.Fatalf("POST /api/messages = %d %q, want the home's 418 answer", code, body)
	}
	code, body = get(t, server.URL+"/api/challenge")
	if code != http.StatusTeapot || body != "the home's answer" {
		t.Fatalf("GET /api/challenge = %d %q, want the home's 418 answer", code, body)
	}
	got := seen()
	if len(got) != 2 || got[0] != `POST /api/messages?a=b hdr {"m":1}` || got[1] != "GET /api/challenge  " {
		t.Fatalf("the home saw %q", got)
	}
	if !indexEmpty(t, dataDir) {
		t.Fatal("the standby's own index was written")
	}
	// The other /api routes and /healthz are as in standby without peers.
	if code, _ := get(t, server.URL+"/api/view"); code != http.StatusServiceUnavailable {
		t.Fatalf("GET /api/view = %d, want 503", code)
	}
	if len(seen()) != 2 {
		t.Fatal("a non-send route reached the home")
	}
}

func TestStandbyServesSendsItselfWhenTheHomeIsUnreachable(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	dead := l.Addr().String()
	l.Close()
	server, _ := standbyAppWith(t, "echo laptop; exit 1", map[string]string{"POSTERN_PEERS": "laptop=http://" + dead})

	if code, _ := get(t, server.URL+"/api/challenge"); code != http.StatusOK {
		t.Fatalf("GET /api/challenge = %d, want 200 from the standby itself", code)
	}
	if code, _ := post(t, server.URL+"/api/broadcast", "{}"); code != http.StatusUnauthorized {
		t.Fatalf("POST /api/broadcast = %d, want 401 from the standby itself", code)
	}
}

func TestStandbyWithNoPeersServesSendsItselfAndLogsOnce(t *testing.T) {
	logged := captureLog(t)
	server, _ := standbyAppWith(t, "echo laptop; exit 1", nil)
	for i := 0; i < 2; i++ {
		if code, _ := get(t, server.URL+"/api/challenge"); code != http.StatusOK {
			t.Fatalf("GET /api/challenge = %d, want 200", code)
		}
	}
	if n := strings.Count(logged(), "POSTERN_PEERS"); n != 1 {
		t.Fatalf("log lines naming POSTERN_PEERS = %d, want 1: %q", n, logged())
	}
}

func TestStandbyDoesNotServeASendTheHomeFailedMidRequest(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				c.Read(make([]byte, 4096))
				c.Close()
			}()
		}
	}()
	server, dataDir := standbyAppWith(t, "echo laptop; exit 1", map[string]string{"POSTERN_PEERS": "laptop=http://" + l.Addr().String()})
	if code, _ := post(t, server.URL+"/api/messages", `{"m":1}`); code != http.StatusBadGateway {
		t.Fatalf("POST /api/messages = %d, want 502 (not served here)", code)
	}
	if !indexEmpty(t, dataDir) {
		t.Fatal("the standby's own index was written")
	}
}

func TestAppAtHomeIgnoresPeers(t *testing.T) {
	home, seen := homeBackend(t)
	server, _ := standbyAppWith(t, "exit 0", map[string]string{"POSTERN_PEERS": "laptop=" + home.URL})
	if code, _ := get(t, server.URL+"/api/challenge"); code != http.StatusOK {
		t.Fatalf("GET /api/challenge = %d, want 200 served here", code)
	}
	if code, _ := post(t, server.URL+"/api/broadcast", "{}"); code != http.StatusUnauthorized {
		t.Fatalf("POST /api/broadcast = %d, want 401 served here", code)
	}
	if len(seen()) != 0 {
		t.Fatalf("the peer saw %q at home", seen())
	}
}

func TestFanoutPushesARingButNotARequestOrATalkTurn(t *testing.T) {
	const gov = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const mayor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	push := &txidNotifier{}
	fanout := buildFanout(config.Config{}, nil, push, events.NewHub())
	record := func(class, role string) index.Record {
		extra := ""
		if role != "" {
			extra = `,"role":"` + role + `"`
		}
		return index.Record{TxID: "direct:" + class + role, Payload: []byte(`{"v":1,"kind":"msg","class":"` + class + `"` + extra + `,"to":"` + gov + `","from":"` + mayor + `","ts":1,"ct":"x"}`)}
	}
	fanout.RecordIndexed(record("call", "request"))
	fanout.RecordIndexed(record("talk", ""))
	fanout.RecordIndexed(record("call", "ring"))
	if got := push.txids; len(got) != 1 || got[0] != "direct:callring" {
		t.Fatalf("pushed %v, want only the ring", got)
	}
}

// txidNotifier remembers the txid of every record it is told about.
type txidNotifier struct{ txids []string }

func (r *txidNotifier) RecordIndexed(rec index.Record) { r.txids = append(r.txids, rec.TxID) }

// A talk ANSWER (docs/protocol.md §20), a talk record signed by the Mayor's key to anyone
// else, is pushed so a backgrounded phone hears of it; the Governor's own turn and every
// other talk record are not. The hub hears of all of them, and no hook runs for any.
func TestATalkAnswerIsPushedAndNoOtherTalkRecordIs(t *testing.T) {
	const mayor = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	const stranger = "02" + "1111111111111111111111111111111111111111111111111111111111111111"
	dir := t.TempDir()
	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MayorKey: mayor, OnMessage: "echo x >> " + onMessage, HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push, hub := &recordingNotifier{}, &recordingNotifier{}
	fanout := buildFanout(cfg, mon, push, hub)
	talk := func(from, to string) index.Record {
		return index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"talk","to":"` + to + `","from":"` + from + `","ts":1,"ct":"x"}`)}
	}

	fanout.RecordIndexed(talk(governor, mayor)) // the Governor's own turn
	fanout.RecordIndexed(talk(stranger, governor))
	fanout.RecordIndexed(talk(mayor, mayor))
	time.Sleep(500 * time.Millisecond)
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d talk records that are not the Mayor's answer, want 0", push.n.Load())
	}
	fanout.RecordIndexed(talk(mayor, governor)) // the Mayor's answer
	time.Sleep(500 * time.Millisecond)
	if push.n.Load() != 1 {
		t.Fatalf("push was told about %d records after the Mayor's answer, want 1", push.n.Load())
	}
	if hub.n.Load() != 4 {
		t.Fatalf("the hub was told about %d talk records, want 4", hub.n.Load())
	}
	if b, _ := os.ReadFile(onMessage); len(b) != 0 {
		t.Fatalf("the on-message hook ran for a talk record: %q", b)
	}
}

func TestATalkAnswerIsNotPushedWhenNoMayorKeyIsConfigured(t *testing.T) {
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	const other = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	cfg := config.Config{HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	push := &recordingNotifier{}
	fanout := buildFanout(cfg, mon, push, events.NewHub())
	fanout.RecordIndexed(index.Record{Payload: []byte(`{"v":1,"kind":"msg","class":"talk","to":"` + governor + `","from":"` + other + `","ts":1,"ct":"x"}`)})
	time.Sleep(300 * time.Millisecond)
	if push.n.Load() != 0 {
		t.Fatalf("push was told about %d talk records with no Mayor key, want 0", push.n.Load())
	}
}

// relayOnlyApp builds the app with POSTERN_RELAY_ONLY=1 over peers, and the
// fresh, empty data directory it was given.
func relayOnlyApp(t *testing.T, peers string, more map[string]string) (*httptest.Server, string) {
	t.Helper()
	env := map[string]string{"POSTERN_RELAY_ONLY": "1", "POSTERN_PEERS": peers}
	for k, v := range more {
		env[k] = v
	}
	return standbyAppWith(t, "", env)
}

// peerBackend is a peer: /healthz says health, anything else is kept and
// answered 418.
func peerBackend(t *testing.T, health string) (*httptest.Server, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			io.WriteString(w, health)
			return
		}
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" relayed="+r.Header.Get("X-Postern-Relayed")+" "+r.Header.Get("X-Test")+" "+string(b))
		mu.Unlock()
		w.WriteHeader(http.StatusTeapot)
		io.WriteString(w, "the peer's answer")
	}))
	t.Cleanup(srv.Close)
	return srv, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), seen...)
	}
}

func dirEntries(t *testing.T, dir string) int {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	return len(entries)
}

func TestRelayOnlyRelaysSendsToTheHomePeerAndStoresNothing(t *testing.T) {
	home, seen := peerBackend(t, `{"ok":true,"standby":false}`)
	other, otherSeen := peerBackend(t, `{"ok":true,"standby":true}`)
	server, dataDir := relayOnlyApp(t, "b="+other.URL+",a="+home.URL, nil)

	code, body := post(t, server.URL+"/api/messages?a=b", `{"m":1}`)
	if code != http.StatusTeapot || body != "the peer's answer" {
		t.Fatalf("POST /api/messages = %d %q, want the home's 418 answer", code, body)
	}
	if code, _ = get(t, server.URL+"/api/challenge"); code != http.StatusTeapot {
		t.Fatalf("GET /api/challenge = %d, want the home's 418", code)
	}
	got := seen()
	if len(got) != 2 || got[0] != `POST /api/messages?a=b relayed=1 hdr {"m":1}` || got[1] != "GET /api/challenge relayed=1  " {
		t.Fatalf("the home saw %q", got)
	}
	if len(otherSeen()) != 0 {
		t.Fatal("the standby peer saw a send while the home was up")
	}
	if code, body := get(t, server.URL+"/healthz"); code != http.StatusOK || !strings.Contains(body, `"relay_only":true`) || !strings.Contains(body, `"target":"a"`) {
		t.Fatalf("GET /healthz = %d %q, want relay_only and target a", code, body)
	}
	if n := dirEntries(t, dataDir); n != 0 {
		t.Fatalf("POSTERN_DATA holds %d entries, want it empty", n)
	}
}

func TestRelayOnlyWithNoPeerAnsweringIs503StandbyAndStoresNothing(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	dead := l.Addr().String()
	l.Close()
	server, dataDir := relayOnlyApp(t, "a=http://"+dead, nil)

	if code, body := post(t, server.URL+"/api/messages", `{"m":1}`); code != http.StatusServiceUnavailable || !strings.Contains(body, `"standby":true`) {
		t.Fatalf("POST /api/messages = %d %q, want 503 standby", code, body)
	}
	for _, path := range []string{"/api/challenge", "/api/messages"} {
		if code, body := get(t, server.URL+path); code != http.StatusServiceUnavailable || !strings.Contains(body, `"standby":true`) {
			t.Fatalf("GET %s = %d %q, want 503 standby", path, code, body)
		}
	}
	if code, body := get(t, server.URL+"/healthz"); code != http.StatusOK || !strings.Contains(body, `"relay_only":true`) || !strings.Contains(body, `"target":""`) {
		t.Fatalf("GET /healthz = %d %q, want relay_only and an empty target", code, body)
	}
	if n := dirEntries(t, dataDir); n != 0 {
		t.Fatalf("POSTERN_DATA holds %d entries, want it empty", n)
	}
}

func TestRelayOnlyNeverRelaysARelayedRequestAndRunsNoHomeCommand(t *testing.T) {
	home, seen := peerBackend(t, `{"ok":true,"standby":false}`)
	logged := captureLog(t)
	marker := filepath.Join(t.TempDir(), "ran")
	server, _ := relayOnlyApp(t, "a="+home.URL, map[string]string{"POSTERN_HOME_CMD": "touch " + marker})

	req, _ := http.NewRequest("POST", server.URL+"/api/messages", strings.NewReader("{}"))
	req.Header.Set("X-Postern-Relayed", "1")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable || len(seen()) != 0 {
		t.Fatalf("relayed request = %d, peer saw %q, want 503 and nothing", resp.StatusCode, seen())
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("POSTERN_HOME_CMD ran in relay-only")
	}
	if !strings.Contains(logged(), "POSTERN_HOME_CMD") {
		t.Fatalf("no log line about POSTERN_HOME_CMD: %q", logged())
	}
}

func TestRelayOnlyWithoutPeersRefusesToStart(t *testing.T) {
	_, err := config.Load(func(key string) string {
		return map[string]string{"POSTERN_ANCHOR": "mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5", "POSTERN_RELAY_ONLY": "1"}[key]
	})
	if err == nil || !strings.Contains(err.Error(), "POSTERN_PEERS") {
		t.Fatalf("err = %v, want one naming POSTERN_PEERS", err)
	}
}

func TestRelayOnlyNeedsNoDataDirectory(t *testing.T) {
	home, _ := peerBackend(t, `{"ok":true,"standby":false}`)
	missing := filepath.Join(t.TempDir(), "nope", "data")
	server, _ := relayOnlyApp(t, "a="+home.URL, map[string]string{"POSTERN_DATA": missing})
	if code, _ := post(t, server.URL+"/api/messages", "{}"); code != http.StatusTeapot {
		t.Fatalf("POST = %d, want 418", code)
	}
	if _, err := os.Stat(missing); err == nil {
		t.Fatal("POSTERN_DATA was created")
	}
}

// While the Governor's key is in Ideas only (docs/protocol.md §25) the fan-out still tells the hub
// and runs the on-message hook for each record, but the real sender pushes none of a message, a
// decision, a landing, an alarm or the Mayor's talk answer; a ring and an emergency are pushed.
func TestFanoutWithIdeasOnlyOnPushesOnlyARingAndAnEmergencyButHubAndHookRunForAll(t *testing.T) {
	const mayor = "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
	const governor = "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1"
	dir := t.TempDir()

	var pushes atomic.Int32
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pushes.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer service.Close()
	pushStore, err := push.OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := pushStore.Add(push.Subscription{
		PublicKeyHex: governor,
		Endpoint:     service.URL + "/sub",
		Keys:         webpush.Keys{P256dh: "BNNL5ZaTfK81qhXOx23-wewhigUeFb632jN6LvRWCFH1ubQr77FE_9qV1FuojuRmHP42zmf34rXgW80OvUVDgTk", Auth: "zqbxT6JKstKSY9JKibZLSQ"},
	}); err != nil {
		t.Fatal(err)
	}
	vapidPriv, vapidPub, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	ideas, err := ideasonly.OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ideas.Put(governor, ideasonly.Setting{Until: time.Now().Add(time.Hour).Unix()}); err != nil {
		t.Fatal(err)
	}
	sender := push.NewSender(push.VAPIDKeys{PublicKey: vapidPub, PrivateKey: vapidPriv}, "https://postern.allmymind.org", pushStore).WithIdeasOnly(ideas)

	onMessage := filepath.Join(dir, "on-message")
	cfg := config.Config{MayorKey: mayor, OnMessage: "echo x >> " + onMessage, HomeCmd: "exit 0"}
	mon := standby.New(cfg.HomeCmd)
	mon.Check()
	hub := &recordingNotifier{}
	fanout := buildFanout(cfg, mon, sender, hub)

	envelope := func(txid, class, extra string) index.Record {
		return index.Record{TxID: txid, Payload: []byte(`{"v":1,"kind":"msg","class":"` + class + `"` + extra + `,"to":"` + governor + `","from":"` + mayor + `","ts":1,"ct":"ct-` + txid + `","summary":"words"}`)}
	}
	for _, class := range []string{"message", "decision-needed", "landing", "alarm"} {
		fanout.RecordIndexed(envelope("direct:"+class, class, ""))
	}
	fanout.RecordIndexed(envelope("direct:talk", "talk", ""))

	lines := func() int {
		b, _ := os.ReadFile(onMessage)
		return strings.Count(string(b), "x")
	}
	deadline := time.Now().Add(10 * time.Second)
	for lines() < 1 { // the hook debounces a burst of records into one run
		if time.Now().After(deadline) {
			t.Fatal("the on-message hook never ran while Ideas only was on")
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	if hub.n.Load() != 5 {
		t.Fatalf("the hub was told about %d records, want 5", hub.n.Load())
	}
	if pushes.Load() != 0 {
		t.Fatalf("%d pushes while Ideas only is on, want 0", pushes.Load())
	}

	fanout.RecordIndexed(envelope("direct:ring", "call", `,"role":"ring"`))
	fanout.RecordIndexed(envelope("direct:emergency", "events", `,"lane":"emergency"`))
	deadline = time.Now().Add(10 * time.Second)
	for pushes.Load() < 2 {
		if time.Now().After(deadline) {
			t.Fatalf("%d pushes after a ring and an emergency, want 2", pushes.Load())
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	if pushes.Load() != 2 {
		t.Fatalf("%d pushes in all, want 2 (the ring and the emergency)", pushes.Load())
	}
}

func TestAppRegistrationIsClosedWithoutTwilioAndOpenWithIt(t *testing.T) {
	start := func(env map[string]string) int {
		env["POSTERN_ANCHOR"], env["POSTERN_DATA"], env["POSTERN_WOC_BASE"] = "mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5", t.TempDir(), "http://unused.invalid"
		cfg, err := config.Load(func(key string) string { return env[key] })
		if err != nil {
			t.Fatalf("config.Load: %v", err)
		}
		app, err := newApp(cfg)
		if err != nil {
			t.Fatalf("newApp: %v", err)
		}
		defer app.close()
		server := httptest.NewServer(app.handler)
		defer server.Close()
		resp, err := http.Post(server.URL+"/api/register/start", "application/json", strings.NewReader(`{"email":"bad","phone":"+14155550101","deviceKey":"x"}`))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		person, err := http.Get(server.URL + "/api/register/person?key=x")
		if err != nil {
			t.Fatal(err)
		}
		person.Body.Close()
		// Wired either way, and signed since mw-cvwm1u.9: unsigned is 401.
		if person.StatusCode != http.StatusUnauthorized {
			t.Fatalf("unsigned person lookup = %d, want 401 either way", person.StatusCode)
		}
		return resp.StatusCode
	}
	if got := start(map[string]string{}); got != http.StatusServiceUnavailable {
		t.Fatalf("no Twilio env: start = %d, want 503", got)
	}
	twilio := func() map[string]string {
		return map[string]string{"POSTERN_TWILIO_ACCOUNT_SID": "AC1", "POSTERN_TWILIO_AUTH_TOKEN": "t", "POSTERN_TWILIO_VERIFY_SID": "VA1"}
	}
	// Twilio alone is not enough since mw-cvwm1u.3: no site issuer key, no licence to give.
	if got := start(twilio()); got != http.StatusServiceUnavailable {
		t.Fatalf("Twilio env set, no site issuer key: start = %d, want 503 (licensed by hand)", got)
	}
	open := twilio()
	open["POSTERN_SITE_ISSUER_KEY"] = setup.NewKey().WIF()
	if got := start(open); got != http.StatusBadRequest {
		t.Fatalf("Twilio env and site issuer key set: start of bad input = %d, want 400 (open, and validating)", got)
	}
}

// steadyClock reads the wall clock once and counts on from there by the
// monotonic clock, so a step of the host's clock never lands between a nonce
// store starting and the first nonce it issues (mw-qtu3zvz.327).
func steadyClock() func() time.Time {
	start, began := time.Now(), time.Now()
	return func() time.Time { return start.Add(time.Since(began)) }
}

// mw-ev7oyy.99: the licence rule's collections are in one order at every
// start, or the kept licence answers are dropped as another rule's.
func TestTheRulesCollectionsAreInTheSameOrderAtEveryStart(t *testing.T) {
	env := map[string]string{
		"POSTERN_ANCHOR":   "mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5",
		"POSTERN_DATA":     t.TempDir(),
		"POSTERN_MILL_KEY": "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa",
		"POSTERN_APPS":     "lampas=lampas,cairn=cairn,spell-forge=spell-forge,abacus=abacus,quill=quill",
	}
	var cockpit []string
	for start := range 50 {
		cfg, err := config.Load(func(key string) string { return env[key] })
		if err != nil {
			t.Fatalf("config.Load: %v", err)
		}
		cockpit = cfg.Collections
		want := append(append([]string{}, cockpit...), "abacus", "cairn", "lampas", "quill", "spell-forge")
		if got := ruleCollections(cfg); !reflect.DeepEqual(got, want) {
			t.Fatalf("start %d: rule collections = %v, want %v: the cockpit's, then the apps' sorted", start, got, want)
		}
	}
}
