package auth

import (
	"errors"
	"syscall"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/hostclock"
)

// mw-06ggew.76: the monotonic clock stops while a Linux host is suspended, so a
// nonce's two minutes counted awake time only, and an unspent one was accepted
// later than two wall minutes after its issue.
func TestANonceExpiresAcrossASuspend(t *testing.T) {
	t.Run("a nonce's two minutes count the time the host was asleep", func(t *testing.T) {
		// A stand-in for the kernel: CLOCK_MONOTONIC (1) counts the time
		// awake, CLOCK_BOOTTIME (7) the time asleep too. No real suspend.
		awake, asleep := time.Hour, time.Duration(0)
		real := hostclock.ClockGettime
		t.Cleanup(func() { hostclock.ClockGettime = real })
		hostclock.ClockGettime = func(id uintptr) (time.Duration, error) {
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
}
