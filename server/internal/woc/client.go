// Package woc is a client for the WhatsOnChain REST API: the one place in
// this backend that talks to it, so the poller and the /api proxy endpoints
// share its rate limiting and retry behaviour.
package woc

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/chain"
)

// DefaultTestnetBase is WhatsOnChain's testnet API base URL.
const DefaultTestnetBase = "https://api.whatsonchain.com/v1/bsv/test"

// WhatsOnChain rate-limits at 3 requests/s per IP without a key.
const defaultMinSpacing = 350 * time.Millisecond

// defaultRequestTimeout bounds one HTTP request to WhatsOnChain, so a provider
// that accepts the connection and never answers fails the request instead of
// hanging whoever waits on it (a licence walk holds a phone's request open).
const defaultRequestTimeout = 10 * time.Second

// maxRetryAfter caps how long a 429's Retry-After is waited out.
const maxRetryAfter = 10 * time.Second

const (
	defaultMaxAttempts       = 5
	defaultInitialRetryDelay = 500 * time.Millisecond
)

// APIError is a non-2xx response from WhatsOnChain, surfaced to callers
// instead of being retried further (except 429, which Client retries
// itself before giving up). It is chain.ProviderError, which the handlers
// map to 502.
type APIError = chain.ProviderError

// HistoryEntry, Utxo and Balance are the chain package's types, which Client
// returns.
type (
	HistoryEntry = chain.HistoryEntry
	Utxo         = chain.Utxo
	Balance      = chain.Balance
)

// Client implements chain.Chain, and chain.SpendReader.
var (
	_ chain.Chain       = (*Client)(nil)
	_ chain.SpendReader = (*Client)(nil)
)

// providerName is how a *chain.ProviderError from Client names its source.
const providerName = "WhatsOnChain"

// Client talks to WhatsOnChain, pacing requests under its rate limit and
// retrying a 429 with exponential backoff and bounding each request with a
// timeout. Its HTTP client, sleep function, and timing are all overridable so
// tests never touch the network or a real clock.
type Client struct {
	baseURL     string
	httpClient  *http.Client
	minSpacing  time.Duration
	maxAttempts int
	retryDelay  time.Duration
	sleep       func(time.Duration)

	mu          sync.Mutex
	lastRequest time.Time
	hasSent     bool

	now    func() time.Time
	keptMu sync.Mutex
	kept   map[string]*keptHistory // by address
}

// Option configures a Client constructed by NewClient.
type Option func(*Client)

// WithHTTPClient overrides the underlying *http.Client.
func WithHTTPClient(hc *http.Client) Option {
	return func(c *Client) { c.httpClient = hc }
}

// WithTimeout overrides the per-request timeout of the default HTTP client
// (defaultRequestTimeout). It replaces any client set by WithHTTPClient
// before it.
func WithTimeout(d time.Duration) Option {
	return func(c *Client) { c.httpClient = &http.Client{Timeout: d} }
}

// WithMinSpacing overrides the minimum spacing enforced between requests.
func WithMinSpacing(d time.Duration) Option {
	return func(c *Client) { c.minSpacing = d }
}

// WithMaxAttempts overrides how many times a request is attempted before a
// 429 or network error is given up on.
func WithMaxAttempts(n int) Option {
	return func(c *Client) { c.maxAttempts = n }
}

// WithRetryDelay overrides the initial retry delay (doubled each attempt).
func WithRetryDelay(d time.Duration) Option {
	return func(c *Client) { c.retryDelay = d }
}

// WithSleep overrides the function called to wait out spacing and backoff
// delays, so tests can capture or skip them instead of actually sleeping.
func WithSleep(fn func(time.Duration)) Option {
	return func(c *Client) { c.sleep = fn }
}

// WithClock overrides the clock the age of kept history pages is told by.
func WithClock(now func() time.Time) Option {
	return func(c *Client) { c.now = now }
}

var _ chain.RecentReader = (*Client)(nil)

// NewClient builds a Client against baseURL (e.g. DefaultTestnetBase).
func NewClient(baseURL string, opts ...Option) *Client {
	c := &Client{
		baseURL:     strings.TrimRight(baseURL, "/"),
		httpClient:  &http.Client{Timeout: defaultRequestTimeout},
		minSpacing:  defaultMinSpacing,
		maxAttempts: defaultMaxAttempts,
		retryDelay:  defaultInitialRetryDelay,
		sleep:       time.Sleep,
		now:         time.Now,
		kept:        map[string]*keptHistory{},
	}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

// maxHistoryPages caps how many pages of confirmed history GetHistory reads
// for one address (WhatsOnChain serves 100 transactions a page). A key that
// sends a message per transaction passes 5000 of them in weeks, so the cap is
// 20000; the licence walk reads a long-lived key's history only when it has
// no issuer to ask instead (licence.Find).
const maxHistoryPages = 200

// historyPage is one reply of WhatsOnChain's /confirmed/history or
// /unconfirmed/history.
type historyPage struct {
	Result []struct {
		TxHash string `json:"tx_hash"`
		Height int    `json:"height"`
	} `json:"result"`
	NextPageToken string `json:"nextPageToken"`
	Error         string `json:"error"`
}

// GetHistory returns address's whole transaction history, each transaction
// once: every confirmed one oldest first, then the unconfirmed ones (height
// 0). WhatsOnChain's /history holds only the newest 100, so it reads every
// page of /confirmed/history (the newest page first, older ones by
// nextPageToken) and /unconfirmed/history. Past maxHistoryPages it returns
// a *chain.HistoryTooLongError, never a short list: a list missing its oldest pages would read
// as a key that holds no licence. A read that fails partway keeps its pages
// for the next one (readConfirmed).
//
// WhatsOnChain answers a plain-text 404 on /confirmed/history for an address
// it has never seen (while /unconfirmed/history answers an empty 200), so a
// 404 on the first confirmed page means no confirmed history. Any other
// failure, including a 404 on a later page, stays an error.
func (c *Client) GetHistory(address string) ([]HistoryEntry, error) {
	// Unconfirmed first: a transaction confirming between the reads then
	// shows in both (and is kept as confirmed), rather than in neither.
	unconfirmed, err := c.getHistoryPage(fmt.Sprintf("/address/%s/unconfirmed/history", address))
	if err != nil {
		return nil, err
	}
	pages, err := c.readConfirmed(address, maxHistoryPages, nil)
	if err != nil {
		return nil, err
	}
	return assembleHistory(pages, unconfirmed), nil
}

// keptHistoryFor is how long the pages of a confirmed history read that
// failed partway serve later reads of the address, counted from when the
// first of them was asked for: the length of the licence TTL.
const keptHistoryFor = 5 * time.Minute

// keptHistory is the confirmed pages (newest page first) of a read that
// failed partway, and the token of the page it failed on. It is never changed
// once it is in Client.kept, so reads may share it.
type keptHistory struct {
	pages []historyPage
	token string
	at    time.Time // when the first of them was asked for
}

// holdsAny says whether a transaction of page is in the kept pages.
func (k *keptHistory) holdsAny(page historyPage) bool {
	held := txids(k.pages)
	for _, r := range page.Result {
		if held[r.TxHash] {
			return true
		}
	}
	return false
}

// readConfirmed reads address's confirmed history, newest page first, to its
// end or, with known given, to the first page whose every transaction is
// known. maxPages, when over 0, is the most pages it may hold.
//
// A read that fails after a page was read (a 429, say) keeps its pages. The
// next one still reads from the newest page, so that nothing which arrived in
// between (a revoke) is missed, until a page holds a kept transaction; it
// then takes the kept pages and goes on from the page that failed, instead of
// meeting the same limit on the same pages again.
func (c *Client) readConfirmed(address string, maxPages int, known func(string) bool) ([]historyPage, error) {
	kept := c.keptPages(address)
	var pages []historyPage
	token, at := "", c.now()
	onKeptToken := false // the next request is for the page a kept read failed on

read:
	for {
		if maxPages > 0 && len(pages) >= maxPages {
			c.forget(address)
			return nil, &chain.HistoryTooLongError{Address: address, Pages: maxPages}
		}
		path := fmt.Sprintf("/address/%s/confirmed/history", address)
		if token != "" {
			path += "?token=" + url.QueryEscape(token)
		}
		page, err := c.getHistoryPage(path)
		if err != nil {
			var apiErr *chain.ProviderError
			answered := errors.As(err, &apiErr)
			switch {
			case onKeptToken && answered && refusesToken(apiErr.Status):
				// The kept token is no longer taken: read from page one without them.
				c.forget(address)
				pages, token, at, onKeptToken = nil, "", c.now(), false
				continue
			case len(pages) == 0 && answered && apiErr.Status == http.StatusNotFound:
				page = historyPage{} // never seen: no confirmed history
			default:
				// A kept read not yet met stays, unless this one got further.
				if len(pages) > 0 && (kept == nil || !c.stillServes(kept) || len(pages) > len(kept.pages)) {
					c.keep(address, &keptHistory{pages: pages, token: token, at: at})
				}
				return nil, err
			}
		}
		onKeptToken = false
		pages = append(pages, page)
		if page.NextPageToken == "" || (known != nil && allKnown(page, known)) {
			break
		}
		token = page.NextPageToken

		if kept == nil || !c.stillServes(kept) || !kept.holdsAny(page) {
			continue
		}
		fresh := txids(pages)
		for _, old := range kept.pages {
			// A page read again in full would only count towards the cap twice.
			if !covers(fresh, old) {
				pages = append(pages, old)
			}
			if known != nil && allKnown(old, known) {
				break read
			}
		}
		token, at, onKeptToken = kept.token, kept.at, true
		kept = nil
	}
	c.forget(address)
	return pages, nil
}

// refusesToken says whether status is the provider turning a request down for
// what it asks, rather than failing or being too busy to answer it.
func refusesToken(status int) bool {
	return status >= 400 && status < 500 && status != http.StatusTooManyRequests
}

func txids(pages []historyPage) map[string]bool {
	held := make(map[string]bool)
	for _, page := range pages {
		for _, r := range page.Result {
			held[r.TxHash] = true
		}
	}
	return held
}

// covers says whether held has every transaction of page.
func covers(held map[string]bool, page historyPage) bool {
	for _, r := range page.Result {
		if !held[r.TxHash] {
			return false
		}
	}
	return true
}

func (c *Client) stillServes(kept *keptHistory) bool { return c.now().Sub(kept.at) < keptHistoryFor }

// keptPages is what is kept of address's history, nil when nothing is. It
// drops every address's expired pages on the way, so the map does not grow.
func (c *Client) keptPages(address string) *keptHistory {
	c.keptMu.Lock()
	defer c.keptMu.Unlock()
	for other, kept := range c.kept {
		if !c.stillServes(kept) {
			delete(c.kept, other)
		}
	}
	return c.kept[address]
}

func (c *Client) keep(address string, kept *keptHistory) {
	c.keptMu.Lock()
	defer c.keptMu.Unlock()
	c.kept[address] = kept
}

func (c *Client) forget(address string) {
	c.keptMu.Lock()
	defer c.keptMu.Unlock()
	delete(c.kept, address)
}

// assembleHistory is the confirmed pages (newest page first) oldest first,
// each transaction once, then the unconfirmed ones not already among them.
func assembleHistory(pages []historyPage, unconfirmed historyPage) []HistoryEntry {
	var confirmed []HistoryEntry
	for i := len(pages) - 1; i >= 0; i-- {
		for _, r := range pages[i].Result {
			confirmed = append(confirmed, HistoryEntry{TxHash: r.TxHash, Height: r.Height})
		}
	}
	sort.SliceStable(confirmed, func(i, j int) bool { return confirmed[i].Height < confirmed[j].Height })

	seen := make(map[string]bool)
	var history []HistoryEntry
	for _, entry := range confirmed {
		if !seen[entry.TxHash] {
			seen[entry.TxHash] = true
			history = append(history, entry)
		}
	}
	for _, r := range unconfirmed.Result {
		if !seen[r.TxHash] {
			seen[r.TxHash] = true
			history = append(history, HistoryEntry{TxHash: r.TxHash})
		}
	}
	return history
}

// GetRecentHistory is chain.RecentReader: the unconfirmed transactions and
// the newest pages of confirmed history, back to and including the first page
// of which known says every transaction is known. It has no page cap, because
// a read that stopped short of such a page would leave older new transactions
// behind a page the next poll finds known and never reads again; each page it
// reads is a page of transactions the caller had not dealt with. A read that
// fails partway keeps its pages for the next one (readConfirmed).
func (c *Client) GetRecentHistory(address string, known func(txid string) bool) ([]HistoryEntry, error) {
	unconfirmed, err := c.getHistoryPage(fmt.Sprintf("/address/%s/unconfirmed/history", address))
	if err != nil {
		return nil, err
	}
	pages, err := c.readConfirmed(address, 0, known)
	if err != nil {
		return nil, err
	}
	return assembleHistory(pages, unconfirmed), nil
}

// allKnown says whether known holds every transaction of a non-empty page.
func allKnown(page historyPage, known func(string) bool) bool {
	if len(page.Result) == 0 {
		return false
	}
	for _, r := range page.Result {
		if !known(r.TxHash) {
			return false
		}
	}
	return true
}

func (c *Client) getHistoryPage(path string) (historyPage, error) {
	body, err := c.get(path)
	if err != nil {
		return historyPage{}, err
	}
	var page historyPage
	if err := json.Unmarshal(body, &page); err != nil {
		return historyPage{}, fmt.Errorf("parsing history response: %w", err)
	}
	if page.Error != "" {
		return historyPage{}, fmt.Errorf("WhatsOnChain history error for %s: %s", path, page.Error)
	}
	return page, nil
}

// GetSpender names the transaction that spent output vout of txid.
// WhatsOnChain answers a 404 for an output nobody has spent, which is
// spent=false, not an error.
func (c *Client) GetSpender(txid string, vout int) (string, bool, error) {
	body, err := c.get(fmt.Sprintf("/tx/%s/%d/spent", txid, vout))
	if err != nil {
		var apiErr *chain.ProviderError
		if errors.As(err, &apiErr) && apiErr.Status == http.StatusNotFound {
			return "", false, nil
		}
		return "", false, err
	}
	var spend struct {
		Txid string `json:"txid"`
	}
	if err := json.Unmarshal(body, &spend); err != nil || spend.Txid == "" {
		return "", false, fmt.Errorf("parsing spent response for %s:%d: %q", txid, vout, strings.TrimSpace(string(body)))
	}
	return spend.Txid, true, nil
}

// GetTransactionHex returns a transaction's raw hex.
func (c *Client) GetTransactionHex(txid string) (string, error) {
	body, err := c.get(fmt.Sprintf("/tx/%s/hex", txid))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(body)), nil
}

// Broadcast forwards a raw transaction (as hex) to WhatsOnChain and returns
// its txid, or a *chain.ProviderError if the provider rejected it.
func (c *Client) Broadcast(rawTxHex string) (string, error) {
	reqBody, err := json.Marshal(struct {
		TxHex string `json:"txhex"`
	}{TxHex: rawTxHex})
	if err != nil {
		return "", fmt.Errorf("marshaling broadcast request: %w", err)
	}

	body, err := c.do(http.MethodPost, "/tx/raw", reqBody)
	if err != nil {
		return "", err
	}
	return strings.Trim(strings.TrimSpace(string(body)), `"`), nil
}

// GetUtxos returns address's unspent outputs.
func (c *Client) GetUtxos(address string) ([]Utxo, error) {
	body, err := c.get(fmt.Sprintf("/address/%s/unspent", address))
	if err != nil {
		return nil, err
	}

	var raw []struct {
		TxHash string `json:"tx_hash"`
		TxPos  int    `json:"tx_pos"`
		Value  int64  `json:"value"`
		Height int    `json:"height"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("parsing unspent response: %w", err)
	}

	utxos := make([]Utxo, len(raw))
	for i, r := range raw {
		utxos[i] = Utxo{TxHash: r.TxHash, TxPos: r.TxPos, Value: r.Value, Height: r.Height}
	}
	return utxos, nil
}

// GetBalance returns address's confirmed and unconfirmed balance.
func (c *Client) GetBalance(address string) (Balance, error) {
	body, err := c.get(fmt.Sprintf("/address/%s/balance", address))
	if err != nil {
		return Balance{}, err
	}

	var balance Balance
	if err := json.Unmarshal(body, &balance); err != nil {
		return Balance{}, fmt.Errorf("parsing balance response: %w", err)
	}
	return balance, nil
}

func (c *Client) get(path string) ([]byte, error) {
	return c.do(http.MethodGet, path, nil)
}

// do performs one logical request, retrying a 429 or network error up to
// maxAttempts times with exponential backoff (a 429's Retry-After, capped at
// maxRetryAfter, in place of the backoff), and pacing every attempt at
// least minSpacing apart from the previous request this client made.
func (c *Client) do(method, path string, body []byte) ([]byte, error) {
	url := c.baseURL + path
	delay := c.retryDelay

	var lastErr error
	for attempt := 1; attempt <= c.maxAttempts; attempt++ {
		c.waitForSlot()

		var reqBody io.Reader
		if body != nil {
			reqBody = strings.NewReader(string(body))
		}
		req, err := http.NewRequest(method, url, reqBody)
		if err != nil {
			return nil, fmt.Errorf("building request: %w", err)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}

		resp, err := c.httpClient.Do(req)
		if err != nil {
			lastErr = fmt.Errorf("requesting %s: %w", url, err)
			// A timed-out request is not retried: the provider is not
			// answering, and another try would only add its timeout to the
			// wait of whoever is blocked on this call.
			var netErr net.Error
			if attempt == c.maxAttempts || (errors.As(err, &netErr) && netErr.Timeout()) {
				return nil, lastErr
			}
			c.sleep(delay)
			delay *= 2
			continue
		}

		respBody, readErr := io.ReadAll(resp.Body)
		resp.Body.Close()
		if readErr != nil {
			return nil, fmt.Errorf("reading response from %s: %w", url, readErr)
		}

		if resp.StatusCode == http.StatusTooManyRequests {
			lastErr = &chain.ProviderError{Provider: providerName, Status: resp.StatusCode, Body: strings.TrimSpace(string(respBody))}
			if attempt == c.maxAttempts {
				return nil, lastErr
			}
			if wait, ok := retryAfter(resp.Header.Get("Retry-After")); ok {
				c.sleep(wait)
			} else {
				c.sleep(delay)
			}
			delay *= 2
			continue
		}

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, &chain.ProviderError{Provider: providerName, Status: resp.StatusCode, Body: strings.TrimSpace(string(respBody))}
		}

		return respBody, nil
	}

	return nil, lastErr
}

// retryAfter reads a Retry-After given in seconds, capped at maxRetryAfter;
// ok is false for a missing, unreadable or non-positive one.
func retryAfter(header string) (wait time.Duration, ok bool) {
	seconds, err := strconv.Atoi(strings.TrimSpace(header))
	if err != nil || seconds <= 0 {
		return 0, false
	}
	if seconds > int(maxRetryAfter/time.Second) {
		return maxRetryAfter, true
	}
	return time.Duration(seconds) * time.Second, true
}

// waitForSlot blocks until at least minSpacing has passed since this
// client's previous request.
func (c *Client) waitForSlot() {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.hasSent {
		wait := c.minSpacing - time.Since(c.lastRequest)
		if wait > 0 {
			c.sleep(wait)
		}
	}
	c.hasSent = true
	c.lastRequest = time.Now()
}
