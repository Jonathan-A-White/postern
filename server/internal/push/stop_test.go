package push

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/index"
	webpush "github.com/SherClockHolmes/webpush-go"
)

// heldSender is a Sender with one subscribed phone, on a push service that answers nothing
// until answer is closed; asked counts the pushes that reached it.
func heldSender(t *testing.T) (sender *Sender, answer chan struct{}, asked *atomic.Int32) {
	t.Helper()
	answer, asked = make(chan struct{}), &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		<-answer
		w.WriteHeader(http.StatusCreated)
	}))
	t.Cleanup(func() {
		server.CloseClientConnections()
		select {
		case <-answer:
		default:
			close(answer)
		}
		server.Close()
	})
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	if err := store.Add(Subscription{PublicKeyHex: "phone", Endpoint: server.URL, Keys: webpush.Keys{P256dh: testP256dh, Auth: testAuth}}); err != nil {
		t.Fatalf("Add: %v", err)
	}
	return NewSender(testKeys(t), "ops@example.com", store), answer, asked
}

var pushed = index.Record{TxID: "direct:ab", Payload: []byte(`{"class":"message","to":"phone","ts":1}`)}

func waitForPush(t *testing.T, asked *atomic.Int32) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for asked.Load() == 0 {
		if time.Now().After(deadline) {
			t.Fatal("no push reached the push service")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestStopReturnsOnceThePushInFlightHasEnded(t *testing.T) {
	sender, answer, asked := heldSender(t)
	sender.RecordIndexed(pushed)
	waitForPush(t, asked)

	stopped := make(chan bool, 1)
	go func() { stopped <- sender.Stop(30 * time.Second) }()
	select {
	case <-stopped:
		t.Fatal("Stop returned with the push still in flight")
	case <-time.After(300 * time.Millisecond):
	}
	close(answer)
	select {
	case ended := <-stopped:
		if !ended {
			t.Fatal("Stop = false, want true: the push ended")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Stop did not return after the push ended")
	}
}

func TestStopGivesUpOnAPushThatNeverEnds(t *testing.T) {
	sender, _, asked := heldSender(t)
	sender.RecordIndexed(pushed)
	waitForPush(t, asked)

	began := time.Now()
	if sender.Stop(200 * time.Millisecond) {
		t.Fatal("Stop = true, want false: the push never ended")
	}
	if took := time.Since(began); took < 200*time.Millisecond || took > 5*time.Second {
		t.Fatalf("Stop took %v, want its 200 ms limit", took)
	}
}

func TestNoPushStartsOnceStopped(t *testing.T) {
	sender, _, asked := heldSender(t)
	sender.Stop(time.Second)

	sender.RecordIndexed(pushed)
	time.Sleep(300 * time.Millisecond)
	if asked.Load() != 0 {
		t.Fatalf("%d pushes after Stop, want 0", asked.Load())
	}
	if !sender.Stop(time.Second) {
		t.Fatal("a second Stop = false, want true: nothing is in flight")
	}
}
