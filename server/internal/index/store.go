// Package index holds the durable record index: an append-only JSONL file
// on disk, replayed into an in-memory map on start so every read is served
// from memory.
package index

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"sync"
	"time"
)

const fileName = "postern-index.jsonl"

// replayBatchBytes is the size of the buffers the file is read into, one for
// each decoder's turn, and replayInFlightBytes is how much of them may be
// handed on and not yet applied (a buffer grown past that for one very long
// line goes through alone).
const (
	replayBatchBytes    = 256 << 10
	replayInFlightBytes = 8 << 20
)

// reportLoad writes the one line saying what Open loaded. It has its own
// logger: the standard one hears from replay only when the file is wrong.
var reportLoad = log.New(os.Stderr, "", log.LstdFlags).Printf

// Record is one output the poller found carrying an nftgate record, or one
// record script delivered directly (docs/protocol.md §9). Payload is only
// set for a version-1 record whose payload parsed as JSON — the backend
// never decrypts it, just stores it as opaque JSON. Chain is set only on a
// direct record: sha256(previous direct record's chain || its txid), hex.
// SignerApps is set only on a direct record whose signer held app licences:
// the apps they named when it arrived (docs/protocol.md §19).
type Record struct {
	Seq       uint64          `json:"seq"`
	TxID      string          `json:"txid"`
	Vout      int             `json:"vout"`
	ScriptHex string          `json:"scriptHex"`
	Height    int             `json:"height"`
	FirstSeen time.Time       `json:"firstSeen"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	Signer    string          `json:"signer,omitempty"`
	Chain     string          `json:"chain,omitempty"`
	// SignerApps names the apps the signer's licences opened (§19).
	SignerApps []string `json:"signer_apps,omitempty"`
}

// Store is the in-memory index, backed by an append-only JSONL file. Safe
// for concurrent use.
type Store struct {
	mu      sync.Mutex
	file    *os.File
	records []Record
	seenTx  map[string]bool
	firstOf map[string]int // txid -> index in records of its first record
	nextSeq uint64
	chain   [sha256.Size]byte // the last direct record's chain; zero before the first
	size    int64             // bytes of whole lines in the file: where the next append begins

	afterWrite func() error // test seam: runs between writing a line and syncing it
}

// Open loads dir/postern-index.jsonl into memory (creating dir and the file
// if neither exists yet) and returns a Store ready for Append and Since.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("creating data directory %s: %w", dir, err)
	}

	path := filepath.Join(dir, fileName)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o644)
	if err != nil {
		return nil, fmt.Errorf("opening index file %s: %w", path, err)
	}

	store := &Store{
		file:    file,
		seenTx:  make(map[string]bool),
		firstOf: make(map[string]int),
	}

	started := time.Now()
	if err := store.replay(file, path); err != nil {
		file.Close()
		return nil, err
	}
	reportLoad("index %s: loaded %d records, %d bytes in %.1f seconds", path, len(store.records), store.size, time.Since(started).Seconds())

	return store, nil
}

// replay reads every line of file into memory. A last line with no newline
// that does not parse is a torn append (a crash mid-write): it is logged with
// its byte offset and the file is truncated back to the last whole line. A
// last line with no newline that does parse is a whole record that lost only
// its newline, so the newline is written back. A bad line anywhere else
// refuses, since that is damage rather than a crash.
//
// Decoding is most of the work, so it is spread over the cores: one goroutine
// reads the file into buffers of whole lines, GOMAXPROCS of them decode the
// buffers, and this one applies them in the file's order, so the first bad line
// of the file is the one reported. No goroutine outlives the call.
func (s *Store) replay(file *os.File, path string) error {
	// Every buffer takes at least replayBatchBytes of the budget, so with this
	// many places a send never blocks.
	queued := replayInFlightBytes/replayBatchBytes + 2
	ordered := make(chan *lineBatch, queued) // to apply, in the file's order
	undecoded := make(chan *lineBatch, queued)
	spare := make(chan []byte, queued) // applied buffers, to read into again
	room := newByteBudget(replayInFlightBytes)

	var running sync.WaitGroup
	defer running.Wait()
	defer room.stop() // runs first: it frees a reader waiting for room

	running.Add(1)
	go func() {
		defer running.Done()
		defer close(ordered)
		defer close(undecoded)
		readBatches(file, room, spare, ordered, undecoded)
	}()
	for range runtime.GOMAXPROCS(0) {
		running.Add(1)
		go func() {
			defer running.Done()
			for batch := range undecoded {
				batch.decode(path)
			}
		}()
	}

	var offset int64
	for batch := range ordered {
		<-batch.done
		for _, line := range batch.decoded {
			if !line.blank {
				if line.err != nil {
					if !line.unterminated {
						return line.err
					}
					log.Printf("index %s: torn last line at byte offset %d (%d bytes), truncating it", path, offset, line.size)
					if err := file.Truncate(offset); err != nil {
						return fmt.Errorf("truncating torn line in %s: %w", path, err)
					}
					break // the last line of the file
				}
				s.noteChain(line.rec)
				s.remember(line.rec)
				if line.rec.Seq > s.nextSeq {
					s.nextSeq = line.rec.Seq
				}
			}
			offset += int64(line.size)
			if line.unterminated {
				// The last line, so the reader has finished with the file.
				if _, err := file.Write([]byte{'\n'}); err != nil {
					return fmt.Errorf("ending the last line of %s: %w", path, err)
				}
				offset++
			}
		}
		if batch.readErr != nil {
			return fmt.Errorf("replaying %s: %w", path, batch.readErr)
		}
		room.release(cap(batch.data))
		// Nothing decoded points into data: Unmarshal copies what it keeps.
		if cap(batch.data) == replayBatchBytes {
			select {
			case spare <- batch.data:
			default:
			}
		}
	}
	s.size = offset
	return nil
}

// lineBatch is a run of the file's lines, in order. decoded is the decoder's,
// ready once done is closed.
type lineBatch struct {
	data    []byte // whole lines; only the file's last may lack its newline
	readErr error  // what stopped the reading after them

	decoded []decodedLine
	done    chan struct{}
}

type decodedLine struct {
	rec          Record
	err          error
	size         int // bytes the line takes in the file
	unterminated bool
	blank        bool
}

// decode decodes the batch's lines, stopping at the first bad one: nothing
// after it is applied.
func (b *lineBatch) decode(path string) {
	defer close(b.done)
	b.decoded = make([]decodedLine, 0, bytes.Count(b.data, []byte("\n"))+1)
	for rest := b.data; len(rest) > 0; {
		body, after, ended := bytes.Cut(rest, []byte("\n"))
		line := decodedLine{size: len(rest) - len(after), unterminated: !ended}
		rest = after
		if len(bytes.TrimSpace(body)) == 0 {
			line.blank = true
		} else {
			line.rec, line.err = decodeLine(body, path)
		}
		b.decoded = append(b.decoded, line)
		if line.err != nil {
			return
		}
	}
}

// readBatches reads file to its end, handing each buffer of whole lines to both
// channels once room has space for it. It returns early when room is stopped.
func readBatches(file io.Reader, room *byteBudget, spare <-chan []byte, ordered, undecoded chan<- *lineBatch) {
	var carry []byte // the start of a line whose end is not yet read
	for done := false; !done; {
		var data []byte
		select {
		case data = <-spare:
		default:
			data = make([]byte, 0, replayBatchBytes)
		}
		data = append(data[:0], carry...)
		batch := &lineBatch{done: make(chan struct{})}
		whole := 0 // bytes of data to hand on
		for {
			n, err := io.ReadFull(file, data[len(data):cap(data)])
			data = data[:len(data)+n]
			if err == io.EOF || err == io.ErrUnexpectedEOF {
				done, whole = true, len(data)
				break
			}
			whole = bytes.LastIndexByte(data, '\n') + 1
			if err != nil {
				done, batch.readErr = true, err
				break
			}
			if whole > 0 {
				break
			}
			data = slices.Grow(data, cap(data)) // a line longer than the buffer
		}
		carry = append(carry[:0], data[whole:]...)
		batch.data = data[:whole]
		if !room.acquire(cap(batch.data)) {
			return
		}
		ordered <- batch
		undecoded <- batch
	}
}

// byteBudget bounds the bytes read and not yet applied.
type byteBudget struct {
	mu      sync.Mutex
	changed *sync.Cond
	held    int
	max     int
	stopped bool
}

func newByteBudget(max int) *byteBudget {
	b := &byteBudget{max: max}
	b.changed = sync.NewCond(&b.mu)
	return b
}

// acquire waits until n more bytes fit, or nothing is held, and takes them. It
// reports false once the budget is stopped.
func (b *byteBudget) acquire(n int) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	for !b.stopped && b.held > 0 && b.held+n > b.max {
		b.changed.Wait()
	}
	if b.stopped {
		return false
	}
	b.held += n
	return true
}

func (b *byteBudget) release(n int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.held -= n
	b.changed.Signal()
}

func (b *byteBudget) stop() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.stopped = true
	b.changed.Signal()
}

// decodeLine is what replay decodes a line with. A test seam.
var decodeLine = parseLine

// parseLine decodes one JSONL line, checking its chain is well formed.
func parseLine(line []byte, path string) (Record, error) {
	var rec Record
	if err := json.Unmarshal(line, &rec); err != nil {
		return Record{}, fmt.Errorf("replaying %s: %w", path, err)
	}
	if rec.Chain != "" {
		chain, err := hex.DecodeString(rec.Chain)
		if err != nil || len(chain) != sha256.Size {
			return Record{}, fmt.Errorf("replaying %s: record %d has a malformed chain %q", path, rec.Seq, rec.Chain)
		}
	}
	return rec, nil
}

// noteChain makes rec's chain (already checked by parseLine) the last one.
func (s *Store) noteChain(rec Record) {
	if rec.Chain != "" {
		chain, _ := hex.DecodeString(rec.Chain)
		copy(s.chain[:], chain)
	}
}

// Close closes the underlying file. The in-memory index remains readable
// but Append will fail afterwards.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.file.Close()
}

// Append assigns the next sequence number to rec, persists it, marks its
// txid seen, and returns the stored copy (with Seq set).
func (s *Store) Append(rec Record) (Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.appendLocked(rec)
}

// AppendDirect stores a directly delivered record (docs/protocol.md §9),
// unless a record with its txid is already stored, in which case that
// record is returned unchanged with created=false. A new record gets the
// next sequence number and its Chain: sha256(previous direct record's chain
// || []byte(rec.TxID)), hex, with 32 zero bytes before the first. The check,
// the chain and the append happen under one lock, so concurrent deliveries
// of the same script store it once and never fork the chain.
func (s *Store) AppendDirect(rec Record) (stored Record, created bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if i, ok := s.firstOf[rec.TxID]; ok {
		return s.records[i], false, nil
	}

	chain := sha256.Sum256(append(append([]byte{}, s.chain[:]...), rec.TxID...))
	rec.Chain = hex.EncodeToString(chain[:])
	stored, err = s.appendLocked(rec)
	if err != nil {
		return Record{}, false, err
	}
	s.chain = chain
	return stored, true, nil
}

// appendLocked is Append's body. Callers must hold s.mu.
func (s *Store) appendLocked(rec Record) (Record, error) {
	if s.nextSeq+1 == 0 { // guard against uint64 overflow wraparound
		return Record{}, fmt.Errorf("sequence number overflow")
	}
	rec.Seq = s.nextSeq + 1

	line, err := json.Marshal(rec)
	if err != nil {
		return Record{}, fmt.Errorf("marshaling record: %w", err)
	}
	line = append(line, '\n')
	if _, err := s.file.Write(line); err != nil {
		s.cutBack()
		return Record{}, fmt.Errorf("writing record: %w", err)
	}
	if s.afterWrite != nil {
		if err := s.afterWrite(); err != nil {
			s.cutBack()
			return Record{}, fmt.Errorf("syncing index file: %w", err)
		}
	}
	if err := s.file.Sync(); err != nil {
		s.cutBack()
		return Record{}, fmt.Errorf("syncing index file: %w", err)
	}

	s.size += int64(len(line))
	s.nextSeq = rec.Seq
	s.remember(rec)
	return rec, nil
}

// cutBack drops whatever a failed append left after the last whole line, so
// the next append does not land behind a partial one. If even that fails, the
// next Open finds the torn tail and truncates it.
func (s *Store) cutBack() {
	if err := s.file.Truncate(s.size); err != nil {
		log.Printf("index: cutting back a failed append to byte offset %d: %v", s.size, err)
	}
}

// remember adds rec to the in-memory index. Callers must hold s.mu (or be
// Open, before the store is shared).
func (s *Store) remember(rec Record) {
	if _, ok := s.firstOf[rec.TxID]; !ok {
		s.firstOf[rec.TxID] = len(s.records)
	}
	s.records = append(s.records, rec)
	s.seenTx[rec.TxID] = true
}

// Head returns the latest sequence number stored (0 if the index is empty).
func (s *Store) Head() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.nextSeq
}

// Since returns every record with a sequence number greater than since, in
// the order they were appended (oldest first), along with the current head
// sequence number (0 if the index is empty).
func (s *Store) Since(since uint64) ([]Record, uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := []Record{}
	for _, rec := range s.records {
		if rec.Seq > since {
			out = append(out, rec)
		}
	}

	head := s.nextSeq
	if head < since {
		head = since
	}
	return out, head
}

// SinceLimit is Since with a page size: at most n records with a sequence
// number greater than since, oldest first (n <= 0 takes them all). When the
// page stops short of the head, more is true and next is the last taken
// record's sequence number, the cursor for the following page; otherwise next
// is the head, as Since answers it.
func (s *Store) SinceLimit(since uint64, n int) (page []Record, next uint64, more bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	// records are in append order, so their Seq ascends: find the first after since.
	start := sort.Search(len(s.records), func(i int) bool { return s.records[i].Seq > since })
	end := len(s.records)
	if n > 0 && end-start > n {
		end = start + n
		more = true
	}
	page = append([]Record{}, s.records[start:end]...)

	if more {
		return page, page[len(page)-1].Seq, true
	}
	next = s.nextSeq
	if next < since {
		next = since
	}
	return page, next, false
}

// ByTxID returns every stored record of the transaction txid, oldest first
// (empty, never nil, when it has none).
func (s *Store) ByTxID(txid string) []Record {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Record{}
	for _, rec := range s.records {
		if rec.TxID == txid {
			out = append(out, rec)
		}
	}
	return out
}

// Any reports whether any stored record satisfies match.
func (s *Store) Any(match func(Record) bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, rec := range s.records {
		if match(rec) {
			return true
		}
	}
	return false
}

// Has reports whether output vout of the transaction txid is stored. SeenTx is
// true from a transaction's first record; this says which of them are in.
func (s *Store) Has(txid string, vout int) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	first, ok := s.firstOf[txid]
	return ok && slices.ContainsFunc(s.records[first:], func(rec Record) bool {
		return rec.TxID == txid && rec.Vout == vout
	})
}

// SeenTx reports whether txid has already been processed (whether or not it
// carried any record-bearing outputs).
func (s *Store) SeenTx(txid string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seenTx[txid]
}

// MarkSeen marks txid processed without storing a record for it — used for
// a transaction whose outputs carried no record, so the poller doesn't
// re-fetch it every pass. Not persisted: a restart simply re-checks it once,
// which is harmless since it still finds nothing to store.
func (s *Store) MarkSeen(txid string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seenTx[txid] = true
}
