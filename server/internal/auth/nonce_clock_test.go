package auth

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

// mw-qtu3zvz.326: every nonce store a test builds names its clock. The rule
// dates from when a bare store read the wall clock at every use, so a step back
// made its next nonce 'stale' (NonceStore.Spend refuses a nonce issued before
// the store started). Since mw-06ggew.64 a bare store reads it once and counts
// on monotonically. The rule stays, so that a test says which clock its store
// is on: one given with WithClock is not steadied, and every step of it is a
// step of the store's time.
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
	var bare []string
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		found, err := bareNonceStores(f, string(raw))
		if err != nil {
			t.Fatal(err)
		}
		bare = append(bare, found...)
	}
	if len(bare) > 0 {
		t.Fatalf("nonce stores that name no clock (name one that cannot step back, as steadyNonces does): %s", strings.Join(bare, " "))
	}
}

// mw-06ggew.75: since mw-06ggew.64 a bare store reads the wall clock once, at
// its start, so neither guard may say it is on the host's wall.
func TestTheNonceClockGuardsSayWhatABareStoreDoes(t *testing.T) {
	for _, f := range []string{"nonce_clock_test.go", "../api/nonce_clock_test.go"} {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		// a phrase that wraps from one comment line to the next is still found
		words := strings.Join(strings.Fields(strings.ReplaceAll(string(raw), "//", " ")), " ")
		for _, stale := range []string{"reads the host's wall " + "clock", "on the host's wall " + "clock"} {
			if strings.Contains(words, stale) {
				t.Errorf("%s still says a store %q", f, stale)
			}
		}
	}
}

// bareNonceStores names (as file:line) each NewNonceStore call in src whose own
// text, from its opening paren to its matching closing one, names no clock.
func bareNonceStores(file, src string) ([]string, error) {
	fset := token.NewFileSet()
	tree, err := parser.ParseFile(fset, file, src, 0)
	if err != nil {
		return nil, err
	}
	namesClock := regexp.MustCompile(`WithClock|\bclock\b`)
	var bare []string
	ast.Inspect(tree, func(n ast.Node) bool {
		c, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		name := ""
		switch f := c.Fun.(type) {
		case *ast.Ident:
			name = f.Name
		case *ast.SelectorExpr:
			name = f.Sel.Name
		}
		if name != "NewNonce"+"Store" {
			return true
		}
		// the call's own text, from its opening paren to its matching close
		text := src[fset.Position(c.Lparen).Offset : fset.Position(c.Rparen).Offset+1]
		if !namesClock.MatchString(text) {
			bare = append(bare, fmt.Sprintf("%s:%d", file, fset.Position(c.Pos()).Line))
		}
		return true
	})
	return bare, nil
}

func TestBareNonceStoresReadsTheCallsOwnText(t *testing.T) {
	cases := []struct {
		name string
		body string
		want []string // lines
	}{
		{"a bare store directly above one with a clock is named",
			"a := auth.NewNonceStore(time.Minute)\nb := auth.NewNonceStore(time.Minute, auth.WithClock(c))", []string{"4"}},
		{"a call that runs on to the next line with its clock there is not named",
			"a := auth.NewNonceStore(time.Minute,\n\tauth.WithClock(c))", nil},
		{"a clock option held in a variable named clock is not named",
			"a := auth.NewNonceStore(time.Minute, auth.WithKey(k), clock)", nil},
		{"a bare store with a clock on a later statement is named",
			"a := auth.NewNonceStore(time.Minute)\n_ = auth.WithClock(c)", []string{"4"}},
		{"a call named in a string or a comment is not a call",
			"// auth.NewNonceStore(time.Minute)\n_ = \"auth.NewNonceStore(time.Minute)\"", nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			src := "package p\n\nfunc f() {\n" + c.body + "\n}\n"
			got, err := bareNonceStores("x.go", src)
			if err != nil {
				t.Fatal(err)
			}
			var want []string
			for _, l := range c.want {
				want = append(want, "x.go:"+l)
			}
			if strings.Join(got, " ") != strings.Join(want, " ") {
				t.Fatalf("got %v, want %v", got, want)
			}
		})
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
