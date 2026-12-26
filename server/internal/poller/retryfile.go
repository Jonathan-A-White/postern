package poller

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// WithRetryFile keeps the retry list in path, so a restart goes on from it:
// the next walk stops at a page it knows, which may lie past a transaction
// that failed before the restart. Without it the list lives in memory only.
func WithRetryFile(path string) Option {
	return func(p *Poller) { p.retryFile = path }
}

// keptRetry is one entry of the retry file: a failedTx and its txid. Since is
// absent in a file an older backend wrote, and in an entry that has not failed.
type keptRetry struct {
	TxID   string    `json:"txid"`
	Height int       `json:"height"`
	Place  int       `json:"place"`
	Since  time.Time `json:"since,omitzero"`
	Stuck  bool      `json:"stuck,omitempty"` // said in the log already
}

// loadRetries reads the retry file into the list. A missing file is an empty
// list. One that cannot be read is said once and set aside, and the list
// starts empty: it never stops the backend from starting.
func (p *Poller) loadRetries() {
	if p.retryFile == "" {
		return
	}
	var kept []keptRetry
	raw, err := os.ReadFile(p.retryFile)
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	if err == nil {
		err = json.Unmarshal(raw, &kept)
	}
	if err != nil {
		aside := p.retryFile + ".unreadable"
		if renameErr := os.Rename(p.retryFile, aside); renameErr != nil {
			p.logf("reading the retry list %s failed, starting with an empty one (setting it aside failed: %v): %v", p.retryFile, renameErr, err)
			return
		}
		p.logf("reading the retry list %s failed, set aside as %s, starting with an empty one: %v", p.retryFile, aside, err)
		return
	}
	for _, entry := range kept {
		since := entry.Since
		if since.IsZero() {
			// Its hour counts from this load, and the next write keeps that.
			since, p.retryChanged = p.now(), true
		}
		p.retry[entry.TxID] = failedTx{height: entry.Height, place: entry.Place, since: since, stuck: entry.Stuck}
		p.failedSo = max(p.failedSo, entry.Place)
	}
}

// saveRetries writes the list to the retry file if it changed since it was
// last written. A write that fails is logged (again only after relogAfter,
// while writes go on failing) and tried again at the next call.
func (p *Poller) saveRetries() {
	if p.retryFile == "" || !p.retryChanged {
		return
	}
	if err := p.writeRetries(); err != nil {
		if now := p.now(); p.saveFailedSaid.IsZero() || now.Sub(p.saveFailedSaid) >= relogAfter {
			p.logf("writing the retry list %s failed, a restart now could lose a failed transaction: %v", p.retryFile, err)
			p.saveFailedSaid = now
		}
		return
	}
	p.retryChanged, p.saveFailedSaid = false, time.Time{}
}

// writeRetries puts the whole list in the retry file, or leaves the file as
// it was.
func (p *Poller) writeRetries() error {
	kept := make([]keptRetry, 0, len(p.retry))
	for txid, failed := range p.retry {
		kept = append(kept, keptRetry{TxID: txid, Height: failed.height, Place: failed.place, Since: failed.since, Stuck: failed.stuck})
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].Place < kept[j].Place })
	raw, err := json.Marshal(kept)
	if err != nil {
		return err
	}

	dir := filepath.Dir(p.retryFile)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".poller-retries-*")
	if err != nil {
		return err
	}
	_, werr := tmp.Write(raw)
	serr := tmp.Sync()
	cerr := tmp.Close()
	err = errors.Join(werr, serr, cerr)
	if err == nil {
		err = os.Rename(tmp.Name(), p.retryFile)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}
