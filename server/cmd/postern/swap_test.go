package main

// A backend swapped just after a message arrives loses neither its hook run nor its push
// (mw-ev7oyy.118): each hook runs once at start, and a stop waits for the pushes in flight.

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/config"
	"github.com/Jonathan-A-White/postern/server/internal/index"
	"github.com/Jonathan-A-White/postern/server/internal/push"
	webpush "github.com/SherClockHolmes/webpush-go"
)

// runsIn is how many lines a hook has appended to marker.
func runsIn(marker string) int {
	data, err := os.ReadFile(marker)
	if err != nil {
		return 0
	}
	return strings.Count(string(data), "\n")
}

// startOnAStore starts a backend on a store that already holds a record, with both hooks
// appending a line to a marker each, and a chain that cannot be reached, so no new record arrives.
func startOnAStore(t *testing.T, homeCmd string) (onMessage, onGrist string) {
	t.Helper()
	data := t.TempDir()
	store, err := index.Open(data)
	if err != nil {
		t.Fatalf("index.Open: %v", err)
	}
	if _, err := store.Append(index.Record{TxID: strings.Repeat("a", 64), ScriptHex: "006a"}); err != nil {
		t.Fatalf("Append: %v", err)
	}
	store.Close()

	markers := t.TempDir()
	onMessage, onGrist = filepath.Join(markers, "message"), filepath.Join(markers, "grist")
	cfg, err := config.Load(func(key string) string {
		return map[string]string{
			"POSTERN_ANCHOR":     "mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5",
			"POSTERN_DATA":       data,
			"POSTERN_WOC_BASE":   "http://127.0.0.1:1",
			"POSTERN_HOME_CMD":   homeCmd,
			"POSTERN_ON_MESSAGE": "echo ran >> " + onMessage,
			"POSTERN_ON_GRIST":   "echo ran >> " + onGrist,
			"POSTERN_MILL_KEY":   "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa",
			"POSTERN_APPS":       "pantry=cairn",
		}[key]
	})
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	app, err := newApp(cfg)
	if err != nil {
		t.Fatalf("newApp: %v", err)
	}
	stop := make(chan struct{})
	app.start(stop)
	t.Cleanup(func() {
		close(stop)
		app.close()
	})
	return onMessage, onGrist
}

func TestABackendStartedAtHomeRunsEachHookOnce(t *testing.T) {
	onMessage, onGrist := startOnAStore(t, "exit 0")

	deadline := time.Now().Add(10 * time.Second)
	for runsIn(onMessage) == 0 || runsIn(onGrist) == 0 {
		if time.Now().After(deadline) {
			t.Fatalf("runs at start: on-message %d, on-grist %d, want 1 each", runsIn(onMessage), runsIn(onGrist))
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(1500 * time.Millisecond) // past one more debounce
	if runsIn(onMessage) != 1 || runsIn(onGrist) != 1 {
		t.Fatalf("runs at start: on-message %d, on-grist %d, want 1 each", runsIn(onMessage), runsIn(onGrist))
	}
}

func TestABackendStartedAsAStandbyRunsNoHookAtStart(t *testing.T) {
	onMessage, onGrist := startOnAStore(t, "exit 1")

	time.Sleep(2500 * time.Millisecond) // a hook runs a second after it is triggered
	if runsIn(onMessage) != 0 || runsIn(onGrist) != 0 {
		t.Fatalf("runs in standby: on-message %d, on-grist %d, want none", runsIn(onMessage), runsIn(onGrist))
	}
}

func TestAStopReturnsAfterThePushInFlightHasEnded(t *testing.T) {
	arrived, answer := make(chan struct{}), make(chan struct{})
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(arrived)
		<-answer
		w.WriteHeader(http.StatusCreated)
	}))
	defer endpoint.Close()
	release := sync.OnceFunc(func() { close(answer) })
	defer release() // before Close, which waits for the held handler

	subs, err := push.OpenStore(t.TempDir())
	if err != nil {
		t.Fatalf("push.OpenStore: %v", err)
	}
	if err := subs.Add(push.Subscription{PublicKeyHex: "phone", Endpoint: endpoint.URL, Keys: webpush.Keys{
		P256dh: "BNNL5ZaTfK81qhXOx23-wewhigUeFb632jN6LvRWCFH1ubQr77FE_9qV1FuojuRmHP42zmf34rXgW80OvUVDgTk",
		Auth:   "zqbxT6JKstKSY9JKibZLSQ",
	}}); err != nil {
		t.Fatalf("Add: %v", err)
	}
	private, public, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatalf("GenerateVAPIDKeys: %v", err)
	}
	sender := push.NewSender(push.VAPIDKeys{PublicKey: public, PrivateKey: private}, "ops@example.com", subs)
	backend := &app{
		handler: http.NewServeMux(),
		start: func(<-chan struct{}) {
			sender.RecordIndexed(index.Record{TxID: "direct:ab", Payload: json.RawMessage(`{"class":"message","to":"phone","ts":1}`)})
		},
		stopNotify: stopNotifying(nil, sender),
		close:      func() {},
	}

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	told, tell := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- serveUntilTold(told, listener, backend, pushStopWait) }()

	<-arrived
	tell()
	select {
	case err := <-served:
		t.Fatalf("serve returned (%v) with the push still in flight", err)
	case <-time.After(300 * time.Millisecond):
	}
	if _, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second); err == nil {
		t.Fatal("a backend told to stop still takes connections")
	}

	release()
	select {
	case err := <-served:
		if err != nil {
			t.Fatalf("serve = %v, want nil", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("serve did not return after the push ended")
	}
}

func TestAStopWaitsNoLongerThanFiveSecondsForAPush(t *testing.T) {
	if pushStopWait > 5*time.Second {
		t.Fatalf("pushStopWait = %v, want 5 s at most", pushStopWait)
	}
}
