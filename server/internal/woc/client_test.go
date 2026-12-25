package woc

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
)

func newTestClient(t *testing.T, handler http.HandlerFunc) (*Client, *int32) {
	t.Helper()
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		handler(w, r)
	}))
	t.Cleanup(server.Close)

	var slept []time.Duration
	client := NewClient(server.URL,
		WithMinSpacing(0),
		WithRetryDelay(time.Millisecond),
		WithSleep(func(d time.Duration) { slept = append(slept, d) }),
	)
	return client, &calls
}

// pagedHistory is a stub of WhatsOnChain's paged history routes for address:
// /confirmed/history serves pages (pages[0] the newest, each in ascending
// height), chained by nextPageToken, and /unconfirmed/history serves
// unconfirmed.
func pagedHistory(t *testing.T, address string, pages [][]string, heights map[string]int, unconfirmed []string) http.HandlerFunc {
	t.Helper()
	token := func(i int) string { return fmt.Sprintf("page+%d/token=", i) } // escaping matters
	return func(w http.ResponseWriter, r *http.Request) {
		entries := func(txids []string) []map[string]any {
			out := []map[string]any{}
			for _, txid := range txids {
				out = append(out, map[string]any{"tx_hash": txid, "height": heights[txid]})
			}
			return out
		}
		reply := map[string]any{"address": address, "script": "76a9", "error": ""}
		switch r.URL.Path {
		case "/address/" + address + "/unconfirmed/history":
			reply["result"] = entries(unconfirmed)
		case "/address/" + address + "/confirmed/history":
			page := 0
			if got := r.URL.Query().Get("token"); got != "" {
				page = -1
				for i := range pages {
					if token(i) == got {
						page = i
					}
				}
				if page < 0 {
					t.Errorf("unknown token %q", got)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
			}
			reply["result"] = entries(pages[page])
			if page+1 < len(pages) {
				reply["nextPageToken"] = token(page + 1)
			}
		default:
			t.Errorf("unexpected path %q", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		json.NewEncoder(w).Encode(reply)
	}
}

func TestGetHistoryReadsEveryPageOldestFirstWithUnconfirmedLast(t *testing.T) {
	// 207 confirmed transactions at heights 1..207 in three pages of 100,
	// 100 and 7 (newest page first, each page ascending), and one unconfirmed.
	heights := map[string]int{}
	var all []string
	for h := 1; h <= 207; h++ {
		txid := fmt.Sprintf("tx%03d", h)
		heights[txid] = h
		all = append(all, txid)
	}
	pages := [][]string{all[107:207], all[7:107], all[0:7]}
	client, _ := newTestClient(t, pagedHistory(t, "mAnchor", pages, heights, []string{"mempool"}))

	history, err := client.GetHistory("mAnchor")
	if err != nil {
		t.Fatalf("GetHistory: %v", err)
	}
	if len(history) != 208 {
		t.Fatalf("len(history) = %d, want 208", len(history))
	}
	seen := map[string]bool{}
	for i, entry := range history[:207] {
		if entry.TxHash != all[i] || entry.Height != i+1 {
			t.Fatalf("history[%d] = %+v, want %s at height %d (oldest first)", i, entry, all[i], i+1)
		}
		seen[entry.TxHash] = true
	}
	if last := history[207]; last.TxHash != "mempool" || last.Height != 0 {
		t.Fatalf("history[207] = %+v, want the unconfirmed one last at height 0", last)
	}
	if seen["mempool"] || len(seen) != 207 {
		t.Fatalf("a tx_hash appears more than once")
	}
}

func TestGetHistoryListsATransactionOnceWhenItShowsInTwoReplies(t *testing.T) {
	// A transaction that confirms between the reads shows as both
	// unconfirmed and confirmed; a block landing between pages repeats an
	// entry across two of them.
	heights := map[string]int{"a": 1, "b": 2, "c": 3}
	pages := [][]string{{"b", "c"}, {"a", "b"}}
	client, _ := newTestClient(t, pagedHistory(t, "mAnchor", pages, heights, []string{"c", "d"}))

	history, err := client.GetHistory("mAnchor")
	if err != nil {
		t.Fatalf("GetHistory: %v", err)
	}
	want := []HistoryEntry{{TxHash: "a", Height: 1}, {TxHash: "b", Height: 2}, {TxHash: "c", Height: 3}, {TxHash: "d", Height: 0}}
	if fmt.Sprint(history) != fmt.Sprint(want) {
		t.Fatalf("history = %+v, want %+v", history, want)
	}
}

func TestGetHistoryFailsPastThePageCapRatherThanReturningAShortList(t *testing.T) {
	client, calls := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/unconfirmed/history") {
			w.Write([]byte(`{"address":"mEndless","result":[],"error":""}`))
			return
		}
		n := len(r.URL.Query().Get("token"))
		w.Write([]byte(fmt.Sprintf(`{"address":"mEndless","result":[{"tx_hash":"tx%d","height":%d}],"nextPageToken":"%s","error":""}`,
			n, 1000-n, strings.Repeat("x", n+1))))
	})

	history, err := client.GetHistory("mEndless")
	if err == nil {
		t.Fatalf("GetHistory returned %d entries and no error, want an error past the cap", len(history))
	}
	if history != nil {
		t.Fatalf("history = %d entries, want none alongside the error", len(history))
	}
	var tooLong *chain.HistoryTooLongError
	if !errors.As(err, &tooLong) || tooLong.Address != "mEndless" || tooLong.Pages != maxHistoryPages {
		t.Fatalf("error = %v, want a *chain.HistoryTooLongError naming mEndless and the cap of %d pages", err, maxHistoryPages)
	}
	if !strings.Contains(err.Error(), "mEndless") || !strings.Contains(err.Error(), fmt.Sprintf("%d pages", maxHistoryPages)) {
		t.Fatalf("error = %q, want it to name the address and the cap of %d pages", err, maxHistoryPages)
	}
	if int(*calls) > maxHistoryPages+2 {
		t.Fatalf("calls = %d, want the reads to stop at the cap", *calls)
	}
}

func TestGetHistoryTreatsAnErrorFieldAsAnError(t *testing.T) {
	for _, route := range []string{"/confirmed/history", "/unconfirmed/history"} {
		client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(r.URL.Path, route) {
				w.Write([]byte(`{"address":"mAnchor","result":[],"error":"address history too large"}`))
				return
			}
			w.Write([]byte(`{"address":"mAnchor","result":[{"tx_hash":"tx1","height":5}],"error":""}`))
		})

		history, err := client.GetHistory("mAnchor")
		if err == nil || !strings.Contains(err.Error(), "address history too large") {
			t.Fatalf("%s: history = %+v, err = %v, want the reply's error", route, history, err)
		}
	}
}

// neverSeen is WhatsOnChain's reply for an address with no transaction ever:
// /confirmed/history answers a plain-text 404, /unconfirmed/history an empty
// 200.
func neverSeen(address string, unconfirmed []string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/address/" + address + "/confirmed/history":
			http.Error(w, "Not Found", http.StatusNotFound)
		case "/address/" + address + "/unconfirmed/history":
			result := []map[string]any{}
			for _, txid := range unconfirmed {
				result = append(result, map[string]any{"tx_hash": txid, "height": 0})
			}
			json.NewEncoder(w).Encode(map[string]any{"address": address, "result": result, "error": ""})
		default:
			http.Error(w, "unexpected path", http.StatusTeapot)
		}
	}
}

func TestGetHistoryOfAnAddressWithNoTransactionIsEmptyNotAnError(t *testing.T) {
	client, _ := newTestClient(t, neverSeen("mFresh", nil))

	history, err := client.GetHistory("mFresh")
	if err != nil {
		t.Fatalf("GetHistory: %v, want no error for an address WhatsOnChain has never seen", err)
	}
	if len(history) != 0 {
		t.Fatalf("history = %+v, want empty", history)
	}
}

func TestGetHistoryStillReturnsTheUnconfirmedOnesWhenConfirmedAnswers404(t *testing.T) {
	client, _ := newTestClient(t, neverSeen("mFresh", []string{"tx1", "tx2"}))

	history, err := client.GetHistory("mFresh")
	if err != nil {
		t.Fatalf("GetHistory: %v", err)
	}
	want := []HistoryEntry{{TxHash: "tx1", Height: 0}, {TxHash: "tx2", Height: 0}}
	if fmt.Sprint(history) != fmt.Sprint(want) {
		t.Fatalf("history = %+v, want %+v", history, want)
	}
}

func TestGetHistoryFailsWhenALaterConfirmedPageAnswers404(t *testing.T) {
	heights := map[string]int{"a": 1, "b": 2}
	inner := pagedHistory(t, "mAnchor", [][]string{{"b"}, {"a"}}, heights, nil)
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("token") != "" {
			http.Error(w, "Not Found", http.StatusNotFound)
			return
		}
		inner(w, r)
	})

	history, err := client.GetHistory("mAnchor")
	if err == nil {
		t.Fatalf("GetHistory returned %+v and no error, want the 404 on the second page", history)
	}
	if !strings.Contains(err.Error(), "404") {
		t.Fatalf("error = %q, want it to say 404", err)
	}
}

func TestGetHistoryFailsOn404OfTheUnconfirmedHistory(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/unconfirmed/history") {
			http.Error(w, "Not Found", http.StatusNotFound)
			return
		}
		w.Write([]byte(`{"address":"mAnchor","result":[],"error":""}`))
	})

	if history, err := client.GetHistory("mAnchor"); err == nil {
		t.Fatalf("GetHistory returned %+v and no error, want the 404 on /unconfirmed/history", history)
	}
}

func TestGetHistoryFailsOnAServerErrorOrExhaustedRateLimitOnEitherEndpoint(t *testing.T) {
	for _, status := range []int{http.StatusInternalServerError, http.StatusTooManyRequests} {
		for _, route := range []string{"/confirmed/history", "/unconfirmed/history"} {
			client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, route) {
					http.Error(w, "nope", status)
					return
				}
				w.Write([]byte(`{"address":"mAnchor","result":[],"error":""}`))
			})

			history, err := client.GetHistory("mAnchor")
			if err == nil {
				t.Fatalf("%d on %s: history = %+v and no error, want an error", status, route, history)
			}
			if history != nil {
				t.Fatalf("%d on %s: history = %+v alongside the error, want none", status, route, history)
			}
		}
	}
}

func TestGetTransactionHexFailsOn404(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "Not Found", http.StatusNotFound)
	})

	if hexStr, err := client.GetTransactionHex("tx1"); err == nil {
		t.Fatalf("GetTransactionHex = %q and no error, want the 404 to stay an error", hexStr)
	}
}

func TestGetTransactionHex(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/tx/tx1/hex" {
			t.Errorf("path = %q, want /tx/tx1/hex", r.URL.Path)
		}
		w.Write([]byte("deadbeef\n"))
	})

	hexStr, err := client.GetTransactionHex("tx1")
	if err != nil {
		t.Fatalf("GetTransactionHex: %v", err)
	}
	if hexStr != "deadbeef" {
		t.Fatalf("hexStr = %q, want %q", hexStr, "deadbeef")
	}
}

func TestBroadcastReturnsTxID(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/tx/raw" {
			t.Errorf("method/path = %s %s, want POST /tx/raw", r.Method, r.URL.Path)
		}
		w.Write([]byte(`"abc123"`))
	})

	txid, err := client.Broadcast("deadbeef")
	if err != nil {
		t.Fatalf("Broadcast: %v", err)
	}
	if txid != "abc123" {
		t.Fatalf("txid = %q, want abc123", txid)
	}
}

func TestBroadcastSurfacesProviderError(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte("tx rejected: bad-txns-inputs-missingorspent"))
	})

	_, err := client.Broadcast("deadbeef")
	if err == nil {
		t.Fatal("expected an error, got nil")
	}
	apiErr, ok := err.(*APIError)
	if !ok {
		t.Fatalf("error type = %T, want *APIError", err)
	}
	if apiErr.Status != http.StatusBadRequest {
		t.Fatalf("Status = %d, want 400", apiErr.Status)
	}
}

func TestGetUtxos(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"tx_hash":"tx1","tx_pos":0,"value":1000,"height":100}]`))
	})

	utxos, err := client.GetUtxos("mAddr")
	if err != nil {
		t.Fatalf("GetUtxos: %v", err)
	}
	if len(utxos) != 1 || utxos[0].TxHash != "tx1" || utxos[0].TxPos != 0 || utxos[0].Value != 1000 {
		t.Fatalf("utxos = %+v", utxos)
	}
}

func TestGetBalance(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"confirmed":100,"unconfirmed":5}`))
	})

	balance, err := client.GetBalance("mAddr")
	if err != nil {
		t.Fatalf("GetBalance: %v", err)
	}
	if balance.Confirmed != 100 || balance.Unconfirmed != 5 {
		t.Fatalf("balance = %+v", balance)
	}
}

func TestRetriesAfterRateLimit(t *testing.T) {
	var attempt int32
	client, calls := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		n := atomic.AddInt32(&attempt, 1)
		if n == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.Write([]byte(`[]`))
	})

	if _, err := client.GetUtxos("mAddr"); err != nil {
		t.Fatalf("GetUtxos: %v", err)
	}
	if *calls != 2 {
		t.Fatalf("calls = %d, want 2 (one 429, one success)", *calls)
	}
}

func TestGivesUpAfterRepeatedRateLimit(t *testing.T) {
	client, calls := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	})

	_, err := client.GetUtxos("mAddr")
	if err == nil {
		t.Fatal("expected an error after repeated 429s, got nil")
	}
	if *calls < 2 {
		t.Fatalf("calls = %d, want at least 2 (it should retry before giving up)", *calls)
	}
}

func TestDefaultClientHasARequestTimeout(t *testing.T) {
	client := NewClient("http://example.invalid")
	if client.httpClient.Timeout <= 0 {
		t.Fatal("default http client has no timeout: a silent WhatsOnChain would hang a request for ever")
	}
	if client.httpClient == http.DefaultClient {
		t.Fatal("default http client is http.DefaultClient, which has no timeout")
	}
}

func TestRequestToAServerThatNeverAnswersFailsWithinTheTimeout(t *testing.T) {
	var calls int32
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(server.Close)
	t.Cleanup(func() { close(release) })

	client := NewClient(server.URL,
		WithMinSpacing(0),
		WithRetryDelay(time.Millisecond),
		WithSleep(func(time.Duration) {}),
		WithTimeout(100*time.Millisecond),
	)

	done := make(chan error, 1)
	go func() {
		_, err := client.GetHistory("mAddress")
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("GetHistory returned no error from a server that never answered")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("GetHistory hung on a server that never answers")
	}
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("a timed-out request was sent %d times, want 1: retrying a hung server multiplies the wait", got)
	}
}

func TestHistoryCapIsPastSixtyPages(t *testing.T) {
	if maxHistoryPages <= 60 {
		t.Fatalf("maxHistoryPages = %d, want past 60: a key that sends a message per transaction passes 5000 of them", maxHistoryPages)
	}
}

func TestGetSpenderNamesTheTransactionThatSpentAnOutput(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/tx/aa11/0/spent" {
			t.Errorf("path = %q, want /tx/aa11/0/spent", r.URL.Path)
		}
		w.Write([]byte(`{"txid":"bb22","vin":1}`))
	})

	spender, spent, err := client.GetSpender("aa11", 0)
	if err != nil || !spent || spender != "bb22" {
		t.Fatalf("GetSpender = %q, %v, %v; want bb22, true, nil", spender, spent, err)
	}
}

func TestGetSpenderTakesAn404ForAnUnspentOutput(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		w.Write([]byte("not found"))
	})

	spender, spent, err := client.GetSpender("aa11", 0)
	if err != nil || spent || spender != "" {
		t.Fatalf("GetSpender = %q, %v, %v; want unspent without an error", spender, spent, err)
	}
}

func TestGetSpenderFailsOnAnyOtherAnswer(t *testing.T) {
	client, _ := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	})

	if _, _, err := client.GetSpender("aa11", 0); err == nil {
		t.Fatal("GetSpender succeeded on a 500, want an error")
	}
}

// mw-ev7oyy.30: a 429 that says when to come back is waited out, to a cap.
func TestRateLimitWaitsTheRetryAfterItCarries(t *testing.T) {
	var slept []time.Duration
	var attempt int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&attempt, 1) == 1 {
			w.Header().Set("Retry-After", "3")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.Write([]byte(`[]`))
	}))
	t.Cleanup(server.Close)
	client := NewClient(server.URL, WithMinSpacing(0), WithRetryDelay(time.Millisecond),
		WithSleep(func(d time.Duration) { slept = append(slept, d) }))

	if _, err := client.GetUtxos("mAddr"); err != nil {
		t.Fatalf("GetUtxos: %v", err)
	}
	if len(slept) != 1 || slept[0] != 3*time.Second {
		t.Fatalf("slept %v, want one wait of the 3 s Retry-After", slept)
	}
}

func TestRateLimitRetryAfterIsCapped(t *testing.T) {
	var slept []time.Duration
	var attempt int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&attempt, 1) == 1 {
			w.Header().Set("Retry-After", "3600")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.Write([]byte(`[]`))
	}))
	t.Cleanup(server.Close)
	client := NewClient(server.URL, WithMinSpacing(0), WithRetryDelay(time.Millisecond),
		WithSleep(func(d time.Duration) { slept = append(slept, d) }))

	if _, err := client.GetUtxos("mAddr"); err != nil {
		t.Fatalf("GetUtxos: %v", err)
	}
	if len(slept) != 1 || slept[0] != maxRetryAfter {
		t.Fatalf("slept %v, want one wait of the cap %s", slept, maxRetryAfter)
	}
}

func TestRateLimitWithoutAUsableRetryAfterKeepsTheBackoff(t *testing.T) {
	for _, header := range []string{"", "soon", "-5"} {
		var slept []time.Duration
		var attempt int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if atomic.AddInt32(&attempt, 1) == 1 {
				if header != "" {
					w.Header().Set("Retry-After", header)
				}
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			w.Write([]byte(`[]`))
		}))
		client := NewClient(server.URL, WithMinSpacing(0), WithRetryDelay(time.Millisecond),
			WithSleep(func(d time.Duration) { slept = append(slept, d) }))
		if _, err := client.GetUtxos("mAddr"); err != nil {
			t.Fatalf("Retry-After %q: GetUtxos: %v", header, err)
		}
		server.Close()
		if len(slept) != 1 || slept[0] != time.Millisecond {
			t.Fatalf("Retry-After %q: slept %v, want the 1 ms backoff", header, slept)
		}
	}
}

func TestGetRecentHistoryStopsAtTheFirstPageItKnowsEverythingOf(t *testing.T) {
	// 450 confirmed transactions in pages of 100 (newest page first); the
	// newest 130 are new to the caller, so pages 1 and 2 are read and page 3,
	// which it knows all of, ends the walk (it is read, to prove it is known).
	heights := map[string]int{}
	var all []string
	for h := 1; h <= 450; h++ {
		txid := fmt.Sprintf("tx%03d", h)
		heights[txid] = h
		all = append(all, txid)
	}
	pages := [][]string{all[350:450], all[250:350], all[150:250], all[50:150], all[0:50]}
	client, calls := newTestClient(t, pagedHistory(t, "mAnchor", pages, heights, []string{"mempool"}))
	known := map[string]bool{}
	for _, txid := range all[:320] {
		known[txid] = true
	}

	history, err := client.GetRecentHistory("mAnchor", func(txid string) bool { return known[txid] })
	if err != nil {
		t.Fatalf("GetRecentHistory: %v", err)
	}
	if int(*calls) != 1+3 {
		t.Fatalf("calls = %d, want 4 (unconfirmed, then three confirmed pages)", *calls)
	}
	if len(history) != 301 || history[0].TxHash != "tx151" || history[299].TxHash != "tx450" || history[300].TxHash != "mempool" {
		t.Fatalf("history = %d entries from %+v to %+v, want tx151..tx450 oldest first, then the unconfirmed one", len(history), history[0], history[len(history)-1])
	}
}

func TestGetRecentHistoryReadsPastTheWholeHistoryCapWhenTheOldPagesAreKnown(t *testing.T) {
	// 25,000 transactions is 250 pages: GetHistory refuses, the recent read does not.
	total := 25_000
	heights := map[string]int{}
	var pages [][]string
	for p := 0; p < total/100; p++ {
		var page []string
		for i := 0; i < 100; i++ {
			h := total - (p+1)*100 + i + 1
			txid := fmt.Sprintf("tx%06d", h)
			heights[txid] = h
			page = append(page, txid)
		}
		pages = append(pages, page)
	}
	client, _ := newTestClient(t, pagedHistory(t, "mAnchor", pages, heights, nil))

	if _, err := client.GetHistory("mAnchor"); err == nil {
		t.Fatalf("GetHistory read 250 pages, want it to refuse past the cap")
	}
	history, err := client.GetRecentHistory("mAnchor", func(txid string) bool { return heights[txid] <= total-100 })
	if err != nil {
		t.Fatalf("GetRecentHistory: %v", err)
	}
	if len(history) != 200 {
		t.Fatalf("history = %d entries, want the newest page and the known one after it", len(history))
	}
}

func TestGetRecentHistoryOfAnAddressNeverSeenIsEmpty(t *testing.T) {
	client, _ := newTestClient(t, neverSeen("mFresh", []string{"mempool"}))
	history, err := client.GetRecentHistory("mFresh", func(string) bool { return false })
	if err != nil || len(history) != 1 || history[0].TxHash != "mempool" {
		t.Fatalf("history = %+v, err = %v, want the unconfirmed one", history, err)
	}
}

// growingHistory is a WhatsOnChain stub whose address can gain transactions
// between reads. confirmed is oldest first (height = its place, from 1) and
// is served newest page first, size a page; a page's nextPageToken names the
// oldest transaction on it, so it points at the same place after new ones
// arrive. requests counts the confirmed reads by token ("" is page one), and
// refuse answers the next read of a token with that status.
type growingHistory struct {
	mu          sync.Mutex
	size        int
	confirmed   []string
	unconfirmed []string
	requests    map[string]int
	refuse      map[string]int
}

// newGrowingHistory holds tx01..txNN confirmed, two a page.
func newGrowingHistory(confirmed int) *growingHistory {
	g := &growingHistory{size: 2, requests: map[string]int{}, refuse: map[string]int{}}
	g.arrive(confirmed)
	return g
}

// arrive confirms n more transactions.
func (g *growingHistory) arrive(n int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for range make([]struct{}, n) {
		g.confirmed = append(g.confirmed, fmt.Sprintf("tx%02d", len(g.confirmed)+1))
	}
}

// before is the token of the page of transactions older than txid.
func before(txid string) string { return "before:" + txid }

func (g *growingHistory) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	defer g.mu.Unlock()
	result := []map[string]any{}
	reply := map[string]any{"error": ""}
	if strings.HasSuffix(r.URL.Path, "/unconfirmed/history") {
		for _, txid := range g.unconfirmed {
			result = append(result, map[string]any{"tx_hash": txid, "height": 0})
		}
	} else {
		token := r.URL.Query().Get("token")
		g.requests[token]++
		if status, ok := g.refuse[token]; ok {
			delete(g.refuse, token)
			http.Error(w, "refused", status)
			return
		}
		end := len(g.confirmed)
		for i, txid := range g.confirmed {
			if token == before(txid) {
				end = i
			}
		}
		start := max(end-g.size, 0)
		for i := start; i < end; i++ {
			result = append(result, map[string]any{"tx_hash": g.confirmed[i], "height": i + 1})
		}
		if start > 0 {
			reply["nextPageToken"] = before(g.confirmed[start])
		}
	}
	reply["result"] = result
	json.NewEncoder(w).Encode(reply)
}

// client is a Client of g that gives up on the first 429.
func (g *growingHistory) client(t *testing.T, opts ...Option) *Client {
	t.Helper()
	server := httptest.NewServer(g)
	t.Cleanup(server.Close)
	return NewClient(server.URL, append([]Option{WithMinSpacing(0), WithMaxAttempts(1), WithSleep(func(time.Duration) {})}, opts...)...)
}

// historyReads are the two ways a history is read; the recent one knows
// nothing, so it reads as far as the whole one.
var historyReads = map[string]func(*Client) ([]HistoryEntry, error){
	"GetHistory": func(c *Client) ([]HistoryEntry, error) { return c.GetHistory("mAnchor") },
	"GetRecentHistory": func(c *Client) ([]HistoryEntry, error) {
		return c.GetRecentHistory("mAnchor", func(string) bool { return false })
	},
}

// mw-ev7oyy.104: a 429 partway through the pages lost the ones already read,
// so the next read started over and met the limit again.
func TestAHistoryRefusedPartwayGoesOnFromThePageItStoppedAt(t *testing.T) {
	for name, read := range historyReads {
		t.Run(name, func(t *testing.T) {
			unrefused, err := read(newGrowingHistory(12).client(t))
			if err != nil {
				t.Fatalf("unrefused read: %v", err)
			}

			g := newGrowingHistory(12) // six pages
			g.refuse[before("tx07")] = http.StatusTooManyRequests
			client := g.client(t)
			if history, err := read(client); err == nil || history != nil {
				t.Fatalf("refused read: history = %+v, err = %v, want only the 429", history, err)
			}

			history, err := read(client)
			if err != nil {
				t.Fatalf("second read: %v", err)
			}
			if fmt.Sprint(history) != fmt.Sprint(unrefused) {
				t.Fatalf("second read = %+v, want %+v", history, unrefused)
			}
			want := map[string]int{"": 2, before("tx11"): 1, before("tx09"): 1, before("tx07"): 2, before("tx05"): 1, before("tx03"): 1}
			if fmt.Sprint(g.requests) != fmt.Sprint(want) {
				t.Fatalf("confirmed pages asked for = %v, want %v (pages two and three once)", g.requests, want)
			}
		})
	}
}

// What arrived between the refused read and the next (a revoke, say) must be
// in the answer: the newest pages are read again until they meet the kept ones.
func TestAResumedHistoryHoldsWhatArrivedInBetween(t *testing.T) {
	for name, read := range historyReads {
		t.Run(name, func(t *testing.T) {
			g := newGrowingHistory(12)
			g.refuse[before("tx07")] = http.StatusTooManyRequests
			client := g.client(t)
			if _, err := read(client); err == nil {
				t.Fatal("refused read succeeded, want the 429")
			}

			g.arrive(5) // two whole pages and one more
			g.unconfirmed = []string{"mempool"}
			history, err := read(client)
			if err != nil {
				t.Fatalf("second read: %v", err)
			}
			var want []HistoryEntry
			for i := 1; i <= 17; i++ {
				want = append(want, HistoryEntry{TxHash: fmt.Sprintf("tx%02d", i), Height: i})
			}
			want = append(want, HistoryEntry{TxHash: "mempool"})
			if fmt.Sprint(history) != fmt.Sprint(want) {
				t.Fatalf("second read = %+v, want %+v", history, want)
			}
			if g.requests[before("tx11")] != 1 || g.requests[before("tx09")] != 1 {
				t.Fatalf("confirmed pages asked for = %v, want the kept ones not asked for again", g.requests)
			}
		})
	}
}

// testClock is a clock the test moves.
type testClock struct{ at time.Time }

func (c *testClock) now() time.Time          { return c.at }
func (c *testClock) advance(d time.Duration) { c.at = c.at.Add(d) }

// refuseAt has g answer the next read of token with status, then reads and
// requires the refusal.
func refuseAt(t *testing.T, g *growingHistory, client *Client, token string, status int) {
	t.Helper()
	g.refuse[token] = status
	if history, err := client.GetHistory("mAnchor"); err == nil {
		t.Fatalf("GetHistory = %+v, want the %d", history, status)
	}
}

// readWhole reads and requires tx01..txNN, then says which pages were asked
// for since the requests were last cleared.
func readWhole(t *testing.T, g *growingHistory, client *Client, n int) map[string]int {
	t.Helper()
	history, err := client.GetHistory("mAnchor")
	if err != nil {
		t.Fatalf("GetHistory: %v", err)
	}
	if len(history) != n || history[0].TxHash != "tx01" || history[n-1].TxHash != fmt.Sprintf("tx%02d", n) {
		t.Fatalf("history = %+v, want tx01..tx%02d", history, n)
	}
	asked := g.requests
	g.requests = map[string]int{}
	return asked
}

func TestKeptHistoryPagesExpire(t *testing.T) {
	setUp := func(t *testing.T) (*growingHistory, *Client, *testClock) {
		clock := &testClock{at: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
		g := newGrowingHistory(12)
		return g, g.client(t, WithClock(clock.now)), clock
	}

	t.Run("they serve for less than 5 minutes", func(t *testing.T) {
		for age, pageTwo := range map[time.Duration]int{keptHistoryFor - time.Second: 0, keptHistoryFor: 1} {
			g, client, clock := setUp(t)
			refuseAt(t, g, client, before("tx07"), http.StatusTooManyRequests)
			g.requests = map[string]int{}
			clock.advance(age)
			if asked := readWhole(t, g, client, 12); asked[before("tx11")] != pageTwo {
				t.Fatalf("%s later: pages asked for = %v, want page two %d times", age, asked, pageTwo)
			}
		}
	})

	t.Run("counted from the first one's read, however often it is resumed", func(t *testing.T) {
		g, client, clock := setUp(t)
		refuseAt(t, g, client, before("tx07"), http.StatusTooManyRequests)
		clock.advance(3 * time.Minute)
		refuseAt(t, g, client, before("tx05"), http.StatusTooManyRequests)
		g.requests = map[string]int{}
		clock.advance(2 * time.Minute)
		if asked := readWhole(t, g, client, 12); asked[before("tx11")] != 1 {
			t.Fatalf("pages asked for = %v, want them all read again", asked)
		}
	})

	t.Run("a read that succeeds drops them", func(t *testing.T) {
		g, client, _ := setUp(t)
		refuseAt(t, g, client, before("tx07"), http.StatusTooManyRequests)
		readWhole(t, g, client, 12)
		if asked := readWhole(t, g, client, 12); len(asked) != 6 {
			t.Fatalf("pages asked for = %v, want all six", asked)
		}
		if len(client.kept) != 0 {
			t.Fatalf("kept = %v, want nothing", client.kept)
		}
	})

	t.Run("another address's are cleared as reads happen", func(t *testing.T) {
		g, client, clock := setUp(t)
		refuseAt(t, g, client, before("tx07"), http.StatusTooManyRequests)
		clock.advance(keptHistoryFor)
		if _, err := client.GetHistory("mOther"); err != nil {
			t.Fatalf("GetHistory: %v", err)
		}
		if len(client.kept) != 0 {
			t.Fatalf("kept = %v, want the expired ones gone", client.kept)
		}
	})
}

func TestAKeptTokenTheProviderRefusesStartsOver(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusNotFound} {
		g := newGrowingHistory(12)
		client := g.client(t)
		refuseAt(t, g, client, before("tx07"), http.StatusTooManyRequests)
		g.requests = map[string]int{}
		g.refuse[before("tx07")] = status
		asked := readWhole(t, g, client, 12)
		want := map[string]int{"": 2, before("tx11"): 1, before("tx09"): 1, before("tx07"): 2, before("tx05"): 1, before("tx03"): 1}
		if fmt.Sprint(asked) != fmt.Sprint(want) {
			t.Fatalf("%d: pages asked for = %v, want %v (read again from page one)", status, asked, want)
		}
	}

	// A server error on it is no refusal of the token: the pages stay.
	g := newGrowingHistory(12)
	client := g.client(t)
	refuseAt(t, g, client, before("tx07"), http.StatusTooManyRequests)
	refuseAt(t, g, client, before("tx07"), http.StatusInternalServerError)
	g.requests = map[string]int{}
	if asked := readWhole(t, g, client, 12); asked[before("tx11")] != 0 {
		t.Fatalf("pages asked for = %v, want the kept ones not asked for again", asked)
	}
}

func TestKeptPagesCountTowardsThePageCap(t *testing.T) {
	g := newGrowingHistory(2*maxHistoryPages + 2) // one page past the cap
	client := g.client(t)
	// The token of the 151st page.
	refuseAt(t, g, client, before(fmt.Sprintf("tx%02d", len(g.confirmed)-299)), http.StatusTooManyRequests)
	g.requests = map[string]int{}

	history, err := client.GetHistory("mAnchor")
	var tooLong *chain.HistoryTooLongError
	if !errors.As(err, &tooLong) || history != nil {
		t.Fatalf("history = %d entries, err = %v, want a *chain.HistoryTooLongError and no list", len(history), err)
	}
	if len(g.requests) != 1+maxHistoryPages-150 {
		t.Fatalf("%d pages asked for, want page one and the 50 left under the cap", len(g.requests))
	}
	if len(client.kept) != 0 {
		t.Fatalf("kept = %d addresses, want none after the cap", len(client.kept))
	}
}

func TestAResumedRecentHistoryStopsAtAKeptPageItKnows(t *testing.T) {
	g := newGrowingHistory(12)
	client := g.client(t)
	known := func(txid string) bool { return txid <= "tx08" }
	g.refuse[before("tx09")] = http.StatusTooManyRequests
	if _, err := client.GetRecentHistory("mAnchor", known); err == nil {
		t.Fatal("refused read succeeded, want the 429")
	}
	// The kept page two (tx09, tx10) is known by now.
	g.requests = map[string]int{}
	history, err := client.GetRecentHistory("mAnchor", func(txid string) bool { return txid == "tx09" || txid == "tx10" })
	if err != nil {
		t.Fatalf("GetRecentHistory: %v", err)
	}
	if len(history) != 4 || history[0].TxHash != "tx09" || len(g.requests) != 1 {
		t.Fatalf("history = %+v, pages asked for = %v, want tx09..tx12 from page one and the kept page", history, g.requests)
	}
}

func TestTwoReadsOfOneAddressAtOnce(t *testing.T) {
	g := newGrowingHistory(12)
	client := g.client(t)
	var wg sync.WaitGroup
	for i := range make([]struct{}, 8) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%2 == 0 {
				g.mu.Lock()
				g.refuse[before("tx07")] = http.StatusTooManyRequests
				g.mu.Unlock()
			}
			if history, err := client.GetHistory("mAnchor"); err == nil && len(history) != 12 {
				t.Errorf("history = %+v, want all twelve or an error", history)
			}
		}()
	}
	wg.Wait()
}
