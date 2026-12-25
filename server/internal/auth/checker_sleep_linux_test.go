package auth

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
	"github.com/Jonathan-A-White/postern/server/internal/hostclock/hostclocktest"
	"github.com/Jonathan-A-White/postern/server/internal/licence"
)

// mw-06ggew.88: a kept answer's age was counted by Go's monotonic clock, which
// stops while a Linux host is suspended, so a revoked licence was trusted past
// ttl plus grace.
func TestAKeptLicenceAnswerAgesAcrossASuspend(t *testing.T) {
	unreachable := errors.New("the chain cannot be reached")
	// checked is a checker on its own clocks that has read key's licence once;
	// every later walk fails.
	checked := func(t *testing.T, opts ...CachedCheckerOption) (*CachedChecker, *walkScript, string) {
		t.Helper()
		script := &walkScript{answers: []walkAnswer{{collections: []string{"postern"}}, {err: unreachable}}}
		checker := NewCachedChecker(&countingReader{}, time.Minute, append(opts, withWalk(script.walk))...)
		settle(t, checker)
		key := testPubKeyHex(t)
		if _, err := checker.HeldCollections(key); err != nil {
			t.Fatal(err)
		}
		return checker, script, key
	}
	served := func(t *testing.T, checker *CachedChecker, key string) {
		t.Helper()
		got, err := checker.HeldCollections(key)
		checker.Wait()
		if err != nil || !reflect.DeepEqual(got, []string{"postern"}) {
			t.Fatalf("= %v, %v; want the kept answer", got, err)
		}
	}
	dropped := func(t *testing.T, checker *CachedChecker, key string) {
		t.Helper()
		got, err := checker.HeldCollections(key)
		checker.Wait()
		if !errors.Is(err, unreachable) {
			t.Fatalf("= %v, %v; want the kept answer gone and the chain waited on", got, err)
		}
	}

	t.Run("past ttl plus grace asleep, the answer is not served", func(t *testing.T) {
		sleep := hostclocktest.Kernel(t)
		checker, _, key := checked(t)
		sleep(time.Minute + DefaultStaleGrace + time.Second)
		dropped(t, checker, key)
	})

	t.Run("past the ttl asleep, it is served and refreshed", func(t *testing.T) {
		sleep := hostclocktest.Kernel(t)
		checker, script, key := checked(t)
		sleep(2 * time.Minute)
		served(t, checker, key)
		if got := script.calls.Load(); got != 2 {
			t.Fatalf("walks = %d, want a refresh after 2 minutes asleep", got)
		}
	})

	t.Run("a wall step neither ages nor renews it", func(t *testing.T) {
		sleep := hostclocktest.Kernel(t)
		wall := time.Now()
		checker, script, key := checked(t)
		checker.now = func() time.Time { return wall }

		wall = wall.Add(48 * time.Hour)
		served(t, checker, key)
		if got := script.calls.Load(); got != 1 {
			t.Fatalf("walks = %d after the wall stepped forward, want the answer still fresh", got)
		}
		wall = wall.Add(-96 * time.Hour)
		sleep(time.Minute + DefaultStaleGrace + time.Second)
		dropped(t, checker, key)
	})

	t.Run("the file keeps the wall clock's time", func(t *testing.T) {
		hostclocktest.Kernel(t)
		path := filepath.Join(t.TempDir(), "licence-answers.json")
		before := time.Now()
		_, _, key := checked(t, WithPersistence(path))
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var file answersFile
		if err := json.Unmarshal(raw, &file); err != nil {
			t.Fatal(err)
		}
		if at := file.Answers[key].CheckedAt; at.Before(before.Add(-time.Second)) || at.After(time.Now()) {
			t.Fatalf("checkedAt = %v, want the wall clock's now", at)
		}
	})

	t.Run("an answer restored from a file ages by the wall clock, as before", func(t *testing.T) {
		hostclocktest.Kernel(t)
		restored := func(t *testing.T, age time.Duration) (*CachedChecker, string) {
			t.Helper()
			key := testPubKeyHex(t)
			path := filepath.Join(t.TempDir(), "licence-answers.json")
			clock := &fakeClock{now: time.Now().Add(-age)}
			first := NewCachedChecker(&countingReader{}, time.Minute, WithPersistence(path), WithCheckerClock(clock.Now),
				withWalk(func(string) ([]string, error) { return []string{"postern"}, nil }))
			if _, err := first.HeldCollections(key); err != nil {
				t.Fatal(err)
			}
			checker := NewCachedChecker(&countingReader{}, time.Minute, WithPersistence(path),
				withWalk(func(string) ([]string, error) { return nil, unreachable }))
			settle(t, checker)
			return checker, key
		}
		checker, key := restored(t, 48*time.Hour)
		served(t, checker, key)
		checker, key = restored(t, RestoredMaxAge+time.Hour)
		dropped(t, checker, key)
	})

	// A walk the chain refused partway is finished from what it had read, so
	// its answer is as old as that reading, the time asleep since included.
	refusedThenFinished := func(t *testing.T, asleep time.Duration) (finished, whole []string, ledger *licensedChain, checker *CachedChecker, sleep func(time.Duration)) {
		t.Helper()
		ledger = newLicensedChain(t)
		whole = ledger.wholeWalk(t)
		sleep = hostclocktest.Kernel(t)
		checker = NewCachedChecker(licence.NewTxCache(ledger, t.TempDir()), walkTTL,
			WithRule(licence.Rule{IssuerKey: hex.EncodeToString(ledger.issuer.PubKey().SerializeCompressed())}))
		settle(t, checker)

		ledger.refused(t, checker, len(whole)-1)
		sleep(asleep) // asleep is past the 429's backoff too
		ledger.allow(-1)
		if _, err := checker.HeldCollections(ledger.holder); err != nil {
			t.Fatal(err)
		}
		return ledger.calls(), whole, ledger, checker, sleep
	}

	t.Run("an answer resting on a refused walk's reading is as old as that reading", func(t *testing.T) {
		finished, whole, ledger, checker, sleep := refusedThenFinished(t, walkTTL/2)
		if len(finished) >= len(whole) {
			t.Fatalf("the second walk made %d of %d calls, want it to go on from the first", len(finished), len(whole))
		}
		calls := len(ledger.calls())
		sleep(walkTTL/2 + time.Second)
		if _, err := checker.HeldCollections(ledger.holder); err != nil {
			t.Fatal(err)
		}
		checker.Wait()
		if len(ledger.calls()) == calls {
			t.Fatal("no refresh: the answer's age left out the time slept before the walk finished")
		}
	})

	t.Run("what a refused walk read does not outlive the ttl asleep", func(t *testing.T) {
		finished, whole, _, _, _ := refusedThenFinished(t, walkTTL+time.Second)
		// transactions never change and stay on disk (TxCache); histories and
		// spends do, so each is asked again
		changing := func(calls []string) (n int) {
			for _, call := range calls {
				if !strings.HasPrefix(call, "hex ") {
					n++
				}
			}
			return n
		}
		if got, want := changing(finished), changing(whole); got != want {
			t.Fatalf("after the ttl asleep the walk asked %d of %d histories and spends, want all of them anew", got, want)
		}
	})
}

// mw-06ggew.105: a backoff's end was a time read from a clock that stops while
// a Linux host is suspended, so it was still running at the wake, and the kept
// answer of a licence revoked meanwhile was served past ttl plus grace.
func TestABackoffCountsASuspend(t *testing.T) {
	// backedOff is a checker on a host the test can put to sleep, walking by
	// answers in turn.
	backedOff := func(t *testing.T, answers ...walkAnswer) (*CachedChecker, *walkScript, string, func(time.Duration)) {
		t.Helper()
		sleep := hostclocktest.Kernel(t)
		script := &walkScript{answers: answers}
		checker := NewCachedChecker(&countingReader{}, time.Minute, withWalk(script.walk))
		settle(t, checker)
		return checker, script, testPubKeyHex(t), sleep
	}
	held := walkAnswer{collections: []string{"postern"}}
	revoked := walkAnswer{}
	refused := walkAnswer{err: rateLimited}
	tooLong := walkAnswer{err: &chain.HistoryTooLongError{Address: "mnSCD84w", Pages: 200}}
	ask := func(t *testing.T, checker *CachedChecker, script *walkScript, key string, want []string, walks int32) {
		t.Helper()
		got, err := checker.HeldCollections(key)
		checker.Wait()
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("= %v, %v; want %v", got, err, want)
		}
		if n := script.calls.Load(); n != walks {
			t.Fatalf("walks = %d, want %d", n, walks)
		}
	}

	t.Run("a kept answer past ttl plus grace asleep is asked for again", func(t *testing.T) {
		checker, script, key, sleep := backedOff(t, held, refused, revoked)
		ask(t, checker, script, key, held.collections, 1)
		sleep(2 * time.Minute)
		ask(t, checker, script, key, held.collections, 2) // served, and the refresh is refused
		ask(t, checker, script, key, held.collections, 2) // awake, inside the backoff: nothing asked
		sleep(time.Minute + DefaultStaleGrace + time.Second)
		ask(t, checker, script, key, nil, 3)
	})

	t.Run("an answer kept for a history too long is refreshed after the sleep", func(t *testing.T) {
		checker, script, key, sleep := backedOff(t, held, tooLong, revoked)
		ask(t, checker, script, key, held.collections, 1)
		sleep(2 * time.Minute)
		ask(t, checker, script, key, held.collections, 2)
		ask(t, checker, script, key, held.collections, 2)
		sleep(DefaultStaleGrace + time.Second)
		ask(t, checker, script, key, held.collections, 3) // kept: served while the refresh runs
		ask(t, checker, script, key, nil, 3)
	})

	t.Run("a key with no answer is asked for again", func(t *testing.T) {
		checker, script, key, sleep := backedOff(t, refused, held)
		if _, err := checker.HeldCollections(key); !isRateLimited(err) {
			t.Fatalf("err = %v, want the 429", err)
		}
		if _, err := checker.HeldCollections(key); !isRateLimited(err) || script.calls.Load() != 1 {
			t.Fatalf("awake, inside the backoff: err = %v after %d walks, want the 429 replayed", err, script.calls.Load())
		}
		sleep(ColdRateLimitBackoff + time.Second)
		ask(t, checker, script, key, held.collections, 2)
	})

	t.Run("an ask that never waits starts a walk for it again", func(t *testing.T) {
		checker, script, key, sleep := backedOff(t, refused, held)
		if _, err := checker.HeldCollections(key); !isRateLimited(err) {
			t.Fatalf("err = %v, want the 429", err)
		}
		cached := func(walks int32) {
			t.Helper()
			if got, ok := checker.CachedCollections(key); ok {
				t.Fatalf("= %v, want no answer yet", got)
			}
			checker.Wait()
			if n := script.calls.Load(); n != walks {
				t.Fatalf("walks = %d, want %d", n, walks)
			}
		}
		cached(1)
		sleep(ColdRateLimitBackoff + time.Second)
		cached(2)
	})
}
