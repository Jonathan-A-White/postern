package auth

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// mw-qtu3zvz.326: a test whose nonce store reads the host's wall clock can
// find, after the store started, that a step back of the clock makes the
// nonce it issues next 'stale' (NonceStore.Spend refuses a nonce issued
// before the store started). Every nonce store a test builds names its clock.
func TestEveryTestNonceStoreNamesItsClock(t *testing.T) {
	// every test file under server/, not only this package's (mw-qtu3zvz.327)
	var files []string
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && strings.HasSuffix(path, "_test.go") {
			files = append(files, path)
		}
		return nil
	})
	if err != nil || len(files) == 0 {
		t.Fatalf("no test files: %v", err)
	}
	call := "NewNonce" + "Store("
	var bare []string
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(string(raw), "\n")
		for i, line := range lines {
			if !strings.Contains(line, call) || strings.Contains(line, "func ") {
				continue
			}
			// the call may run on to the next line
			text := line
			if i+1 < len(lines) {
				text += lines[i+1]
			}
			if !strings.Contains(text, "WithClock") && !strings.Contains(text, "clock)") {
				bare = append(bare, fmt.Sprintf("%s:%d", f, i+1))
			}
		}
	}
	if len(bare) > 0 {
		t.Fatalf("nonce stores on the host's wall clock (name a clock that cannot step back, as steadyNonces does): %s", strings.Join(bare, " "))
	}
}

// steadyClock reads the wall clock once and counts on from there by the
// monotonic clock, so a step of the host's clock never lands between a nonce
// store starting and the first nonce it issues.
func steadyClock() func() time.Time {
	start, began := time.Now(), time.Now()
	return func() time.Time { return start.Add(time.Since(began)) }
}

// steadyNonces is a nonce store on a steady clock; opts follow, so one that
// names its own clock wins.
func steadyNonces(ttl time.Duration, opts ...NonceStoreOption) *NonceStore {
	return NewNonceStore(ttl, append([]NonceStoreOption{WithClock(steadyClock())}, opts...)...)
}
