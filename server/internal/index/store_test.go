package index

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/iotest"
	"time"
)

func newRecord(txid string, vout int) Record {
	return Record{
		TxID:      txid,
		Vout:      vout,
		ScriptHex: "00",
		Height:    100,
		FirstSeen: time.Date(2026, 9, 24, 12, 0, 0, 0, time.UTC),
		Payload:   json.RawMessage(`{"kind":"msg"}`),
	}
}

func TestAppendAssignsSequenceNumbers(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	first, err := store.Append(newRecord("tx1", 0))
	if err != nil {
		t.Fatalf("Append: %v", err)
	}
	second, err := store.Append(newRecord("tx2", 0))
	if err != nil {
		t.Fatalf("Append: %v", err)
	}

	if first.Seq != 1 {
		t.Fatalf("first.Seq = %d, want 1", first.Seq)
	}
	if second.Seq != 2 {
		t.Fatalf("second.Seq = %d, want 2", second.Seq)
	}
}

func TestSinceReturnsOnlyLaterRecordsAndNextSeq(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	store.Append(newRecord("tx1", 0))
	store.Append(newRecord("tx2", 0))
	store.Append(newRecord("tx3", 0))

	records, next := store.Since(1)
	if len(records) != 2 {
		t.Fatalf("len(records) = %d, want 2", len(records))
	}
	if records[0].TxID != "tx2" || records[1].TxID != "tx3" {
		t.Fatalf("records = %v, want tx2, tx3", records)
	}
	if next != 3 {
		t.Fatalf("next = %d, want 3", next)
	}
}

func TestSinceZeroReturnsEverythingOldestFirst(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	store.Append(newRecord("tx1", 0))
	store.Append(newRecord("tx2", 0))

	records, next := store.Since(0)
	if len(records) != 2 {
		t.Fatalf("len(records) = %d, want 2", len(records))
	}
	if records[0].TxID != "tx1" {
		t.Fatalf("records[0].TxID = %q, want tx1 (oldest first)", records[0].TxID)
	}
	if next != 2 {
		t.Fatalf("next = %d, want 2", next)
	}
}

func TestSinceAtHeadReturnsNoRecordsAndCurrentHead(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	store.Append(newRecord("tx1", 0))

	records, next := store.Since(1)
	if len(records) != 0 {
		t.Fatalf("len(records) = %d, want 0", len(records))
	}
	if next != 1 {
		t.Fatalf("next = %d, want 1", next)
	}
}

func TestSeenTx(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	if store.SeenTx("tx1") {
		t.Fatal("SeenTx(tx1) = true before it was ever marked")
	}
	store.MarkSeen("tx1")
	if !store.SeenTx("tx1") {
		t.Fatal("SeenTx(tx1) = false after MarkSeen")
	}

	store.Append(newRecord("tx2", 0))
	if !store.SeenTx("tx2") {
		t.Fatal("SeenTx(tx2) = false after Append — Append should mark its txid seen too")
	}
}

func TestIndexSurvivesRestart(t *testing.T) {
	dir := t.TempDir()

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	store.Append(newRecord("tx1", 0))
	store.Append(newRecord("tx1", 1))
	store.Append(newRecord("tx2", 0))
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("Open (reload): %v", err)
	}
	defer reopened.Close()

	records, next := reopened.Since(0)
	if len(records) != 3 {
		t.Fatalf("len(records) = %d, want 3", len(records))
	}
	if next != 3 {
		t.Fatalf("next = %d, want 3", next)
	}
	if !reopened.SeenTx("tx1") || !reopened.SeenTx("tx2") {
		t.Fatal("reloaded store should mark every replayed txid seen")
	}

	// A fourth record appended after reload continues the sequence rather
	// than restarting it.
	fourth, err := reopened.Append(newRecord("tx3", 0))
	if err != nil {
		t.Fatalf("Append after reload: %v", err)
	}
	if fourth.Seq != 4 {
		t.Fatalf("fourth.Seq = %d, want 4 (continuing after replay)", fourth.Seq)
	}
}

func TestOpenCreatesDataDirectory(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nested", "data")

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	if _, err := store.Append(newRecord("tx1", 0)); err != nil {
		t.Fatalf("Append: %v", err)
	}
}

func directRecord(id string) Record {
	return Record{
		TxID:      id,
		ScriptHex: "006a",
		FirstSeen: time.Date(2026, 9, 28, 12, 0, 0, 0, time.UTC),
		Payload:   json.RawMessage(`{"kind":"msg"}`),
		Signer:    "02aa",
	}
}

// wantChain is sha256(prev || id), hex, with prev the previous chain decoded
// from hex (64 zeros for the first direct record).
func wantChain(t *testing.T, prevHex, id string) string {
	t.Helper()
	prev, err := hex.DecodeString(prevHex)
	if err != nil {
		t.Fatalf("decoding prev chain: %v", err)
	}
	sum := sha256.Sum256(append(prev, []byte(id)...))
	return hex.EncodeToString(sum[:])
}

var zeroChain = strings.Repeat("0", 64)

func TestAppendDirectChainsEveryDirectRecordInOrder(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	first, created, err := store.AppendDirect(directRecord("direct:aa"))
	if err != nil || !created {
		t.Fatalf("AppendDirect: created=%v err=%v, want a new record", created, err)
	}
	if first.Chain != wantChain(t, zeroChain, "direct:aa") {
		t.Fatalf("first.Chain = %q, want sha256(32 zero bytes || id)", first.Chain)
	}

	// A chain record in between is not part of the direct chain.
	if _, err := store.Append(newRecord("tx1", 0)); err != nil {
		t.Fatalf("Append: %v", err)
	}

	second, _, err := store.AppendDirect(directRecord("direct:bb"))
	if err != nil {
		t.Fatalf("AppendDirect: %v", err)
	}
	if second.Seq != 3 {
		t.Fatalf("second.Seq = %d, want 3", second.Seq)
	}
	if second.Chain != wantChain(t, first.Chain, "direct:bb") {
		t.Fatalf("second.Chain = %q, want sha256(first.Chain || id)", second.Chain)
	}

	records, _ := store.Since(0)
	if records[1].Chain != "" {
		t.Fatalf("chain record carries Chain %q, want none", records[1].Chain)
	}
}

func TestAppendDirectIsIdempotentByTxID(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	first, _, err := store.AppendDirect(directRecord("direct:aa"))
	if err != nil {
		t.Fatalf("AppendDirect: %v", err)
	}
	again, created, err := store.AppendDirect(directRecord("direct:aa"))
	if err != nil {
		t.Fatalf("AppendDirect (repeat): %v", err)
	}
	if created {
		t.Fatal("created = true for a repeat, want false")
	}
	if again.Seq != first.Seq || again.Chain != first.Chain {
		t.Fatalf("repeat = seq %d chain %s, want the stored seq %d chain %s", again.Seq, again.Chain, first.Seq, first.Chain)
	}
	if records, head := store.Since(0); len(records) != 1 || head != 1 {
		t.Fatalf("records = %d, head = %d, want one record stored once", len(records), head)
	}

	// The chain did not advance for the repeat.
	next, _, err := store.AppendDirect(directRecord("direct:bb"))
	if err != nil {
		t.Fatalf("AppendDirect: %v", err)
	}
	if next.Chain != wantChain(t, first.Chain, "direct:bb") {
		t.Fatalf("next.Chain = %q, want it chained onto the first record only", next.Chain)
	}
}

func TestAppendDirectChainSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	first, _, err := store.AppendDirect(directRecord("direct:aa"))
	if err != nil {
		t.Fatalf("AppendDirect: %v", err)
	}
	store.Append(newRecord("tx1", 0))
	store.Close()

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("Open (reload): %v", err)
	}
	defer reopened.Close()

	if _, created, _ := reopened.AppendDirect(directRecord("direct:aa")); created {
		t.Fatal("a replayed direct record was stored again after restart")
	}
	second, _, err := reopened.AppendDirect(directRecord("direct:bb"))
	if err != nil {
		t.Fatalf("AppendDirect after reload: %v", err)
	}
	if second.Chain != wantChain(t, first.Chain, "direct:bb") {
		t.Fatalf("second.Chain = %q, want it chained onto the replayed first record", second.Chain)
	}
}

func TestHeadIsTheLatestSequenceNumber(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	if store.Head() != 0 {
		t.Fatalf("Head() = %d on an empty index, want 0", store.Head())
	}
	store.Append(newRecord("tx1", 0))
	store.AppendDirect(directRecord("direct:aa"))
	if store.Head() != 2 {
		t.Fatalf("Head() = %d, want 2", store.Head())
	}
}

func TestSignerAppsSurviveRestart(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if _, _, err := store.AppendDirect(Record{TxID: "direct:aa", Signer: "02ab", SignerApps: []string{"cairn"}}); err != nil {
		t.Fatalf("AppendDirect: %v", err)
	}
	store.Close()

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("Open (reopen): %v", err)
	}
	defer reopened.Close()
	records, _ := reopened.Since(0)
	if len(records) != 1 || len(records[0].SignerApps) != 1 || records[0].SignerApps[0] != "cairn" {
		t.Fatalf("records = %+v, want one record whose signer_apps is [cairn]", records)
	}
}

// writeIndex seeds dir with two whole records and returns the file's path
// and the bytes of those two lines.
func writeIndex(t *testing.T, dir string) (string, []byte) {
	t.Helper()
	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	store.Append(newRecord("tx1", 0))
	store.Append(newRecord("tx2", 0))
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	path := filepath.Join(dir, fileName)
	whole, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading index: %v", err)
	}
	return path, whole
}

func appendBytes(t *testing.T, path string, b []byte) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatalf("opening index: %v", err)
	}
	defer f.Close()
	if _, err := f.Write(b); err != nil {
		t.Fatalf("writing index: %v", err)
	}
}

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return &buf
}

func TestOpenTruncatesATornLastLine(t *testing.T) {
	dir := t.TempDir()
	path, whole := writeIndex(t, dir)
	appendBytes(t, path, []byte(`{"seq":3,"txid":"tx3","vout":0,"scri`))
	logged := captureLog(t)

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open with a torn last line: %v", err)
	}
	defer store.Close()

	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading index: %v", err)
	}
	if !bytes.Equal(got, whole) {
		t.Fatalf("file after Open = %q, want it cut back to the last whole line %q", got, whole)
	}
	lines := strings.Split(strings.TrimSpace(logged.String()), "\n")
	if len(lines) != 1 || lines[0] == "" {
		t.Fatalf("logged %d lines (%q), want exactly one", len(lines), logged.String())
	}
	if want := strconv.Itoa(len(whole)); !strings.Contains(lines[0], want) {
		t.Fatalf("log line %q does not name the byte offset %s", lines[0], want)
	}

	records, head := store.Since(0)
	if len(records) != 2 || head != 2 {
		t.Fatalf("got %d records, head %d; want the 2 whole records, head 2", len(records), head)
	}
	third, err := store.Append(newRecord("tx3", 0))
	if err != nil {
		t.Fatalf("Append after truncation: %v", err)
	}
	if third.Seq != 3 {
		t.Fatalf("third.Seq = %d, want 3", third.Seq)
	}
}

func TestOpenAfterTruncationReplaysEverythingAppendedSince(t *testing.T) {
	dir := t.TempDir()
	path, _ := writeIndex(t, dir)
	appendBytes(t, path, []byte(`{"seq":3,"tx`))
	captureLog(t)

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	store.Append(newRecord("tx3", 0))
	store.Close()

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("Open (reload): %v", err)
	}
	defer reopened.Close()
	if records, _ := reopened.Since(0); len(records) != 3 {
		t.Fatalf("len(records) = %d, want 3", len(records))
	}
}

func TestOpenKeepsAWholeLastRecordThatLacksItsNewline(t *testing.T) {
	dir := t.TempDir()
	path, whole := writeIndex(t, dir)
	line, err := json.Marshal(Record{Seq: 3, TxID: "tx3", ScriptHex: "00"})
	if err != nil {
		t.Fatal(err)
	}
	appendBytes(t, path, line) // crash after the record, before its newline
	logged := captureLog(t)

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if logged.Len() != 0 {
		t.Fatalf("logged %q for a whole record, want nothing", logged.String())
	}
	if _, err := store.Append(newRecord("tx4", 0)); err != nil {
		t.Fatalf("Append: %v", err)
	}
	store.Close()

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("Open (reload): %v", err)
	}
	defer reopened.Close()
	records, _ := reopened.Since(0)
	if len(records) != 4 {
		t.Fatalf("len(records) = %d, want 4 (the whole record kept, the new one on its own line)", len(records))
	}
	got, _ := os.ReadFile(path)
	if !bytes.HasPrefix(got, whole) {
		t.Fatalf("the first two lines changed: %q", got)
	}
}

func TestOpenRefusesAMalformedLineInTheMiddle(t *testing.T) {
	dir := t.TempDir()
	path, whole := writeIndex(t, dir)
	lines := bytes.SplitAfter(whole, []byte("\n"))
	broken := append([]byte{}, lines[0]...)
	broken = append(broken, []byte("{not json}\n")...)
	broken = append(broken, lines[1]...)
	if err := os.WriteFile(path, broken, 0o644); err != nil {
		t.Fatal(err)
	}

	if store, err := Open(dir); err == nil {
		store.Close()
		t.Fatal("Open succeeded over a malformed middle line, want an error")
	}
	got, _ := os.ReadFile(path)
	if !bytes.Equal(got, broken) {
		t.Fatal("a refused Open must leave the file as it was")
	}
}

func TestOpenRefusesAMalformedLastLineThatEndsInANewline(t *testing.T) {
	dir := t.TempDir()
	path, _ := writeIndex(t, dir)
	appendBytes(t, path, []byte("{not json}\n"))

	if store, err := Open(dir); err == nil {
		store.Close()
		t.Fatal("Open succeeded over a complete but malformed last line, want an error")
	}
}

func TestAFailedAppendLeavesTheFileReadableOnTheNextOpen(t *testing.T) {
	dir := t.TempDir()
	path, whole := writeIndex(t, dir)

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	store.Close()
	if _, err := store.Append(newRecord("tx3", 0)); err == nil {
		t.Fatal("Append on a closed store succeeded, want an error")
	}
	got, _ := os.ReadFile(path)
	if !bytes.Equal(got, whole) {
		t.Fatalf("a failed Append changed the file: %q", got)
	}

	reopened, err := Open(dir)
	if err != nil {
		t.Fatalf("Open after a failed Append: %v", err)
	}
	defer reopened.Close()
	if records, _ := reopened.Since(0); len(records) != 2 {
		t.Fatalf("len(records) = %d, want 2", len(records))
	}
}

func TestAnAppendThatWritesPartAndFailsIsCutBack(t *testing.T) {
	dir := t.TempDir()
	path, whole := writeIndex(t, dir)
	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	store.afterWrite = func() error { return errors.New("disk full") }
	if _, err := store.Append(newRecord("tx3", 0)); err == nil {
		t.Fatal("Append succeeded though the sync failed")
	}
	got, _ := os.ReadFile(path)
	if !bytes.Equal(got, whole) {
		t.Fatalf("file after a failed Append = %q, want the partial line cut back to %q", got, whole)
	}
	if store.Head() != 2 {
		t.Fatalf("Head = %d after a failed Append, want 2", store.Head())
	}

	store.afterWrite = nil
	next, err := store.Append(newRecord("tx3", 0))
	if err != nil {
		t.Fatalf("Append after the failure: %v", err)
	}
	if next.Seq != 3 {
		t.Fatalf("next.Seq = %d, want 3", next.Seq)
	}
}

func TestSinceLimitPagesInOrderAndEndsAtTheHead(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()
	for _, id := range []string{"tx1", "tx2", "tx3", "tx4", "tx5"} {
		store.Append(newRecord(id, 0))
	}

	page, next, more := store.SinceLimit(0, 2)
	if len(page) != 2 || page[0].TxID != "tx1" || page[1].TxID != "tx2" {
		t.Fatalf("first page = %v, want tx1, tx2", page)
	}
	if next != 2 || !more {
		t.Fatalf("first page: next = %d, more = %v; want 2, true", next, more)
	}

	var drained []string
	cursor := uint64(0)
	for {
		page, next, more = store.SinceLimit(cursor, 2)
		for _, rec := range page {
			drained = append(drained, rec.TxID)
		}
		cursor = next
		if !more {
			break
		}
	}
	if got := strings.Join(drained, ","); got != "tx1,tx2,tx3,tx4,tx5" {
		t.Fatalf("drained %s, want all five in order with no duplicate", got)
	}
	if cursor != 5 {
		t.Fatalf("final next = %d, want the head 5", cursor)
	}
}

func TestSinceLimitExactFitIsNotMoreAndEmptyPageKeepsTheCursor(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()
	store.Append(newRecord("tx1", 0))
	store.Append(newRecord("tx2", 0))

	page, next, more := store.SinceLimit(0, 2)
	if len(page) != 2 || next != 2 || more {
		t.Fatalf("exact fit: %d records, next %d, more %v; want 2, 2, false", len(page), next, more)
	}
	page, next, more = store.SinceLimit(7, 2)
	if len(page) != 0 || next != 7 || more {
		t.Fatalf("since past the head: %d records, next %d, more %v; want 0, 7, false", len(page), next, more)
	}
}

func TestByTxIDReturnsEveryRecordOfThatTransaction(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()
	store.Append(newRecord("tx1", 0))
	store.Append(newRecord("tx2", 0))
	store.Append(newRecord("tx2", 1))

	got := store.ByTxID("tx2")
	if len(got) != 2 || got[0].Vout != 0 || got[1].Vout != 1 {
		t.Fatalf("ByTxID(tx2) = %+v, want its two outputs oldest first", got)
	}
	if got := store.ByTxID("nope"); got == nil || len(got) != 0 {
		t.Fatalf("ByTxID(nope) = %#v, want an empty, non-nil slice", got)
	}
}

// writeLines writes each record as one line of dir's index file.
func writeLines(t testing.TB, dir string, records []Record) {
	t.Helper()
	var b strings.Builder
	for _, rec := range records {
		line, err := json.Marshal(rec)
		if err != nil {
			t.Fatal(err)
		}
		b.Write(line)
		b.WriteByte('\n')
	}
	if err := os.WriteFile(filepath.Join(dir, fileName), []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
}

// sizedRecord is a record whose line is a little over n bytes long.
func sizedRecord(seq int, n int) Record {
	rec := newRecord("tx"+strconv.Itoa(seq), 0)
	rec.Seq = uint64(seq)
	rec.ScriptHex = strings.Repeat("a", n)
	return rec
}

// seam puts fn between replay and the real decoder for the length of the test.
func seam(t *testing.T, fn func(line []byte)) {
	t.Helper()
	real := decodeLine
	decodeLine = func(line []byte, path string) (Record, error) {
		fn(line)
		return real(line, path)
	}
	t.Cleanup(func() { decodeLine = real })
}

func setProcs(t *testing.T, n int) {
	t.Helper()
	old := runtime.GOMAXPROCS(n)
	t.Cleanup(func() { runtime.GOMAXPROCS(old) })
}

// Postern was down for 100 s at a backend swap: the whole index was decoded on
// one core before the port opened (mw-ev7oyy.106).
func TestOpenDecodesLinesOnSeveralCoresAtOnce(t *testing.T) {
	setProcs(t, 4)
	dir := t.TempDir()
	var records []Record
	for i := 1; i <= 8; i++ {
		records = append(records, sizedRecord(i, 512<<10))
	}
	writeLines(t, dir, records)

	var mu sync.Mutex
	var inside, most int
	var once sync.Once
	together := make(chan struct{})
	seam(t, func([]byte) {
		mu.Lock()
		inside++
		if inside > most {
			most = inside
		}
		if inside >= 2 {
			once.Do(func() { close(together) })
		}
		mu.Unlock()
		select {
		case <-together:
		case <-time.After(2 * time.Second):
			once.Do(func() { close(together) })
		}
		mu.Lock()
		inside--
		mu.Unlock()
	})

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	if most < 2 {
		t.Fatalf("at most %d line was being decoded at once, want at least 2: Open decodes on one core", most)
	}
}

// chainedRecords is n records of very different sizes, some over 1 MB: direct
// records with their chain, chain records between them, and txids that repeat.
func chainedRecords(t testing.TB, n int) []Record {
	t.Helper()
	var chain [sha256.Size]byte
	records := make([]Record, 0, n)
	for i := 1; i <= n; i++ {
		size := 20 + (i*7919)%3000
		switch {
		case i%1201 == 0:
			size = 1<<20 + i
		case i%97 == 0:
			size = 100 << 10
		}
		rec := sizedRecord(i, size)
		switch {
		case i%3 == 0:
			rec.TxID = "direct:" + strconv.Itoa(i)
			chain = sha256.Sum256(append(append([]byte{}, chain[:]...), rec.TxID...))
			rec.Chain = hex.EncodeToString(chain[:])
		case i%11 == 0:
			rec.TxID, rec.Vout = records[len(records)-1].TxID, 1
		case i%501 == 0:
			rec.TxID = "tx1" // another output of the first, far behind it
		}
		records = append(records, rec)
	}
	return records
}

// oneByOne is what reading the file a line at a time gives.
func oneByOne(t *testing.T, path string) (records []Record, head uint64, chain string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(data, []byte("\n")) {
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		var rec Record
		if err := json.Unmarshal(line, &rec); err != nil {
			t.Fatal(err)
		}
		records = append(records, rec)
		head = max(head, rec.Seq)
		if rec.Chain != "" {
			chain = rec.Chain
		}
	}
	return records, head, chain
}

func TestOpenReplaysInTheFilesOrderWhateverFinishesFirst(t *testing.T) {
	setProcs(t, 8)
	dir := t.TempDir()
	writeLines(t, dir, chainedRecords(t, 5000))
	path := filepath.Join(dir, fileName)
	// Blank lines, which replay passes over.
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := bytes.SplitAfter(data, []byte("\n"))
	lines = append(lines[:2500], append([][]byte{[]byte("\n"), []byte("  \n")}, lines[2500:]...)...)
	if err := os.WriteFile(path, bytes.Join(lines, nil), 0o644); err != nil {
		t.Fatal(err)
	}
	want, wantHead, wantLastChain := oneByOne(t, path)

	// Hold some decoders up, so later batches finish before earlier ones.
	var calls atomic.Int64
	seam(t, func([]byte) {
		if calls.Add(1)%211 == 0 {
			time.Sleep(3 * time.Millisecond)
		}
	})

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	got, head := store.Since(0)
	if len(got) != len(want) {
		t.Fatalf("%d records, want %d", len(got), len(want))
	}
	for i := range want {
		if !reflect.DeepEqual(got[i], want[i]) {
			t.Fatalf("record %d is seq %d %s, want seq %d %s", i, got[i].Seq, got[i].TxID, want[i].Seq, want[i].TxID)
		}
	}
	if head != wantHead || store.Head() != wantHead {
		t.Fatalf("head = %d, want %d", head, wantHead)
	}
	byTx := map[string][]Record{}
	for _, rec := range want {
		byTx[rec.TxID] = append(byTx[rec.TxID], rec)
	}
	// ByTxID walks the whole index, so ask it of every repeated txid and a
	// sample of the rest.
	asked := 0
	for txid, records := range byTx {
		if asked++; len(records) == 1 && asked%10 != 0 {
			continue
		}
		if !store.SeenTx(txid) {
			t.Fatalf("SeenTx(%s) = false", txid)
		}
		if got := store.ByTxID(txid); !reflect.DeepEqual(got, records) {
			t.Fatalf("ByTxID(%s): %d records, want %d", txid, len(got), len(records))
		}
		if first, created, err := store.AppendDirect(Record{TxID: txid}); err != nil || created || !reflect.DeepEqual(first, records[0]) {
			t.Fatalf("AppendDirect(%s) = seq %d, created %v, %v; want its first record, seq %d", txid, first.Seq, created, err, records[0].Seq)
		}
	}
	next, _, err := store.AppendDirect(directRecord("direct:after"))
	if err != nil {
		t.Fatalf("AppendDirect: %v", err)
	}
	if next.Seq != wantHead+1 || next.Chain != wantChain(t, wantLastChain, "direct:after") {
		t.Fatalf("next = seq %d chain %s, want seq %d chained onto %s", next.Seq, next.Chain, wantHead+1, wantLastChain)
	}
}

func TestOpenRefusesWithTheFirstBadLinesErrorAndLeavesNothingRunning(t *testing.T) {
	setProcs(t, 4)
	dir := t.TempDir()
	// Well past what may be in flight after the bad lines, so the reader is
	// still waiting for room when Open gives up.
	var records []Record
	for i := 1; i <= 60; i++ {
		records = append(records, sizedRecord(i, 300<<10))
	}
	records[5].Chain = "nothex" // the first bad line: record 6
	writeLines(t, dir, records)
	path := filepath.Join(dir, fileName)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := bytes.SplitAfter(data, []byte("\n"))
	lines[8] = []byte("{not json}\n") // the second, which is decoded sooner
	broken := bytes.Join(lines, nil)
	if err := os.WriteFile(path, broken, 0o644); err != nil {
		t.Fatal(err)
	}
	seam(t, func(line []byte) {
		if bytes.Contains(line, []byte("nothex")) {
			time.Sleep(200 * time.Millisecond)
		}
	})

	before := runtime.NumGoroutine()
	store, err := Open(dir)
	if err == nil {
		store.Close()
		t.Fatal("Open succeeded over two malformed lines, want an error")
	}
	if !strings.Contains(err.Error(), `record 6 has a malformed chain "nothex"`) {
		t.Fatalf("Open: %v, want the error of the first bad line", err)
	}
	// Open has waited for its goroutines; give the last one time to be gone.
	for deadline := time.Now().Add(5 * time.Second); runtime.NumGoroutine() > before; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("%d goroutines after a refused Open, %d before", runtime.NumGoroutine(), before)
		}
	}
	if got, _ := os.ReadFile(path); !bytes.Equal(got, broken) {
		t.Fatal("a refused Open must leave the file as it was")
	}
}

// While the first line is still being decoded nothing is applied, so what the
// other decoders are handed is all that is in flight.
func TestOpenKeepsNoMoreThanABoundedNumberOfBytesInFlight(t *testing.T) {
	setProcs(t, 4)
	dir := t.TempDir()
	var records []Record
	for i := 1; i <= 48; i++ {
		records = append(records, sizedRecord(i, 300<<10))
	}
	writeLines(t, dir, records)

	var handed atomic.Int64
	release := make(chan struct{})
	seam(t, func(line []byte) {
		handed.Add(int64(len(line)))
		if bytes.HasPrefix(line, []byte(`{"seq":1,`)) {
			<-release
		}
	})

	opened := make(chan error, 1)
	go func() {
		store, err := Open(dir)
		if err == nil {
			store.Close()
		}
		opened <- err
	}()
	// Wait until the decoders are handed nothing more.
	for last := int64(-1); handed.Load() != last; {
		last = handed.Load()
		time.Sleep(200 * time.Millisecond)
	}
	held := handed.Load()
	close(release)
	if err := <-opened; err != nil {
		t.Fatalf("Open: %v", err)
	}
	if held > replayInFlightBytes {
		t.Fatalf("%d bytes handed to the decoders with none applied, want at most %d", held, replayInFlightBytes)
	}
}

// A read that fails part way hands on the whole lines before it, then the error.
func TestAFailedReadHandsOnTheWholeLinesBeforeIt(t *testing.T) {
	broken := errors.New("broken disk")
	file := io.MultiReader(strings.NewReader("one\ntwo\nthr"), iotest.ErrReader(broken))
	ordered, undecoded := make(chan *lineBatch, 2), make(chan *lineBatch, 2)

	readBatches(file, newByteBudget(replayInFlightBytes), nil, ordered, undecoded)

	batch := <-ordered
	if string(batch.data) != "one\ntwo\n" || !errors.Is(batch.readErr, broken) {
		t.Fatalf("handed on %q with %v, want the two whole lines and the read's error", batch.data, batch.readErr)
	}
}

func TestOpenLogsOneLineNamingTheRecordsTheBytesAndTheSeconds(t *testing.T) {
	dir := t.TempDir()
	_, whole := writeIndex(t, dir)
	var lines []string
	report := reportLoad
	reportLoad = func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	t.Cleanup(func() { reportLoad = report })

	store, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer store.Close()

	want := regexp.MustCompile(fmt.Sprintf(`loaded 2 records, %d bytes in [0-9]+\.[0-9] seconds$`, len(whole)))
	if len(lines) != 1 || !want.MatchString(lines[0]) {
		t.Fatalf("Open logged %q, want one line matching %s", lines, want)
	}
}

// writeBigIndex writes dir's index file, about size bytes of direct records
// shaped like the live ones: most a few kilobytes, a few over 100 kB, the odd
// one over 1 MB. It writes a line at a time, so making the file costs little
// memory beside reading it.
func writeBigIndex(t testing.TB, dir string, size int) {
	t.Helper()
	file, err := os.Create(filepath.Join(dir, fileName))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	out := bufio.NewWriter(file)
	rng := rand.New(rand.NewSource(1))
	text := strings.Repeat("0123456789abcdef", 1<<17) // 2 MB
	written := 0
	for seq := 1; written < size; seq++ {
		n := 200 + rng.Intn(2500)
		switch {
		case seq%2000 == 0:
			n = 400<<10 + rng.Intn(200<<10)
		case seq%100 == 0:
			n = 40<<10 + rng.Intn(60<<10)
		}
		rec := directRecord(fmt.Sprintf("direct:%064x", seq))
		rec.Seq = uint64(seq)
		rec.ScriptHex = text[:2*n]
		rec.Payload = json.RawMessage(`{"class":"msg","data":"` + text[:n] + `"}`)
		rec.Chain = fmt.Sprintf("%064x", seq)
		line, err := json.Marshal(rec)
		if err != nil {
			t.Fatal(err)
		}
		line = append(line, '\n')
		if _, err := out.Write(line); err != nil {
			t.Fatal(err)
		}
		written += len(line)
	}
	if err := out.Flush(); err != nil {
		t.Fatal(err)
	}
}

func BenchmarkOpen(b *testing.B) {
	dir := b.TempDir()
	writeBigIndex(b, dir, 200<<20)
	info, err := os.Stat(filepath.Join(dir, fileName))
	if err != nil {
		b.Fatal(err)
	}
	b.SetBytes(info.Size())
	log.SetOutput(io.Discard)
	defer log.SetOutput(os.Stderr)
	report := reportLoad
	reportLoad = func(string, ...any) {}
	defer func() { reportLoad = report }()
	measured := resetPeakMemory()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		store, err := Open(dir)
		if err != nil {
			b.Fatal(err)
		}
		store.Close()
	}
	if measured {
		b.ReportMetric(peakMemoryMB(b), "peak-RSS-MB")
	}
}

// resetPeakMemory hands back what making the file used and starts the kernel's
// peak afresh, so the peak reported is Open's. Linux only.
func resetPeakMemory() bool {
	debug.FreeOSMemory()
	return os.WriteFile("/proc/self/clear_refs", []byte("5"), 0) == nil
}

func peakMemoryMB(b *testing.B) float64 {
	status, err := os.ReadFile("/proc/self/status")
	if err != nil {
		b.Fatal(err)
	}
	for _, line := range strings.Split(string(status), "\n") {
		if fields := strings.Fields(line); len(fields) > 1 && fields[0] == "VmHWM:" {
			kb, err := strconv.Atoi(fields[1])
			if err != nil {
				b.Fatal(err)
			}
			return float64(kb) / 1024
		}
	}
	b.Fatal("no VmHWM in /proc/self/status")
	return 0
}
