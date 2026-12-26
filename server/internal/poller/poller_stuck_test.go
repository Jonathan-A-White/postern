package poller

import (
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
	"github.com/Jonathan-A-White/postern/server/internal/index"
	"github.com/Jonathan-A-White/postern/server/internal/woc"
)

// stuckReader is a fakeReader whose walk fails while walkErr is set, and which
// counts the fetches of each transaction. One with no hex fails to parse.
type stuckReader struct {
	fakeReader
	walkErr error
	fetched map[string]int
}

func (r *stuckReader) GetHistory(string) ([]chain.HistoryEntry, error) { return r.history, r.walkErr }

func (r *stuckReader) GetTransactionHex(txid string) (string, error) {
	r.fetched[txid]++
	return r.txHex[txid], nil
}

func newStuckReader(txids ...string) *stuckReader {
	r := &stuckReader{fakeReader: fakeReader{txHex: map[string]string{}}, fetched: map[string]int{}}
	for _, txid := range txids {
		r.history = append(r.history, chain.HistoryEntry{TxHash: txid, Height: 100})
	}
	return r
}

// pollFor is Run on a test clock: a tick every 5 s for d.
func pollFor(p *Poller, clock *fakeClock, d time.Duration) {
	for end := clock.now.Add(d); clock.now.Before(end); clock.now = clock.now.Add(DefaultInterval) {
		p.poll()
	}
}

func linesWith(log *logLines, parts ...string) int {
	n := 0
next:
	for _, line := range log.all() {
		for _, part := range parts {
			if !strings.Contains(line, part) {
				continue next
			}
		}
		n++
	}
	return n
}

func testStart() *fakeClock {
	return &fakeClock{now: time.Date(2026, 12, 25, 18, 0, 0, 0, time.UTC)}
}

// mw-ev7oyy.117: a transaction that can never be parsed held the poll alarm up
// for good, so a real outage would have changed nothing anyone saw.
func TestOneTransactionThatNeverFetchesDoesNotHoldTheAlarmUp(t *testing.T) {
	reader := newStuckReader("bad")
	clock := testStart()
	store := openStore(t)
	file := filepath.Join(t.TempDir(), "retries.json")
	var log logLines
	p := New(reader, store, "mAnchor", WithLogf(log.logf), WithClock(clock.Now), WithRetryFile(file))
	arrives := func(txid string) {
		t.Helper()
		reader.history = append(reader.history, chain.HistoryEntry{TxHash: txid, Height: 101})
		reader.txHex[txid] = messageHex(txid)
		p.poll()
		if len(store.ByTxID(txid)) != 1 {
			t.Fatalf("%s was not stored while bad went on failing", txid)
		}
	}

	pollFor(p, clock, 30*time.Minute)
	arrives("fresh-1")
	pollFor(p, clock, 29*time.Minute)
	if st := p.Status(); st.OK || !st.Alarm {
		t.Fatalf("status after 59 minutes = %+v, want failing with the alarm up", st)
	}

	pollFor(p, clock, 2*time.Minute)
	if st := p.Status(); !st.OK || st.Alarm {
		t.Fatalf("status after 61 minutes = %+v, want the poll good and the alarm down", st)
	}
	if n := linesWith(&log, "stuck", "bad", "parsing tx"); n != 1 {
		t.Fatalf("log = %q, want bad and its error said stuck once", log.all())
	}
	if got := readFile(t, file); !strings.Contains(got, `"bad"`) {
		t.Fatalf("file = %s, want the stuck one kept", got)
	}

	before := reader.fetched["bad"]
	pollFor(p, clock, 3*time.Hour)
	if got := reader.fetched["bad"] - before; got != 3 {
		t.Fatalf("the stuck one was fetched %d times in 3 hours, want once an hour", got)
	}
	arrives("fresh-2")
	if st := p.Status(); !st.OK || st.Alarm {
		t.Fatalf("status with only a stuck one left = %+v, want good", st)
	}
	if n := linesWith(&log, "stuck", "bad"); n != 1 {
		t.Fatalf("log = %q, want it said stuck once only", log.all())
	}

	reader.txHex["bad"] = messageHex("bad")
	pollFor(p, clock, time.Hour)
	if len(store.ByTxID("bad")) != 1 {
		t.Fatalf("the stuck one was not stored when its fetch worked")
	}
	if n := linesWith(&log, "bad", "stored at last"); n != 1 {
		t.Fatalf("log = %q, want one line saying bad was stored at last", log.all())
	}
	if got := readFile(t, file); strings.Contains(got, `"bad"`) {
		t.Fatalf("file = %s, want bad gone once stored", got)
	}
}

func TestAWalkThatFailsStillRaisesTheAlarmWithAStuckTransaction(t *testing.T) {
	reader := newStuckReader("bad")
	clock := testStart()
	p := New(reader, openStore(t), "mAnchor", WithLogf(func(string, ...any) {}), WithClock(clock.Now))
	pollFor(p, clock, 61*time.Minute)
	if st := p.Status(); !st.OK || st.Alarm {
		t.Fatalf("status = %+v, want bad stuck and the alarm down", st)
	}

	reader.walkErr = errors.New("WhatsOnChain said 503")
	pollFor(p, clock, AlarmAfter+time.Minute)
	if st := p.Status(); st.OK || !st.Alarm || !strings.Contains(st.LastError, "503") {
		t.Fatalf("status = %+v, want the failing walk to raise the alarm", st)
	}
}

// The hour is one of failing while the history reads: an outage is not part of it.
func TestTheTimeTheWalkWasFailingDoesNotCountTowardsStuck(t *testing.T) {
	reader := newStuckReader("bad")
	clock := testStart()
	var log logLines
	p := New(reader, openStore(t), "mAnchor", WithLogf(log.logf), WithClock(clock.Now))
	pollFor(p, clock, 30*time.Minute)
	reader.walkErr = errors.New("WhatsOnChain said 503")
	pollFor(p, clock, 2*time.Hour)

	reader.walkErr = nil
	pollFor(p, clock, 29*time.Minute)
	if st := p.Status(); st.OK || linesWith(&log, "stuck") != 0 {
		t.Fatalf("status = %+v, log = %q, want bad not stuck yet", st, log.all())
	}
	pollFor(p, clock, 2*time.Minute)
	if st := p.Status(); !st.OK || st.Alarm || linesWith(&log, "stuck", "bad") != 1 {
		t.Fatalf("status = %+v, log = %q, want bad stuck after an hour of the walk working", st, log.all())
	}
}

func TestARestartDoesNotBeginTheHourAgain(t *testing.T) {
	reader := newStuckReader("bad")
	clock := testStart()
	store := openStore(t)
	file := filepath.Join(t.TempDir(), "retries.json")
	var log logLines
	start := func() *Poller {
		return New(reader, store, "mAnchor", WithLogf(log.logf), WithClock(clock.Now), WithRetryFile(file))
	}
	pollFor(start(), clock, 40*time.Minute)

	reader.history = nil // only the kept list names it now
	after := start()
	pollFor(after, clock, 21*time.Minute)
	if st := after.Status(); !st.OK || st.Alarm || linesWith(&log, "stuck", "bad") != 1 {
		t.Fatalf("status = %+v, log = %q, want bad stuck an hour after its first failure", st, log.all())
	}

	// Stuck is kept too: a later start says it no second time, and still says
	// when it is stored.
	again := start()
	again.poll()
	if st := again.Status(); !st.OK || linesWith(&log, "stuck", "bad") != 1 {
		t.Fatalf("status after a second restart = %+v, log = %q, want bad still stuck and not said again", st, log.all())
	}
	reader.txHex["bad"] = messageHex("bad")
	start().poll()
	if len(store.ByTxID("bad")) != 1 || linesWith(&log, "bad", "stored at last") != 1 {
		t.Fatalf("log = %q, want bad stored and said so", log.all())
	}
}

// 0.8.189 wrote no time with an entry: its hour counts from the load, and the
// time is written so that the next restart does not begin it again.
func TestARetryFileWithNoTimesLoadsAndCountsFromTheLoad(t *testing.T) {
	file := filepath.Join(t.TempDir(), "retries.json")
	if err := os.WriteFile(file, []byte(`[{"txid":"bad","height":100,"place":1},{"txid":"good","height":101,"place":2}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	reader := newStuckReader()
	reader.txHex["good"] = messageHex("good")
	clock := testStart()
	store := openStore(t)
	var log logLines
	start := func() *Poller {
		return New(reader, store, "mAnchor", WithLogf(log.logf), WithClock(clock.Now), WithRetryFile(file))
	}
	before := start()
	pollFor(before, clock, 40*time.Minute)
	if got := storedTxids(store); !slices.Equal(got, []string{"good"}) {
		t.Fatalf("stored = %v, want good", got)
	}
	if st := before.Status(); st.OK || !st.Alarm {
		t.Fatalf("status = %+v, want bad failing the poll within its first hour", st)
	}

	after := start()
	pollFor(after, clock, 21*time.Minute)
	if st := after.Status(); !st.OK || linesWith(&log, "stuck", "bad") != 1 {
		t.Fatalf("status = %+v, log = %q, want bad stuck an hour after the first load", st, log.all())
	}
}

func twoRecordHex() string {
	return buildRawTx([][]byte{
		buildRecordScript(1, []byte(`{"kind":"msg","ciphertext":"first"}`)),
		buildRecordScript(1, []byte(`{"kind":"msg","ciphertext":"second"}`)),
	})
}

func vouts(records []index.Record) []int {
	var out []int
	for _, rec := range records {
		out = append(out, rec.Vout)
	}
	return out
}

// mw-ev7oyy.117 (.116): the txid is seen from its first record, so a later
// record that failed to store was never tried again.
func TestTheSecondRecordOfATransactionThatFailedToStoreIsStoredLater(t *testing.T) {
	reader := &fakeReader{history: []chain.HistoryEntry{{TxHash: "two", Height: 100}}, txHex: map[string]string{"two": twoRecordHex()}}
	dir := t.TempDir()
	store := openStoreIn(t, dir)
	var notified []int
	p := New(reader, store, "mAnchor", WithRetryFile(filepath.Join(dir, "retries.json")),
		WithNotifier(notifyFunc(func(rec index.Record) {
			notified = append(notified, rec.Vout)
			if rec.Vout == 0 {
				store.Close() // the second append fails
			}
		})))

	if err := p.PollOnce(); err == nil || !strings.Contains(err.Error(), "storing record") {
		t.Fatalf("PollOnce err = %v, want the second record's failed store", err)
	}

	p.store = openStoreIn(t, dir) // the disk writes again
	for range 2 {
		if err := p.PollOnce(); err != nil {
			t.Fatalf("PollOnce: %v", err)
		}
	}
	if got := vouts(p.store.ByTxID("two")); !slices.Equal(got, []int{0, 1}) {
		t.Fatalf("stored outputs = %v, want each once", got)
	}
	if !slices.Equal(notified, []int{0, 1}) {
		t.Fatalf("notified outputs = %v, want each once", notified)
	}
}

func TestTheSecondRecordIsStoredAfterAStopBetweenTheTwo(t *testing.T) {
	reader := &fakeReader{history: []chain.HistoryEntry{{TxHash: "two", Height: 100}}, txHex: map[string]string{"two": twoRecordHex()}}
	dir := t.TempDir()
	file := filepath.Join(dir, "retries.json")
	var notified []int
	note := func(stop bool) Option {
		return WithNotifier(notifyFunc(func(rec index.Record) {
			notified = append(notified, rec.Vout)
			if stop {
				panic("the process stops here")
			}
		}))
	}
	store := openStoreIn(t, dir)
	func() {
		defer func() {
			if recover() == nil {
				t.Fatal("the first poll did not stop between the two records")
			}
		}()
		New(reader, store, "mAnchor", WithRetryFile(file), note(true)).PollOnce()
	}()
	store.Close()

	reader.history = nil // the walk need not read that page again
	store = openStoreIn(t, dir)
	after := New(reader, store, "mAnchor", WithRetryFile(file), note(false))
	if err := after.PollOnce(); err != nil {
		t.Fatalf("PollOnce after the stop: %v", err)
	}
	if got := vouts(store.ByTxID("two")); !slices.Equal(got, []int{0, 1}) {
		t.Fatalf("stored outputs = %v, want each once", got)
	}
	if !slices.Equal(notified, []int{0, 1}) {
		t.Fatalf("notified outputs = %v, want each once", notified)
	}
	if got := readFile(t, file); strings.Contains(got, `"two"`) {
		t.Fatalf("file = %s, want it taken out after its last record", got)
	}
}

// listedAnchor is an anchor of 250 transactions (three pages), every one seen
// but those named, which have no hex: each fails to fetch.
func listedAnchor(t *testing.T, store *index.Store, unseen ...int) (*longAnchor, *woc.Client) {
	t.Helper()
	anchor := newLongAnchor(250)
	for i, txid := range anchor.txids {
		if !slices.Contains(unseen, i) {
			store.MarkSeen(txid)
		}
	}
	server := httptest.NewServer(anchor.handler())
	t.Cleanup(server.Close)
	return anchor, testClient(server.URL)
}

// pagesRead is the confirmed pages the next poll asks for.
func pagesRead(anchor *longAnchor, p *Poller) int32 {
	before := atomic.LoadInt32(&anchor.pages)
	p.poll()
	return atomic.LoadInt32(&anchor.pages) - before
}

// mw-ev7oyy.128: a listed transaction is never seen, so the newest page was
// never wholly known and every walk read the page behind it too.
func TestAStuckTransactionOnTheNewestPageCostsNoSecondPage(t *testing.T) {
	store := openStore(t)
	anchor, client := listedAnchor(t, store, 200)
	clock := testStart()
	var log logLines
	p := New(client, store, "mAnchor", WithLogf(log.logf), WithClock(clock.Now))

	p.poll() // fails, and lists it
	if got := pagesRead(anchor, p); got != 1 {
		t.Fatalf("confirmed pages read with one listed = %d, want 1", got)
	}
	clock.now = clock.now.Add(stuckAfter)
	p.poll()
	if linesWith(&log, "stuck", anchor.txids[200]) != 1 {
		t.Fatalf("log = %q, want it stuck", log.all())
	}
	if got := pagesRead(anchor, p); got != 1 {
		t.Fatalf("confirmed pages read with one stuck = %d, want 1", got)
	}
}

// A listed one beside a new one does not stop the walk there: what is neither
// seen nor listed behind that page is read.
func TestANewTransactionBesideAListedOneStillHasTheWalkReadOn(t *testing.T) {
	store := openStore(t)
	const behind, listed, fresh = 100, 200, 249
	anchor, client := listedAnchor(t, store, behind, listed, fresh)
	anchor.hex[anchor.txids[behind]] = messageHex("behind")
	anchor.hex[anchor.txids[fresh]] = messageHex("fresh")
	file := filepath.Join(t.TempDir(), "retries.json")
	if err := os.WriteFile(file, []byte(`[{"txid":"`+anchor.txids[listed]+`","height":201,"place":1}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	p := New(client, store, "mAnchor", WithLogf(func(string, ...any) {}), WithRetryFile(file))

	if got := pagesRead(anchor, p); got != 3 {
		t.Fatalf("confirmed pages read = %d, want 3 (on to the page all known)", got)
	}
	if got, want := storedTxids(store), []string{anchor.txids[behind], anchor.txids[fresh]}; !slices.Equal(got, want) {
		t.Fatalf("stored = %v, want %v", got, want)
	}
}

func TestAListedTransactionTheWalkNoLongerReturnsIsStillTried(t *testing.T) {
	store := openStore(t)
	anchor, client := listedAnchor(t, store)
	file := filepath.Join(t.TempDir(), "retries.json")
	if err := os.WriteFile(file, []byte(`[{"txid":"gone","height":250,"place":1}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	p := New(client, store, "mAnchor", WithLogf(func(string, ...any) {}), WithRetryFile(file))

	p.poll()
	if got := storedTxids(store); len(got) != 0 || p.Status().OK {
		t.Fatalf("stored = %v, status = %+v, want gone tried and failing", got, p.Status())
	}
	anchor.hex["gone"] = messageHex("gone")
	p.poll()
	if got := storedTxids(store); !slices.Equal(got, []string{"gone"}) {
		t.Fatalf("stored = %v, want gone", got)
	}
}

func TestARestartWithAListedTransactionReadsOnePage(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "retries.json")
	store := openStoreIn(t, dir)
	anchor, client := listedAnchor(t, store, 200)
	quiet := WithLogf(func(string, ...any) {})
	New(client, store, "mAnchor", quiet, WithRetryFile(file)).poll()
	store.Close()

	// MarkSeen is not kept over a restart: mark them again, as stored ones are.
	store = openStoreIn(t, dir)
	for i, txid := range anchor.txids {
		if i != 200 {
			store.MarkSeen(txid)
		}
	}
	after := New(client, store, "mAnchor", quiet, WithRetryFile(file))
	if got := pagesRead(anchor, after); got != 1 {
		t.Fatalf("confirmed pages read after a restart = %d, want 1", got)
	}
}
