package auth

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
	"github.com/Jonathan-A-White/postern/server/internal/licence"
	"github.com/btcsuite/btcd/btcec/v2"
	"golang.org/x/crypto/ripemd160" //nolint:staticcheck // Bitcoin/BSV addresses are defined in terms of RIPEMD-160.
)

// A long-lived key's licence check must not turn into a 502 on every send:
// a rate limit backs the refresh off, a history too long to read keeps the
// last good answer, and the mint is remembered (mw-gq6.305).

// findScript scripts licence.Find: each call takes the next outcome and
// records what the checker remembered and handed it.
type findScript struct {
	mu       sync.Mutex
	outcomes []findOutcome
	known    [][]licence.Mint
}

type findOutcome struct {
	result licence.Result
	err    error
}

func (f *findScript) find(_ string, known []licence.Mint) (licence.Result, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.known = append(f.known, known)
	i := len(f.known) - 1
	if i >= len(f.outcomes) {
		i = len(f.outcomes) - 1
	}
	return f.outcomes[i].result, f.outcomes[i].err
}

func (f *findScript) calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.known)
}

var rateLimited = &chain.ProviderError{Provider: "WhatsOnChain", Status: 429}

func licensed(collections ...string) findOutcome {
	return findOutcome{result: licence.Result{Collections: collections}}
}

func newFindChecker(script *findScript, clock *fakeClock, opts ...CachedCheckerOption) *CachedChecker {
	return NewCachedChecker(&countingReader{}, time.Minute, append(opts,
		WithCheckerClock(clock.Now),
		WithStaleGrace(time.Hour),
		withFind(script.find))...)
}

func TestARateLimitedRefreshKeepsTheLastAnswerAndIsNotRetriedForTheGrace(t *testing.T) {
	script := &findScript{outcomes: []findOutcome{licensed("postern"), {err: fmt.Errorf("getting history: %w", rateLimited)}, licensed("postern")}}
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := newFindChecker(script, clock)
	settle(t, checker)
	key := testPubKeyHex(t)

	if got, err := checker.HeldCollections(key); err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
		t.Fatalf("first check = %v, %v", got, err)
	}

	clock.Advance(2 * time.Minute) // past the ttl: the next ask refreshes
	if got, err := checker.HeldCollections(key); err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
		t.Fatalf("stale check = %v, %v; want the last answer", got, err)
	}
	waitFor(t, func() bool { return script.calls() == 2 && !checker.refreshing(key) })

	// Every minute for most of the grace: the answer stands and the chain is left alone.
	for i := 0; i < 50; i++ {
		clock.Advance(time.Minute)
		if got, err := checker.HeldCollections(key); err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
			t.Fatalf("check %d in the backoff = %v, %v; want the last answer", i, got, err)
		}
	}
	checker.Wait()
	if got := script.calls(); got != 2 {
		t.Fatalf("find calls = %d, want 2: no retry inside the grace after a 429", got)
	}

	// Past the grace the backoff is over and the chain is asked again.
	clock.Advance(2 * time.Hour)
	if got, err := checker.HeldCollections(key); err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
		t.Fatalf("check after the backoff = %v, %v", got, err)
	}
	if got := script.calls(); got != 3 {
		t.Fatalf("find calls = %d, want 3 once the backoff is over", got)
	}
}

func TestAHistoryTooLongToReadKeepsTheLastAnswerPastTheGrace(t *testing.T) {
	tooLong := fmt.Errorf("getting history: %w", &chain.HistoryTooLongError{Address: "mnSCD84w", Pages: 200})
	script := &findScript{outcomes: []findOutcome{licensed("postern"), {err: tooLong}}}
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := newFindChecker(script, clock)
	settle(t, checker)
	key := testPubKeyHex(t)

	if _, err := checker.HeldCollections(key); err != nil {
		t.Fatalf("first check: %v", err)
	}
	clock.Advance(2 * time.Minute)
	if _, err := checker.HeldCollections(key); err != nil {
		t.Fatalf("stale check: %v", err)
	}
	waitFor(t, func() bool { return script.calls() == 2 && !checker.refreshing(key) })

	for _, wait := range []time.Duration{30 * time.Minute, 3 * time.Hour, 24 * time.Hour, 24 * time.Hour} {
		clock.Advance(wait)
		got, err := checker.HeldCollections(key)
		if err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
			t.Fatalf("check %s later = %v, %v; want the last answer, never a failure", wait, got, err)
		}
	}
	checker.Wait()
}

func TestAnErrorTheCallerSeesNamesTheKeyAndWhatToDo(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want []string
	}{
		{"too long", fmt.Errorf("getting history: %w", &chain.HistoryTooLongError{Address: "mnSCD84w", Pages: 200}), []string{"POSTERN_ISSUER_KEY", "mnSCD84w"}},
		{"rate limited", fmt.Errorf("getting history: %w", rateLimited), []string{"rate-limiting", "try again"}},
		{"other", errors.New("boom"), []string{"boom"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			script := &findScript{outcomes: []findOutcome{{err: tc.err}}}
			clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
			checker := newFindChecker(script, clock)
			key := testPubKeyHex(t)

			_, err := checker.HeldCollections(key)
			if err == nil {
				t.Fatal("HeldCollections succeeded, want the failure")
			}
			if !strings.Contains(err.Error(), key) {
				t.Errorf("error %q does not name the key %s", err, key)
			}
			for _, want := range tc.want {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("error %q lacks %q", err, want)
				}
			}
		})
	}
}

func TestAColdKeyBackedOffIsAnsweredWithoutAskingTheChainAgain(t *testing.T) {
	script := &findScript{outcomes: []findOutcome{{err: rateLimited}}}
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := newFindChecker(script, clock)
	key := testPubKeyHex(t)

	for i := 0; i < 5; i++ {
		if _, err := checker.HeldCollections(key); err == nil {
			t.Fatal("HeldCollections succeeded, want the rate limit")
		}
		clock.Advance(time.Second)
	}
	if got := script.calls(); got != 1 {
		t.Fatalf("find calls = %d, want 1: a 429 is not retried inside the short backoff", got)
	}
}

// mw-ev7oyy.30: one 429 locked a key with no cached licence out for the whole
// grace (an hour), replaying the 429 as a 502 on every request.
func TestAColdKeyRateLimitedOnceGetsItsLicenceAfterTheShortBackoff(t *testing.T) {
	script := &findScript{outcomes: []findOutcome{{err: fmt.Errorf("asking who spent: %w", rateLimited)}, licensed("postern")}}
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := newFindChecker(script, clock)
	key := testPubKeyHex(t)

	if _, err := checker.HeldCollections(key); err == nil {
		t.Fatal("first check succeeded, want the rate limit")
	}

	clock.Advance(ColdRateLimitBackoff + time.Second)
	got, err := checker.HeldCollections(key)
	if err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
		t.Fatalf("check after the short backoff = %v, %v; want the licence, not the replayed 429", got, err)
	}
	if ColdRateLimitBackoff > time.Minute {
		t.Fatalf("ColdRateLimitBackoff = %s, want a short one", ColdRateLimitBackoff)
	}
}

func TestTheMintIsRememberedAndHandedToTheNextRefresh(t *testing.T) {
	mint := licence.Mint{Txid: strings.Repeat("ab", 32), Collection: "postern"}
	script := &findScript{outcomes: []findOutcome{
		{result: licence.Result{Collections: []string{"postern"}, Mints: []licence.Mint{mint}}},
		licensed("postern"),
	}}
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := newFindChecker(script, clock)
	settle(t, checker)
	key := testPubKeyHex(t)

	if _, err := checker.HeldCollections(key); err != nil {
		t.Fatalf("first check: %v", err)
	}
	clock.Advance(2 * time.Minute)
	if _, err := checker.HeldCollections(key); err != nil {
		t.Fatalf("second check: %v", err)
	}
	waitFor(t, func() bool { return script.calls() == 2 && !checker.refreshing(key) })

	if len(script.known[0]) != 0 {
		t.Fatalf("first find was told %v, want nothing remembered", script.known[0])
	}
	if want := []licence.Mint{mint}; !reflect.DeepEqual(script.known[1], want) {
		t.Fatalf("second find was told %v, want %v", script.known[1], want)
	}
}

func TestTheRememberedMintSurvivesARestart(t *testing.T) {
	mint := licence.Mint{Txid: strings.Repeat("cd", 32), Collection: "postern"}
	path := filepath.Join(t.TempDir(), "licence-answers.json")
	key := testPubKeyHex(t)
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}

	first := &findScript{outcomes: []findOutcome{{result: licence.Result{Collections: []string{"postern"}, Mints: []licence.Mint{mint}}}}}
	checker := newFindChecker(first, clock, WithPersistence(path))
	if _, err := checker.HeldCollections(key); err != nil {
		t.Fatalf("first life: %v", err)
	}

	second := &findScript{outcomes: []findOutcome{licensed("postern")}}
	restarted := newFindChecker(second, clock, WithPersistence(path))
	settle(t, restarted)
	if _, err := restarted.HeldCollections(key); err != nil {
		t.Fatalf("second life: %v", err)
	}
	waitFor(t, func() bool { return second.calls() == 1 && !restarted.refreshing(key) })
	if want := []licence.Mint{mint}; !reflect.DeepEqual(second.known[0], want) {
		t.Fatalf("the restarted checker's first find was told %v, want the kept mint %v", second.known[0], want)
	}
}

// mw-ev7oyy.100: a walk the chain ended with a 429 started over from nothing,
// spent the same budget on the same lookups and was refused at about the same
// place, so a key with no kept answer stayed refused as long as the limit
// lasted. What a refused walk read is now there for the next one of that key.

const walkTTL = 5 * time.Minute

// limitedChain is a chain that answers budget calls and then 429s. It records
// every call it answered.
type limitedChain struct {
	mu       sync.Mutex
	history  map[string][]chain.HistoryEntry
	txs      map[string]string
	spends   map[string]string // "txid:vout" -> the spending txid
	budget   int               // calls still answered; negative: no limit
	answered []string
	txErr    error // what reading a transaction the chain lacks fails with
}

func (l *limitedChain) answer(call string) error {
	if l.budget == 0 {
		return rateLimited
	}
	l.budget--
	l.answered = append(l.answered, call)
	return nil
}

func (l *limitedChain) GetHistory(address string) ([]chain.HistoryEntry, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.answer("history " + address); err != nil {
		return nil, err
	}
	return append([]chain.HistoryEntry(nil), l.history[address]...), nil
}

func (l *limitedChain) GetTransactionHex(txid string) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.answer("hex " + txid); err != nil {
		return "", err
	}
	if _, ok := l.txs[txid]; !ok && l.txErr != nil {
		return "", l.txErr
	}
	return l.txs[txid], nil
}

func (l *limitedChain) GetSpender(txid string, vout int) (string, bool, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	outpoint := fmt.Sprintf("%s:%d", txid, vout)
	if err := l.answer("spent " + outpoint); err != nil {
		return "", false, err
	}
	spender, spent := l.spends[outpoint]
	return spender, spent, nil
}

// allow sets how many calls are answered from now on and forgets the record.
func (l *limitedChain) allow(budget int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.budget, l.answered = budget, nil
}

func (l *limitedChain) calls() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.answered...)
}

// licensedChain is a chain holding one licence the issuer minted for a key and
// that key has written with twice, so a walk makes several lookups.
type licensedChain struct {
	*limitedChain
	issuer     *btcec.PrivateKey
	issuerAddr string
	holder     string // the licensed key, hex
	mint       string // the mint's txid
}

func newLicensedChain(t *testing.T) *licensedChain {
	t.Helper()
	issuer, err := btcec.NewPrivateKey()
	if err != nil {
		t.Fatalf("NewPrivateKey: %v", err)
	}
	issuerAddr, err := licence.AddressForPublicKey(hex.EncodeToString(issuer.PubKey().SerializeCompressed()))
	if err != nil {
		t.Fatalf("AddressForPublicKey: %v", err)
	}
	l := &licensedChain{
		limitedChain: &limitedChain{history: map[string][]chain.HistoryEntry{}, txs: map[string]string{}, spends: map[string]string{}, budget: -1},
		issuer:       issuer,
		issuerAddr:   issuerAddr,
		holder:       testPubKeyHex(t),
	}
	address, err := licence.AddressForPublicKey(l.holder)
	if err != nil {
		t.Fatalf("AddressForPublicKey: %v", err)
	}
	l.mint = l.issue(0xf1, recordScript("M", `{"collection":"postern","holder":"`+address+`"}`))
	spent := l.mint
	for i := 0; i < 2; i++ {
		write := l.put(rawTx(spent, 0, []byte{0x01, 0x5a}, recordScript("W", fmt.Sprintf(`{"note":%d}`, i))))
		l.spends[spent+":0"] = write
		spent = write
	}
	return l
}

// issue puts a transaction the issuer signed, carrying script, in the
// issuer's history: its input spends an output P2PKH to the issuer's key.
func (l *licensedChain) issue(n byte, script []byte) string {
	key := l.issuer.PubKey().SerializeCompressed()
	sha := sha256.Sum256(key)
	hash := ripemd160.New()
	hash.Write(sha[:])
	lock := append(append([]byte{0x76, 0xa9, 20}, hash.Sum(nil)...), 0x88, 0xac)
	funding := l.put(rawTx(hex.EncodeToString(bytes.Repeat([]byte{n}, 32)), 0, []byte{0x01, 0x5a}, lock))
	unlock := append(append([]byte{71}, bytes.Repeat([]byte{0x30}, 71)...), byte(len(key)))
	txid := l.put(rawTx(funding, 0, append(unlock, key...), script))
	l.mu.Lock()
	defer l.mu.Unlock()
	l.history[l.issuerAddr] = append(l.history[l.issuerAddr], chain.HistoryEntry{TxHash: txid, Height: 100 + len(l.history[l.issuerAddr])})
	return txid
}

// revoke has the issuer revoke the licence.
func (l *licensedChain) revoke() {
	l.issue(0xe1, recordScript("W", `{"kind":"revoke","origin":"`+l.mint+`:0"}`))
}

// put records a raw transaction under its txid.
func (l *licensedChain) put(raw []byte) string {
	first := sha256.Sum256(raw)
	second := sha256.Sum256(first[:])
	slices.Reverse(second[:])
	txid := hex.EncodeToString(second[:])
	l.mu.Lock()
	defer l.mu.Unlock()
	l.txs[txid] = hex.EncodeToString(raw)
	return txid
}

// rawTx is a transaction of one input and one 1-sat output, scripts under
// 253 bytes.
func rawTx(prevTxid string, vout uint32, unlock, lock []byte) []byte {
	prev, err := hex.DecodeString(prevTxid)
	if err != nil {
		panic(err)
	}
	slices.Reverse(prev)
	raw := binary.LittleEndian.AppendUint32(nil, 1)
	raw = append(append(raw, 1), prev...)
	raw = binary.LittleEndian.AppendUint32(raw, vout)
	raw = append(append(raw, byte(len(unlock))), unlock...)
	raw = binary.LittleEndian.AppendUint32(raw, 0xffffffff)
	raw = binary.LittleEndian.AppendUint64(append(raw, 1), 1)
	raw = append(append(raw, byte(len(lock))), lock...)
	return binary.LittleEndian.AppendUint32(raw, 0)
}

// recordScript is a typed record's script: OP_FALSE OP_RETURN <'nftgate'>
// <0x02> <type> <empty manifest> <payload>.
func recordScript(recordType, payload string) []byte {
	script := []byte{0x00, 0x6a}
	for _, data := range [][]byte{[]byte("nftgate"), {0x02}, []byte(recordType), {0x00}, []byte(payload)} {
		if len(data) >= 0x4c {
			script = append(script, 0x4c)
		}
		script = append(append(script, byte(len(data))), data...)
	}
	return script
}

// checker is the backend's: the real walk over a TxCache.
func (l *licensedChain) checker(t *testing.T, clock *fakeClock) *CachedChecker {
	t.Helper()
	checker := NewCachedChecker(licence.NewTxCache(l, t.TempDir()), walkTTL,
		WithRule(licence.Rule{IssuerKey: hex.EncodeToString(l.issuer.PubKey().SerializeCompressed())}),
		WithCheckerClock(clock.Now))
	settle(t, checker)
	return checker
}

// refused asks for the key's licence with only budget calls answered and wants
// the walk ended by the 429.
func (l *licensedChain) refused(t *testing.T, checker *CachedChecker, budget int) {
	t.Helper()
	l.allow(budget)
	if got, err := checker.HeldCollections(l.holder); !isRateLimited(err) {
		t.Fatalf("a walk allowed %d calls = %v, %v; want the 429", budget, got, err)
	}
}

// wholeWalk is every lookup a walk of the key makes with nothing to go on.
func (l *licensedChain) wholeWalk(t *testing.T) []string {
	t.Helper()
	l.allow(-1)
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	got, err := l.checker(t, clock).HeldCollections(l.holder)
	if err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
		t.Fatalf("an unlimited walk = %v, %v; want [postern]", got, err)
	}
	return l.calls()
}

func TestAWalkAfterARefusedOneMakesOnlyTheCallsItHadNotFinished(t *testing.T) {
	ledger := newLicensedChain(t)
	whole := ledger.wholeWalk(t)

	for budget := 1; budget < len(whole); budget++ {
		clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
		checker := ledger.checker(t, clock)
		ledger.refused(t, checker, budget)
		finished := ledger.calls()

		clock.Advance(ColdRateLimitBackoff + time.Second)
		ledger.allow(-1)
		got, err := checker.HeldCollections(ledger.holder)
		if err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
			t.Fatalf("after %d calls then a 429, the next walk = %v, %v; want [postern]", budget, got, err)
		}
		if all := append(finished, ledger.calls()...); !reflect.DeepEqual(all, whole) {
			t.Fatalf("refused after %d calls, the two walks asked\n%q\nwant each of one walk's calls once\n%q", budget, all, whole)
		}
	}
}

// Each walk here is refused after two calls, as a limit that lasts does.
func TestAKeyRefusedAgainAndAgainGetsItsAnswer(t *testing.T) {
	ledger := newLicensedChain(t)
	whole := ledger.wholeWalk(t)
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := ledger.checker(t, clock)

	var all []string
	for walk := 1; walk <= len(whole); walk++ {
		ledger.allow(2)
		got, err := checker.HeldCollections(ledger.holder)
		all = append(all, ledger.calls()...)
		if err == nil {
			if !reflect.DeepEqual(got, []string{"postern"}) || !reflect.DeepEqual(all, whole) {
				t.Fatalf("answer %v after asking\n%q\nwant [postern] after\n%q", got, all, whole)
			}
			return
		}
		clock.Advance(ColdRateLimitBackoff + time.Second)
	}
	t.Fatalf("no answer after %d walks of two calls each", len(whole))
}

func TestALeftOverLookupOlderThanTheTTLIsAskedAgain(t *testing.T) {
	ledger := newLicensedChain(t)
	whole := ledger.wholeWalk(t)
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := ledger.checker(t, clock)
	ledger.refused(t, checker, len(whole)-1)

	clock.Advance(walkTTL)
	ledger.allow(-1)
	if _, err := checker.HeldCollections(ledger.holder); err != nil {
		t.Fatalf("the next walk: %v", err)
	}
	// A transaction never changes, so only the histories and spends are asked again.
	want := slices.DeleteFunc(slices.Clone(whole[:len(whole)-1]), func(call string) bool { return strings.HasPrefix(call, "hex ") })
	want = append(want, whole[len(whole)-1])
	if got := ledger.calls(); !reflect.DeepEqual(got, want) {
		t.Fatalf("a walk a TTL after the refused one asked\n%q\nwant\n%q", got, want)
	}
}

// The answer a resumed walk gives rests on lookups made before it, so it is as
// old as the oldest of them, not as new as the walk's end.
func TestAResumedWalksAnswerIsAsOldAsTheOldestLookupItUsed(t *testing.T) {
	ledger := newLicensedChain(t)
	whole := ledger.wholeWalk(t)
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := ledger.checker(t, clock)
	ledger.refused(t, checker, len(whole)-1)

	clock.Advance(walkTTL - time.Minute)
	ledger.allow(-1)
	if _, err := checker.HeldCollections(ledger.holder); err != nil {
		t.Fatalf("the resumed walk: %v", err)
	}
	ledger.revoke()
	clock.Advance(time.Minute) // a TTL after the history was read
	ledger.allow(-1)
	if _, err := checker.HeldCollections(ledger.holder); err != nil {
		t.Fatalf("the ask that refreshes: %v", err)
	}
	checker.Wait()
	if got, err := checker.HeldCollections(ledger.holder); err != nil || len(got) != 0 {
		t.Fatalf("after the refresh = %v, %v; want the revoked licence refused", got, err)
	}
}

// Only a 429 leaves lookups behind: a walk that fails any other way may have
// read something wrong, and the next one starts over.
func TestAWalkThatFailsOtherThanByA429LeavesNothingBehind(t *testing.T) {
	ledger := newLicensedChain(t)
	whole := ledger.wholeWalk(t)
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := ledger.checker(t, clock)
	last := 0 // the last write's spend lookup, which the refused walk does not reach
	var outpoint string
	for i, call := range whole {
		if asked, ok := strings.CutPrefix(call, "spent "); ok {
			last, outpoint = i, asked
		}
	}
	ledger.refused(t, checker, last)

	clock.Advance(ColdRateLimitBackoff + time.Second)
	ledger.spends[outpoint] = strings.Repeat("ee", 32) // a spender the chain cannot serve: not a transaction
	ledger.allow(-1)
	ledger.txErr = errors.New("WhatsOnChain said 503")
	if _, err := checker.HeldCollections(ledger.holder); err == nil {
		t.Fatal("the failing walk succeeded")
	}
	delete(ledger.spends, outpoint)
	ledger.txErr = nil

	ledger.allow(-1)
	if _, err := checker.HeldCollections(ledger.holder); err != nil {
		t.Fatalf("the walk after it: %v", err)
	}
	if calls := ledger.calls(); !slices.Contains(calls, "history "+ledger.issuerAddr) {
		t.Fatalf("the walk after it asked %q; want the history read anew", calls)
	}
}

func TestALicenceRevokedAfterASuccessfulWalkIsRefusedAtTheNextRefresh(t *testing.T) {
	ledger := newLicensedChain(t)
	whole := ledger.wholeWalk(t)
	clock := &fakeClock{now: time.Unix(1_700_000_000, 0)}
	checker := ledger.checker(t, clock)

	// An earlier walk refused, the next one succeeds, then a refresh refused
	// at its last lookup: what either refused walk read is from before the revoke.
	ledger.refused(t, checker, len(whole)-1)
	clock.Advance(ColdRateLimitBackoff + time.Second)
	ledger.allow(-1)
	if got, err := checker.HeldCollections(ledger.holder); err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
		t.Fatalf("the walk that succeeds = %v, %v; want [postern]", got, err)
	}
	clock.Advance(walkTTL)
	ledger.allow(1)
	if _, err := checker.HeldCollections(ledger.holder); err != nil {
		t.Fatalf("the ask whose refresh is refused: %v", err)
	}
	checker.Wait()

	ledger.revoke()
	clock.Advance(DefaultStaleGrace) // the backoff is over
	ledger.allow(-1)
	got, err := checker.HeldCollections(ledger.holder)
	checker.Wait()
	if err != nil || len(got) != 0 {
		t.Fatalf("the next refresh = %v, %v; want the revoked licence refused", got, err)
	}
	if calls := ledger.calls(); !slices.Contains(calls, "history "+ledger.issuerAddr) {
		t.Fatalf("the next refresh asked %q; want the issuer's history read anew", calls)
	}
}
