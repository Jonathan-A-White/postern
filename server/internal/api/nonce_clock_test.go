package api

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// mw-qtu3zvz.324: a test server whose nonce store reads the host's wall clock
// answers its first signed request 401 when the clock steps back after the
// server started. Every nonce store a test builds names its clock.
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
		t.Fatalf("nonce stores on the host's wall clock (use steadyNonces): %s", strings.Join(bare, " "))
	}
}
