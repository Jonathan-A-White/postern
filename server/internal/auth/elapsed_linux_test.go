package auth

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// mw-06ggew.76: the monotonic clock stops while a Linux host is suspended, so a
// nonce's two minutes counted awake time only, and an unspent one was accepted
// later than two wall minutes after its issue.
func TestANonceExpiresAcrossASuspend(t *testing.T) {
	t.Run("a nonce's two minutes count the time the host was asleep", func(t *testing.T) {
		// A stand-in for the kernel: CLOCK_MONOTONIC (1) counts the time
		// awake, CLOCK_BOOTTIME (7) the time asleep too. No real suspend.
		awake, asleep := time.Hour, time.Duration(0)
		real := clockGettime
		t.Cleanup(func() { clockGettime = real })
		clockGettime = func(id uintptr) (time.Duration, error) {
			switch id {
			case 1:
				return awake, nil
			case 7:
				return awake + asleep, nil
			}
			return 0, syscall.EINVAL
		}

		s := NewNonceStore(2*time.Minute, WithClockFrom(time.Now))
		issue := func() string {
			t.Helper()
			nonce, err := s.Issue()
			if err != nil {
				t.Fatal(err)
			}
			return nonce
		}
		soon, late := issue(), issue()

		asleep += time.Minute
		if err := s.Spend(soon); err != nil {
			t.Fatalf("after 1 minute asleep: %v, want the nonce accepted", err)
		}
		asleep += 2 * time.Minute
		if err := s.Spend(late); !errors.Is(err, ErrNonceInvalid) {
			t.Fatalf("after 3 minutes asleep: %v, want %v", err, ErrNonceInvalid)
		}
		if err := s.Spend(issue()); err != nil {
			t.Fatalf("a nonce issued after the sleep: %v, want it accepted", err)
		}
	})

	t.Run("the real clock is the one /proc/uptime reads", func(t *testing.T) {
		raw, err := os.ReadFile("/proc/uptime")
		if err != nil {
			t.Skipf("no /proc/uptime: %v", err)
		}
		seconds, err := strconv.ParseFloat(strings.Fields(string(raw))[0], 64)
		if err != nil {
			t.Fatal(err)
		}
		up := time.Duration(seconds * float64(time.Second))
		if got := hostElapsed(); got < up-time.Second || got > up+time.Minute {
			t.Fatalf("hostElapsed() = %v, /proc/uptime = %v", got, up)
		}
	})
}
