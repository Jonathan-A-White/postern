// Package poller walks the postern anchor address's history, indexing every
// output that carries an nftgate record and skipping any transaction it has
// already processed.
package poller

import (
	"errors"
	"fmt"
	"log"
	"sort"
	"sync"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
	"github.com/Jonathan-A-White/postern/server/internal/index"
	"github.com/Jonathan-A-White/postern/server/internal/notify"
	"github.com/Jonathan-A-White/postern/server/internal/record"
)

// DefaultInterval is how often Run polls the anchor address.
const DefaultInterval = 5 * time.Second

// AlarmAfter is how long polls may fail in a row before the poller raises
// its alarm (one log line, and Status.Alarm).
const AlarmAfter = 10 * time.Minute

// relogAfter is how long the same error goes unsaid in the log before it is
// said again, so a failure that goes on is a line every few minutes, not every
// 5 s tick.
const relogAfter = 30 * time.Minute

// stuckAfter is how long a transaction may go on failing, while the history
// reads, before it is stuck: kept and tried again, but only every stuckEvery,
// and no longer a failure of the poll.
const (
	stuckAfter = time.Hour
	stuckEvery = time.Hour
)

// Status is what the poller says of itself, for GET /healthz: when it last
// read the anchor to the end, and the error of the polls failing now. A
// transaction that is stuck (stuckAfter) does not make a poll a failing one.
type Status struct {
	OK           bool      `json:"ok"`                    // the last poll succeeded (or none has run yet)
	LastGoodPoll time.Time `json:"lastGoodPoll,omitzero"` // when a poll last read everything new, the stuck ones aside
	LastError    string    `json:"lastError,omitempty"`   // the failing polls' latest error
	LastErrorAt  time.Time `json:"lastErrorAt,omitzero"`  // when it came
	FailingSince time.Time `json:"failingSince,omitzero"` // when the polls began failing in a row
	Alarm        bool      `json:"alarm"`                 // failing for AlarmAfter or more
}

// Poller polls one anchor address via client and stores what it finds in
// store.
type Poller struct {
	client   chain.Reader
	store    *index.Store
	anchor   string
	interval time.Duration
	notifier notify.Notifier
	logf     func(format string, args ...any)
	now      func() time.Time

	// retry holds the transactions that failed in an earlier poll: the
	// next poll's walk stops at a page it knows, which may lie past them.
	// One with several records is in it too while they are being stored.
	// retryFile, when set, keeps it over a restart (retryfile.go).
	retry          map[string]failedTx // by txid
	failedSo       int                 // the latest place given in retry
	retryFile      string
	retryChanged   bool      // retry differs from what retryFile holds
	saveFailedSaid time.Time // when a failing write of retryFile was last said
	walkDownSince  time.Time // when the history began failing to read; zero while it reads

	mu       sync.Mutex
	status   Status
	loggedAt time.Time // when the error now failing was last said in the log
	alarmed  bool
}

// failedTx is a transaction awaiting a retry: the latest height the walk read
// for it (0 while unconfirmed), and its place in the order it was listed.
type failedTx struct {
	height int
	place  int
	// since is when it first failed (zero: not yet), moved on by the time the
	// history then failed to read.
	since   time.Time
	stuck   bool      // failing for stuckAfter: said in the log, not a failure of the poll
	nextTry time.Time // a stuck one is left alone until then
}

// WithLogf overrides log.Printf for the poller's failure and alarm lines.
func WithLogf(logf func(format string, args ...any)) Option {
	return func(p *Poller) { p.logf = logf }
}

// WithClock overrides time.Now, for the status, the alarm's ten minutes and a
// stuck transaction's hour.
func WithClock(now func() time.Time) Option {
	return func(p *Poller) { p.now = now }
}

// Option configures a Poller constructed by New.
type Option func(*Poller)

// WithNotifier tells the Poller to notify n of every record it newly stores
// (the same notify.Notifier direct delivery tells). A record n doesn't care
// about — no payload, not addressed — is n's business to ignore.
func WithNotifier(n notify.Notifier) Option {
	return func(p *Poller) { p.notifier = n }
}

// New builds a Poller for anchor, using DefaultInterval between passes.
func New(client chain.Reader, store *index.Store, anchor string, opts ...Option) *Poller {
	p := &Poller{client: client, store: store, anchor: anchor, interval: DefaultInterval,
		logf: log.Printf, now: time.Now, retry: map[string]failedTx{}, status: Status{OK: true}}
	for _, opt := range opts {
		opt(p)
	}
	p.loadRetries()
	return p
}

// Run polls at p.interval until stop is closed.
func (p *Poller) Run(stop <-chan struct{}) {
	ticker := time.NewTicker(p.interval)
	defer ticker.Stop()

	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			p.poll()
		}
	}
}

// poll is one tick of Run: PollOnce, then the status and the log say how it
// went. A failure is logged when it starts, again when it changes or has gone
// unsaid for relogAfter, and its alarm once, AlarmAfter into it.
func (p *Poller) poll() {
	err := p.PollOnce()
	now := p.now()

	p.mu.Lock()
	defer p.mu.Unlock()
	if err == nil {
		if !p.status.OK {
			p.logf("poll recovered: failing since %s", p.status.FailingSince.Format(time.RFC3339))
		}
		p.status = Status{OK: true, LastGoodPoll: now}
		p.alarmed, p.loggedAt = false, time.Time{}
		return
	}

	msg := err.Error()
	if p.status.OK {
		p.status.FailingSince = now
	}
	changed := msg != p.status.LastError
	p.status.OK, p.status.LastError, p.status.LastErrorAt = false, msg, now
	if p.loggedAt.IsZero() || changed || now.Sub(p.loggedAt) >= relogAfter {
		p.logf("poll failed: %s", msg)
		p.loggedAt = now
	}
	if !p.alarmed && now.Sub(p.status.FailingSince) >= AlarmAfter {
		p.alarmed = true
		p.logf("poll alarm: polls have failed since %s (%s): new messages are not reaching the Mayor", p.status.FailingSince.Format(time.RFC3339), msg)
	}
	p.status.Alarm = p.alarmed
}

// Status says when the last good poll was and what the failing ones say.
func (p *Poller) Status() Status {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.status
}

// history is what is new at the anchor: when the client can read only the
// newest pages (chain.RecentReader) it reads back to the first page it knows
// every transaction of, else the whole history.
func (p *Poller) history() ([]chain.HistoryEntry, error) {
	if recent, ok := p.client.(chain.RecentReader); ok {
		return recent.GetRecentHistory(p.anchor, p.known)
	}
	return p.client.GetHistory(p.anchor)
}

// known says the walk need not read back for txid: it is seen, or it is listed
// and so tried from the list whether the walk meets it or not. Unlocked, as
// retry is read and written by the poll's goroutine alone.
func (p *Poller) known(txid string) bool {
	_, listed := p.retry[txid]
	return listed || p.store.SeenTx(txid)
}

// PollOnce walks the anchor address's history once: every transaction not
// already seen, and every one awaiting a retry, is fetched, and every output
// of it that carries an nftgate record is stored, once. A transaction with no
// record-carrying output is still marked seen, so it isn't re-fetched on the
// next pass. A transaction that fails does not hold back the ones behind it:
// every one is tried, the failures are retried by the next poll, and the error
// names them. One that is stuck (stuckAfter) is tried every stuckEvery and left
// out of the error.
func (p *Poller) PollOnce() error {
	history, err := p.history()
	if err != nil {
		if p.walkDownSince.IsZero() {
			p.walkDownSince = p.now()
		}
		return fmt.Errorf("fetching anchor history: %w", err)
	}
	p.leaveOutWalkOutage()

	// What failed before comes first (it is older), unless the walk met it again.
	inWalk := make(map[string]bool, len(history))
	for _, entry := range history {
		inWalk[entry.TxHash] = true
	}
	todo := append(p.retriesOutside(inWalk), history...)

	var failures []error
	for _, entry := range todo {
		// One in the retry list is processed even if seen: seen says only that
		// its first record is stored.
		listed, retrying := p.retry[entry.TxHash]
		if !retrying && p.store.SeenTx(entry.TxHash) {
			continue
		}
		if listed.stuck && p.now().Before(listed.nextTry) {
			p.keepForRetry(entry) // the walk may have a newer height for it
			continue
		}

		if err := p.processTx(entry.TxHash, entry.Height); err != nil {
			p.keepForRetry(entry)
			if !p.noteFailure(entry.TxHash, err) {
				failures = append(failures, fmt.Errorf("processing tx %s: %w", entry.TxHash, err))
			}
			continue
		}
		if listed.stuck {
			p.logf("stuck transaction %s stored at last, failing since %s", entry.TxHash, listed.since.Format(time.RFC3339))
		}
		p.dropRetry(entry.TxHash)
	}
	p.saveRetries()

	if len(failures) > 3 {
		return fmt.Errorf("%d transactions failed, the first: %w", len(failures), failures[0])
	}
	return errors.Join(failures...)
}

// noteFailure times a listed transaction's failure, and reports whether it is
// stuck, saying so the first time it is.
func (p *Poller) noteFailure(txid string, err error) (stuck bool) {
	failed, now := p.retry[txid], p.now()
	if failed.since.IsZero() {
		failed.since = now
		p.retryChanged = true
	}
	if !failed.stuck && now.Sub(failed.since) >= stuckAfter {
		failed.stuck, p.retryChanged = true, true
		p.logf("transaction %s is stuck, failing since %s: kept, tried every %v, and no longer failing the poll: %v", txid, failed.since.Format(time.RFC3339), stuckEvery, err)
	}
	if failed.stuck {
		failed.nextTry = now.Add(stuckEvery)
	}
	p.retry[txid] = failed
	return failed.stuck
}

// leaveOutWalkOutage moves every waiting transaction's first failure on by the
// time the history failed to read, once it reads again: stuckAfter counts only
// the time it was working.
func (p *Poller) leaveOutWalkOutage() {
	if p.walkDownSince.IsZero() {
		return
	}
	down := p.now().Sub(p.walkDownSince)
	p.walkDownSince = time.Time{}
	for txid, failed := range p.retry {
		if failed.stuck || failed.since.IsZero() {
			continue
		}
		failed.since = failed.since.Add(down)
		p.retry[txid] = failed
		p.retryChanged = true
	}
}

// keepForRetry lists a transaction to be tried again. One already listed keeps
// its place.
func (p *Poller) keepForRetry(entry chain.HistoryEntry) {
	failed, ok := p.retry[entry.TxHash]
	if !ok {
		p.failedSo++
		failed.place = p.failedSo
	}
	if !ok || failed.height != entry.Height {
		p.retryChanged = true
	}
	failed.height = entry.Height
	p.retry[entry.TxHash] = failed
}

// dropRetry forgets a transaction that has been dealt with.
func (p *Poller) dropRetry(txid string) {
	if _, ok := p.retry[txid]; ok {
		delete(p.retry, txid)
		p.retryChanged = true
	}
}

// retriesOutside is the retries the walk did not meet, in the order they are
// tried and so indexed: by height, lowest first, then the unconfirmed, equal
// heights in the order they first failed.
func (p *Poller) retriesOutside(inWalk map[string]bool) []chain.HistoryEntry {
	var txids []string
	for txid := range p.retry {
		if !inWalk[txid] {
			txids = append(txids, txid)
		}
	}
	sort.Slice(txids, func(i, j int) bool {
		a, b := p.retry[txids[i]], p.retry[txids[j]]
		if a.height != b.height {
			// Height 0 is unconfirmed (chain.HistoryEntry): newer than any block.
			return b.height == 0 || (a.height != 0 && a.height < b.height)
		}
		return a.place < b.place
	})

	entries := make([]chain.HistoryEntry, 0, len(txids))
	for _, txid := range txids {
		entries = append(entries, chain.HistoryEntry{TxHash: txid, Height: p.retry[txid].height})
	}
	return entries
}

func (p *Poller) processTx(txid string, height int) error {
	rawTxHex, err := p.client.GetTransactionHex(txid)
	if err != nil {
		return fmt.Errorf("fetching tx hex: %w", err)
	}

	outputs, err := record.ParseTransactionOutputs(rawTxHex)
	if err != nil {
		return fmt.Errorf("parsing tx: %w", err)
	}
	signer, _ := record.ExtractSignerPublicKey(rawTxHex) // "" if the scriptSig isn't pubkey-shaped

	var records []index.Record
	for _, output := range outputs {
		decoded, ok := record.DecodeScript(output.ScriptHex)
		if !ok {
			continue
		}
		records = append(records, index.Record{
			TxID:      txid,
			Vout:      output.Vout,
			ScriptHex: output.ScriptHex,
			Height:    height,
			Payload:   decoded.Payload,
			Signer:    signer,
		})
	}

	// The first of several records marks the transaction seen, so it is listed
	// until the last is in: a failed store, or a stop, between them.
	if len(records) > 1 {
		p.keepForRetry(chain.HistoryEntry{TxHash: txid, Height: height})
	}
	// What failed before this one is on disk before this one is stored: once
	// stored, a restart's walk may stop at its page and never read back.
	p.saveRetries()

	for _, rec := range records {
		if p.store.Has(txid, rec.Vout) {
			continue // an earlier try stored it, and told of it
		}
		rec.FirstSeen = time.Now().UTC()
		stored, err := p.store.Append(rec)
		if err != nil {
			return fmt.Errorf("storing record: %w", err)
		}

		if p.notifier != nil {
			p.notifier.RecordIndexed(stored)
		}
	}

	if len(records) == 0 {
		p.store.MarkSeen(txid)
	}
	return nil
}
