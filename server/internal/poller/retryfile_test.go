package poller

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
	"github.com/Jonathan-A-White/postern/server/internal/index"
)

// openStoreIn opens the index in dir, as a backend does at each start.
func openStoreIn(t *testing.T, dir string) *index.Store {
	t.Helper()
	store, err := index.Open(dir)
	if err != nil {
		t.Fatalf("index.Open: %v", err)
	}
	t.Cleanup(func() { store.Close() })
	return store
}

// The story (mw-ev7oyy.112): a transaction fails, newer pages of history are
// stored, and the backend restarts. The next walk stops at the newest page,
// which it knows wholly, so only the kept retry list reads the old one again.
func TestATransactionThatFailedBeforeARestartIsStillIndexed(t *testing.T) {
	anchor := newLongAnchor(250)
	for _, txid := range anchor.txids {
		anchor.hex[txid] = messageHex(txid)
	}
	bad := anchor.txids[60] // on the third page from the newest
	badHex := anchor.hex[bad]
	delete(anchor.hex, bad)
	server := httptest.NewServer(anchor.handler())
	defer server.Close()
	dir := t.TempDir()
	file := filepath.Join(dir, "retries.json")
	quiet := WithLogf(func(string, ...any) {})

	store := openStoreIn(t, dir)
	before := New(testClient(server.URL), store, "mAnchor", quiet, WithRetryFile(file))
	if err := before.PollOnce(); err == nil || !strings.Contains(err.Error(), bad) {
		t.Fatalf("PollOnce err = %v, want one naming %s", err, bad)
	}
	if got := len(storedTxids(store)); got != 249 {
		t.Fatalf("records before the restart = %d, want the 249 others", got)
	}
	store.Close()

	store = openStoreIn(t, dir)
	anchor.hex[bad] = badHex
	after := New(testClient(server.URL), store, "mAnchor", quiet, WithRetryFile(file))
	if err := after.PollOnce(); err != nil {
		t.Fatalf("PollOnce after the restart: %v", err)
	}
	if len(store.ByTxID(bad)) != 1 {
		t.Fatalf("the transaction that failed before the restart was never indexed")
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading %s: %v", path, err)
	}
	return string(raw)
}

func TestTheRetryFileIsWrittenOnlyWhenTheListChanges(t *testing.T) {
	reader := &fakeReader{history: []chain.HistoryEntry{{TxHash: "lost", Height: 100}}, txHex: map[string]string{}}
	file := filepath.Join(t.TempDir(), "retries.json")
	p := New(reader, openStore(t), "mAnchor", WithRetryFile(file))
	long := time.Date(2001, 1, 1, 0, 0, 0, 0, time.UTC)
	untouched := func(when string) {
		t.Helper()
		info, err := os.Stat(file)
		if err != nil || !info.ModTime().Equal(long) {
			t.Fatalf("%s: the file was written (%v, %v)", when, info, err)
		}
	}
	age := func() {
		t.Helper()
		if err := os.Chtimes(file, long, long); err != nil {
			t.Fatal(err)
		}
	}

	if err := p.PollOnce(); err == nil {
		t.Fatal("PollOnce succeeded, want a failure")
	}
	if got := readFile(t, file); !strings.Contains(got, `"lost"`) {
		t.Fatalf("file = %s, want it to name lost", got)
	}

	age()
	if err := p.PollOnce(); err == nil { // fails again, as before
		t.Fatal("PollOnce succeeded, want a failure")
	}
	untouched("a failure that changes nothing")

	reader.txHex["lost"] = messageHex("lost")
	if err := p.PollOnce(); err != nil {
		t.Fatalf("PollOnce: %v", err)
	}
	if got := readFile(t, file); strings.Contains(got, `"lost"`) {
		t.Fatalf("file = %s, want lost gone once stored", got)
	}

	age()
	if err := p.PollOnce(); err != nil {
		t.Fatalf("PollOnce: %v", err)
	}
	untouched("a poll with nothing to retry")
}

// The list is on disk before anything newer is stored: a restart in the middle
// of a poll must not find the newer page known and the failure forgotten.
func TestAFailureIsOnDiskBeforeANewerTransactionIsStored(t *testing.T) {
	reader := &fakeReader{
		history: []chain.HistoryEntry{{TxHash: "lost", Height: 100}, {TxHash: "newer", Height: 101}},
		txHex:   map[string]string{"newer": messageHex("newer")},
	}
	file := filepath.Join(t.TempDir(), "retries.json")
	var onDisk string
	p := New(reader, openStore(t), "mAnchor", WithRetryFile(file),
		WithNotifier(notifyFunc(func(index.Record) {
			raw, _ := os.ReadFile(file)
			onDisk = string(raw)
		})))

	if err := p.PollOnce(); err == nil {
		t.Fatal("PollOnce succeeded, want a failure")
	}
	if !strings.Contains(onDisk, `"lost"`) {
		t.Fatalf("file when the newer one was stored = %q, want it to name lost", onDisk)
	}
}

type notifyFunc func(index.Record)

func (f notifyFunc) RecordIndexed(rec index.Record) { f(rec) }

func TestARetryFileThatIsNotJSONIsSetAsideAndSaidOnce(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "retries.json")
	if err := os.WriteFile(file, []byte("not json {"), 0o600); err != nil {
		t.Fatal(err)
	}
	reader := &fakeReader{txHex: map[string]string{}}
	var log logLines
	p := New(reader, openStore(t), "mAnchor", WithLogf(log.logf), WithRetryFile(file))

	lines := log.all()
	if len(lines) != 1 || !strings.Contains(lines[0], file) {
		t.Fatalf("log = %q, want one line naming %s", lines, file)
	}
	if got := readFile(t, file+".unreadable"); got != "not json {" {
		t.Fatalf("set aside = %q, want the file as it was", got)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("stat %s = %v, want it gone", file, err)
	}
	if err := p.PollOnce(); err != nil {
		t.Fatalf("PollOnce on an empty list: %v", err)
	}

	reader.history = []chain.HistoryEntry{{TxHash: "lost", Height: 100}}
	if err := p.PollOnce(); err == nil {
		t.Fatal("PollOnce succeeded, want a failure")
	}
	if got := readFile(t, file); !strings.Contains(got, `"lost"`) {
		t.Fatalf("file = %s, want the new failure kept", got)
	}
	if lines := log.all(); len(lines) != 1 {
		t.Fatalf("log = %q, want the one line only", lines)
	}
}

func TestRetriesKeptOverARestartHoldTheOrderTheyFirstFailed(t *testing.T) {
	reader := &fakeReader{txHex: map[string]string{}}
	store := openStore(t)
	file := filepath.Join(t.TempDir(), "retries.json")
	poll := func(p *Poller, txid string) {
		t.Helper()
		reader.history = []chain.HistoryEntry{{TxHash: txid, Height: 100}}
		if err := p.PollOnce(); err == nil {
			t.Fatalf("PollOnce of %s succeeded, want a failure", txid)
		}
	}

	before := New(reader, store, "mAnchor", WithRetryFile(file))
	poll(before, "z-first")
	poll(before, "m-second")
	after := New(reader, store, "mAnchor", WithRetryFile(file))
	poll(after, "a-third") // its place goes on from what was kept

	reader.history = nil
	for _, txid := range []string{"z-first", "m-second", "a-third"} {
		reader.txHex[txid] = messageHex(txid)
	}
	if err := after.PollOnce(); err != nil {
		t.Fatalf("last PollOnce: %v", err)
	}
	if got, want := storedTxids(store), []string{"z-first", "m-second", "a-third"}; !slices.Equal(got, want) {
		t.Fatalf("records = %v, want %v", got, want)
	}
}

func TestAWriteThatFailsIsSaidAndDoesNotFailThePoll(t *testing.T) {
	file := filepath.Join(t.TempDir(), "retries.json")
	reader := &fakeReader{history: []chain.HistoryEntry{{TxHash: "lost", Height: 100}}, txHex: map[string]string{}}
	clock := &fakeClock{now: time.Date(2026, 12, 25, 18, 0, 0, 0, time.UTC)}
	var log logLines
	p := New(reader, openStore(t), "mAnchor", WithLogf(log.logf), WithClock(clock.Now), WithRetryFile(file))
	// A directory with something in it cannot be renamed over.
	if err := os.MkdirAll(filepath.Join(file, "in-the-way"), 0o700); err != nil {
		t.Fatal(err)
	}

	for range 3 {
		if err := p.PollOnce(); err == nil || !strings.Contains(err.Error(), "lost") || strings.Contains(err.Error(), "retries.json") {
			t.Fatalf("PollOnce err = %v, want the fetch failure only", err)
		}
	}
	if lines := log.all(); len(lines) != 1 || !strings.Contains(lines[0], file) {
		t.Fatalf("log = %q, want the failed write said once", lines)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(file), ".poller-retries-*")); len(left) != 0 {
		t.Fatalf("temporary files left behind: %v", left)
	}

	// The list is still unwritten, so the next poll tries again.
	if err := os.RemoveAll(file); err != nil {
		t.Fatal(err)
	}
	if err := p.PollOnce(); err == nil {
		t.Fatal("PollOnce succeeded, want a failure")
	}
	if got := readFile(t, file); !strings.Contains(got, `"lost"`) {
		t.Fatalf("file = %s, want it to name lost", got)
	}
}
