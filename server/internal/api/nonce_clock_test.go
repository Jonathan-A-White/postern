package api

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// mw-qtu3zvz.324: every nonce store a test builds names its clock. The rule
// dates from when a bare store read the wall clock at every use, so a test
// server's first signed request was answered 401 when the clock stepped back
// after it started. Since mw-06ggew.64 a bare store reads it once. A clock
// given with WithClock is not steadied: see auth.WithClock.
func TestEveryTestNonceStoreNamesItsClock(t *testing.T) {
	files, err := filepath.Glob("*_test.go")
	if err != nil || len(files) == 0 {
		t.Fatalf("no test files: %v", err)
	}
	call := "auth.NewNonce" + "Store("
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
		t.Fatalf("nonce stores that name no clock (use steadyNonces): %s", strings.Join(bare, " "))
	}
}
