package licence

import (
	"encoding/hex"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
)

// TxCache is a Reader that keeps every transaction hex it fetches on disk,
// one file per txid in dir. A transaction never changes once the chain has
// it, so a walk after a restart reads from disk whatever an earlier walk
// fetched and goes to the chain only for history it has not seen. Only
// GetTransactionHex is cached: an address's history grows, so it is always
// asked of the chain. A file that cannot be written or read back is logged
// and skipped, never an error: the chain is the source of truth.
type TxCache struct {
	Reader
	dir string
}

// NewTxCache wraps reader so transactions are kept under dir (created when
// the first one is stored).
func NewTxCache(reader Reader, dir string) *TxCache {
	return &TxCache{Reader: reader, dir: dir}
}

// GetTransactionHex returns txid's raw hex from disk, else from the wrapped
// reader (and then onto disk).
func (c *TxCache) GetTransactionHex(txid string) (string, error) {
	path, ok := c.path(txid)
	if ok {
		if raw, err := os.ReadFile(path); err == nil {
			if txHex := strings.TrimSpace(string(raw)); isHex(txHex) {
				return txHex, nil
			}
		}
	}
	txHex, err := c.Reader.GetTransactionHex(txid)
	if err != nil || !ok || !isHex(txHex) {
		return txHex, err
	}
	if err := c.store(path, txHex); err != nil {
		log.Printf("keeping transaction %s on disk failed, it will be fetched again: %v", txid, err)
	}
	return txHex, nil
}

// GetSpender asks the wrapped reader who spent an output, which never
// changes the transactions kept; chain.ErrNoSpendLookup when it cannot say.
func (c *TxCache) GetSpender(txid string, vout int) (string, bool, error) {
	if spends, ok := c.Reader.(chain.SpendReader); ok {
		return spends.GetSpender(txid, vout)
	}
	return "", false, chain.ErrNoSpendLookup
}

// Leftovers is what a walk the chain refused partway had already read, the
// address histories and who spent which output, for the next walk of the same
// key to go on from. An old "nobody spent it" or an old history hides a
// revoke, so an answer serves only while it is less than ttl old, counted from
// when it was asked for. It lives in memory only, and its owner drops it once
// a walk succeeds. Transactions never change: TxCache keeps those. One walk at
// a time may use a Leftovers.
type Leftovers struct {
	ttl       time.Duration
	now       func() time.Time
	histories map[string]readHistory
	spends    map[outpoint]readSpend
	oldest    time.Time
}

type readHistory struct {
	entries []chain.HistoryEntry
	at      time.Time
}

type readSpend struct {
	spender string
	spent   bool
	at      time.Time
}

// NewLeftovers is an empty Leftovers whose answers serve for ttl on the clock
// now.
func NewLeftovers(ttl time.Duration, now func() time.Time) *Leftovers {
	return &Leftovers{ttl: ttl, now: now, histories: map[string]readHistory{}, spends: map[outpoint]readSpend{}}
}

// Over is reader for one walk: a history or a spend l holds is answered from
// it, and one reader answers is kept in l. It is a chain.SpendReader when
// reader is one.
func (l *Leftovers) Over(reader Reader) Reader {
	l.oldest = time.Time{}
	over := &leftoverReader{Reader: reader, left: l}
	if spends, ok := reader.(chain.SpendReader); ok {
		return &leftoverSpendReader{leftoverReader: over, spends: spends}
	}
	return over
}

// Oldest is when the oldest answer the last walk took from l was asked for,
// zero when it took none: what that walk found is no newer than this.
func (l *Leftovers) Oldest() time.Time { return l.oldest }

// Expired reports that nothing in l can serve a walk any more.
func (l *Leftovers) Expired() bool {
	for _, history := range l.histories {
		if l.fresh(history.at) {
			return false
		}
	}
	for _, spend := range l.spends {
		if l.fresh(spend.at) {
			return false
		}
	}
	return true
}

func (l *Leftovers) fresh(at time.Time) bool { return l.now().Sub(at) < l.ttl }

func (l *Leftovers) used(at time.Time) {
	if l.oldest.IsZero() || at.Before(l.oldest) {
		l.oldest = at
	}
}

type leftoverReader struct {
	Reader
	left *Leftovers
}

func (r *leftoverReader) GetHistory(address string) ([]chain.HistoryEntry, error) {
	if kept, ok := r.left.histories[address]; ok && r.left.fresh(kept.at) {
		r.left.used(kept.at)
		return kept.entries, nil
	}
	at := r.left.now()
	entries, err := r.Reader.GetHistory(address)
	if err == nil {
		r.left.histories[address] = readHistory{entries: entries, at: at}
	}
	return entries, err
}

type leftoverSpendReader struct {
	*leftoverReader
	spends chain.SpendReader
}

func (r *leftoverSpendReader) GetSpender(txid string, vout int) (string, bool, error) {
	key := outpoint{txid, vout}
	if kept, ok := r.left.spends[key]; ok && r.left.fresh(kept.at) {
		r.left.used(kept.at)
		return kept.spender, kept.spent, nil
	}
	at := r.left.now()
	spender, spent, err := r.spends.GetSpender(txid, vout)
	if err == nil {
		r.left.spends[key] = readSpend{spender: spender, spent: spent, at: at}
	}
	return spender, spent, err
}

// path is the file for txid, and false for anything but a 64-digit hex txid:
// only a real txid names a file.
func (c *TxCache) path(txid string) (string, bool) {
	if len(txid) != 64 || !isHex(txid) {
		return "", false
	}
	return filepath.Join(c.dir, strings.ToLower(txid)+".hex"), true
}

// store writes txHex to path whole or not at all.
func (c *TxCache) store(path, txHex string) error {
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(c.dir, ".tx-*")
	if err != nil {
		return err
	}
	_, werr := tmp.WriteString(txHex)
	cerr := tmp.Close()
	if werr != nil || cerr != nil {
		os.Remove(tmp.Name())
		if werr != nil {
			return werr
		}
		return cerr
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return nil
}

// isHex reports whether s is a non-empty, even-length string of hex digits.
func isHex(s string) bool {
	if s == "" {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}
