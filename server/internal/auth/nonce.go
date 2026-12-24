// Package auth guards postern's data endpoints: a caller proves it holds a
// licensed key by signing a short-lived nonce (GET /api/challenge) with that
// key, the same proof the PWA is expected to send (mw-f758y.22.2).
package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	processBytes = 8
	saltBytes    = 8
	hostIDBytes  = 8
	// A nonce is hex(expiry(8, big-endian unix nanoseconds) || process(8) ||
	// salt(8) || hostid(8) || HMAC-SHA256(key, all four before)(32)): exactly
	// 128 lowercase hex characters, the top of the 32..128 the app agrees to
	// sign (src/services/apiAuth.ts). process is random bytes drawn once by the
	// backend process that issued it; the host id is the first 8 bytes of
	// sha256(hostname) of that backend.
	nonceBodyBytes = 8 + processBytes + saltBytes + hostIDBytes
	nonceRawBytes  = nonceBodyBytes + sha256.Size

	// NonceKeyFile is the key's name under POSTERN_DATA.
	NonceKeyFile = "postern-nonce.key"
	nonceKeySize = 32
)

// Why Spend refused a nonce. Every one of them is the wire reason "nonce"; the
// finer cause is for the log (mw-xhtcup.6).
var (
	// ErrNonceInvalid: not a nonce of this shape and key, expired, or already used.
	ErrNonceInvalid = errors.New("nonce")
	// ErrNonceHost: a genuine nonce, issued by another host.
	ErrNonceHost = errors.New("nonce-host")
	// ErrNonceStale: a genuine nonce of this host, issued by an earlier process
	// or before this store started.
	ErrNonceStale = errors.New("nonce-stale")
	// ErrNonceFull: a genuine nonce, refused because the store already
	// remembers as many spent nonces as it may.
	ErrNonceFull = errors.New("nonce-full")
)

// DefaultMaxSpent is how many spent nonces a store remembers at most: GET
// /api/challenge is open, so without a cap a flood of presented nonces would
// grow the store for as long as each one lives. A hundred thousand is some 20
// MB, and more than 800 signed requests a second for a nonce's two minutes.
const DefaultMaxSpent = 100_000

// NonceStore issues short-lived, single-use nonces and consumes them. A
// nonce carries its own expiry, the id of the host that issued it and a MAC
// under a key that both backends (the home and the boost) share. Only the
// issuing host accepts it, and only the process that issued it, no sooner than
// this store started: the single-use record is per process, so a nonce that
// another host or an earlier life could have spent must not be spent here.
// Safe for concurrent use.
type NonceStore struct {
	ttl     time.Duration
	now     func() time.Time
	key     []byte
	hostID  [hostIDBytes]byte
	process [processBytes]byte
	started time.Time

	maxSpent int

	mu     sync.Mutex
	used   map[string]time.Time // consumed nonce -> expiry, kept until it would have expired anyway
	pruned time.Time            // when used was last swept of expired nonces
}

// NonceStoreOption configures a NonceStore constructed by NewNonceStore.
type NonceStoreOption func(*NonceStore)

// WithClock overrides the clock a NonceStore uses to stamp and check
// expiry, so tests can control time without sleeping. Every step of now is a
// step of the store's time: for a wall clock that may step, see WithClockFrom.
func WithClock(now func() time.Time) NonceStoreOption {
	return func(s *NonceStore) { s.now = now }
}

// WithClockFrom sets the wall clock the store reads, once: from there on the
// store counts the time that passes on the host (hostElapsed), as it does by
// default from time.Now.
func WithClockFrom(wall func() time.Time) NonceStoreOption {
	return func(s *NonceStore) { s.now = unsteppedClock(wall) }
}

// unsteppedClock reads wall once and returns that time plus what hostElapsed
// has counted since, so no later step of the host's wall clock, back or
// forward, moves the clock a nonce is stamped and checked by. On Linux that
// count includes the time the host was suspended, so a nonce's life is not
// stretched by a sleep.
func unsteppedClock(wall func() time.Time) func() time.Time {
	start, began := wall(), hostElapsed()
	return func() time.Time { return start.Add(hostElapsed() - began) }
}

// WithMaxSpent caps how many spent nonces the store remembers; a value under
// 1 keeps DefaultMaxSpent.
func WithMaxSpent(n int) NonceStoreOption {
	return func(s *NonceStore) {
		if n > 0 {
			s.maxSpent = n
		}
	}
}

// WithKey sets the MAC key nonces are made and verified under. Stores that
// share a key verify each other's nonces; without it a store draws a random
// key of its own, and so verifies only its own.
func WithKey(key []byte) NonceStoreOption {
	return func(s *NonceStore) { s.key = append([]byte(nil), key...) }
}

// WithHostname sets the name this store's host id is made from (the first 8
// bytes of sha256(name)). Without it the store uses the machine's hostname.
func WithHostname(name string) NonceStoreOption {
	return func(s *NonceStore) { s.hostID = hostIDOf(name) }
}

func hostIDOf(name string) [hostIDBytes]byte {
	sum := sha256.Sum256([]byte(name))
	return [hostIDBytes]byte(sum[:hostIDBytes])
}

// thisProcess marks the nonces this process issues. The times in a nonce cannot
// tell one process from the next: each counts from the wall clock as it read at
// its own start, and a step of that clock between two starts puts them apart.
var thisProcess = func() (id [processBytes]byte) {
	if _, err := rand.Read(id[:]); err != nil {
		panic(fmt.Sprintf("generating process id: %v", err))
	}
	return id
}()

// NewNonceStore builds a NonceStore whose issued nonces expire after ttl.
func NewNonceStore(ttl time.Duration, opts ...NonceStoreOption) *NonceStore {
	s := &NonceStore{
		ttl:      ttl,
		process:  thisProcess,
		maxSpent: DefaultMaxSpent,
		used:     make(map[string]time.Time),
	}
	name, _ := os.Hostname()
	s.hostID = hostIDOf(name)
	for _, opt := range opts {
		opt(s)
	}
	if s.now == nil {
		s.now = unsteppedClock(time.Now)
	}
	s.started = s.now()
	if s.key == nil {
		s.key = make([]byte, nonceKeySize)
		if _, err := rand.Read(s.key); err != nil {
			panic(fmt.Sprintf("generating nonce key: %v", err))
		}
	}
	return s
}

// LoadOrCreateNonceKey returns the nonce MAC key in dataDir/postern-nonce.key,
// creating it (32 random bytes, hex, mode 600) the first time this backend
// runs. The boost needs the same key, so the mirror copies the file with the
// rest of the data directory.
func LoadOrCreateNonceKey(dataDir string) ([]byte, error) {
	return LoadOrCreateKey(dataDir, NonceKeyFile)
}

// LoadOrCreateKey is LoadOrCreateNonceKey for any 32-byte key file under
// dataDir: dataDir/name, created the first time with random bytes (hex, mode
// 600), linked into place so two starts never read half a key.
func LoadOrCreateKey(dataDir, name string) ([]byte, error) {
	path := filepath.Join(dataDir, name)
	key, err := readNonceKey(path)
	if err == nil || !errors.Is(err, fs.ErrNotExist) {
		return key, err
	}

	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("creating data directory %s: %w", dataDir, err)
	}
	key = make([]byte, nonceKeySize)
	if _, err := rand.Read(key); err != nil {
		return nil, fmt.Errorf("generating key for %s: %w", name, err)
	}
	// Written whole to a temporary file and linked into place, so a second
	// start racing this one never reads half a key and never replaces it.
	tmp, err := os.CreateTemp(dataDir, name+".tmp*")
	if err != nil {
		return nil, fmt.Errorf("writing %s: %w", path, err)
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return nil, fmt.Errorf("writing %s: %w", path, err)
	}
	if _, err := tmp.WriteString(hex.EncodeToString(key) + "\n"); err != nil {
		tmp.Close()
		return nil, fmt.Errorf("writing %s: %w", path, err)
	}
	if err := tmp.Close(); err != nil {
		return nil, fmt.Errorf("writing %s: %w", path, err)
	}
	if err := os.Link(tmp.Name(), path); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return readNonceKey(path)
		}
		return nil, fmt.Errorf("writing %s: %w", path, err)
	}
	return key, nil
}

func readNonceKey(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("reading %s: %w", path, err)
	}
	key, err := hex.DecodeString(strings.TrimSpace(string(data)))
	if err != nil || len(key) != nonceKeySize {
		return nil, fmt.Errorf("%s is not a %d-byte hex key", path, nonceKeySize)
	}
	return key, nil
}

func (s *NonceStore) mac(body []byte) []byte {
	m := hmac.New(sha256.New, s.key)
	m.Write(body)
	return m.Sum(nil)
}

// Issue generates a new nonce (lowercase hex) that expires ttl from now, that
// this host alone will accept, and that any store sharing this store's key
// can verify.
func (s *NonceStore) Issue() (string, error) {
	raw := make([]byte, 0, nonceRawBytes)
	raw = binary.BigEndian.AppendUint64(raw, uint64(s.now().Add(s.ttl).UnixNano()))
	salt := make([]byte, saltBytes)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generating nonce: %w", err)
	}
	raw = append(raw, s.process[:]...)
	raw = append(raw, salt...)
	raw = append(raw, s.hostID[:]...)
	raw = append(raw, s.mac(raw)...)
	return hex.EncodeToString(raw), nil
}

// Consume reports whether Spend accepted nonce.
func (s *NonceStore) Consume(nonce string) bool { return s.Spend(nonce) == nil }

// Spend accepts nonce if it was issued under this store's key by this host and
// this process, after this store started, has not expired, and has not been
// spent here before, recording it so it can never be presented to this store again.
// Otherwise it says why: ErrNonceHost, ErrNonceStale or ErrNonceInvalid, or
// ErrNonceFull when the store already remembers its cap of spent nonces. A
// nonce that fails is not recorded.
func (s *NonceStore) Spend(nonce string) error {
	raw, err := hex.DecodeString(nonce)
	if err != nil || len(raw) != nonceRawBytes || nonce != strings.ToLower(nonce) {
		return ErrNonceInvalid
	}
	body, mac := raw[:nonceBodyBytes], raw[nonceBodyBytes:]
	if !hmac.Equal(mac, s.mac(body)) {
		return ErrNonceInvalid
	}
	if !hmac.Equal(body[8+processBytes+saltBytes:], s.hostID[:]) {
		return ErrNonceHost
	}
	now := s.now()
	expiry := time.Unix(0, int64(binary.BigEndian.Uint64(raw[:8])))
	if now.After(expiry) {
		return ErrNonceInvalid
	}
	if !hmac.Equal(body[8:8+processBytes], s.process[:]) || expiry.Add(-s.ttl).Before(s.started) {
		return ErrNonceStale
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	// Swept at most once a second, so a flood against a full store costs a
	// lookup each, not a walk of the whole store each.
	if now.Sub(s.pruned) >= time.Second {
		for n, exp := range s.used {
			if now.After(exp) {
				delete(s.used, n)
			}
		}
		s.pruned = now
	}
	if _, seen := s.used[nonce]; seen {
		return ErrNonceInvalid
	}
	if len(s.used) >= s.maxSpent {
		return ErrNonceFull
	}
	s.used[nonce] = expiry
	return nil
}

// usedCount is how many consumed nonces the store still remembers, for tests.
func (s *NonceStore) usedCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.used)
}
